const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, now } = require('./zanchenIngestFixture.cjs');
const { hash, sources, manifestDigest } = require('../cloud_functions/zanchenDataIngest/protocol');
const { tables, pageId } = require('../cloud_functions/zanchenDataIngest/ingest');
const { clients } = require('../cloud_functions/zanchenDataIngest/http');
const { storage } = require('../cloud_functions/zanchenDataIngest/storage');
const { manifest } = require('./initialize-zanchen-ingest.cjs');
const { plan, initialize } = require('./initialize-zanchen-schema.cjs');

const bizDate = '2026-12-15';
function trade(id, channelType = '34') {
  return { sourceId:String(id), time:bizDate+' 23:59:59', amountCents:0, orderNo:'0001',
    description:'未知交易', tradeNo:'001', period:'一期', serviceFeeCents:10,
    feeRate:'0.008', settleStatus:'未结算', channelType };
}
const bill = { sourceId:'2', time:bizDate+' 00:00:00', amountCents:-123, orderNo:'0001',
  description:'未知技术服务费退费', accountType:'平台账户' };

function upload(groups = { '34':[[trade(2)],[trade(1)]], bill:[[bill]] }, number = 1) {
  const batches = [];
  const checks = sources.map(source => {
    const blocks = groups[source] || [];
    const rows = blocks.flat();
    let chain = '';
    blocks.forEach((records, i) => {
      const digest = hash(JSON.stringify(records));
      batches.push({ action:'uploadBatch', source:source==='bill'?'bill':'trade',
        scope:source==='bill'?'platform':source, page:i+1, records, digest });
      chain = hash(chain + digest);
    });
    const sum = rows.reduce((a,r) => a+r.amountCents, 0);
    return { source, sourceCount:rows.length, sourceNetCents:sum, pageCount:Math.ceil(rows.length/100),
      emptyConfirmed:!rows.length, excludedCount:0, excludedNetCents:0,
      count:rows.length, netCents:sum, pages:blocks.length, digest:chain };
  });
  const begin = { action:'beginUpload', deliveryId:'fixture-delivery-'+number,
    capturedAt:new Date(now - 100000 + number * 1000).toISOString(), protocolVersion:2, scopeVersion:1,
    bizDate, checks, manifestDigest:manifestDigest(bizDate, checks) };
  const complete = { action:'completeUpload', checks, manifestDigest:begin.manifestDigest };
  return { begin, batches, complete };
}
async function ok(reply) {
  const result = await reply;
  assert.equal(result.success, true, result.code);
  return result.data;
}
async function fail(reply, code) {
  assert.deepEqual(await reply, { success:false, code });
}
async function stage(f, input = upload()) {
  const { uploadId } = await ok(f.send(input.begin));
  for (const body of input.batches) await ok(f.send({ ...body, uploadId }));
  return { ...input.complete, uploadId };
}

test('v2 独立授权与签名，拒绝重放、换正文、过期、停用、越权及越界字段', async () => {
  const f = fixture();
  const { begin } = upload();
  const event = f.signed(begin);
  await fail(f.request({ ...event, body:event.body+' ' }), 'UNAUTHORIZED');
  await fail(f.request({ ...event, path:'/api/integrations/zanchen/device' }), 'BAD_REQUEST');
  await fail(f.request({ ...event, body:'x'.repeat(98305) }), 'REQUEST_SIZE');
  await fail(f.send(begin, 0, now-300001), 'UNAUTHORIZED');
  await fail(f.send(begin, 3), 'UNAUTHORIZED');
  await fail(f.send({ ...begin, companyId:'other' }), 'BAD_REQUEST');
  await fail(f.send({ ...begin, scopeVersion:2 }), 'UNSUPPORTED_VERSION');
  const { uploadId } = await ok(f.request({ ...event, body:Buffer.from(event.body).toString('base64'), isBase64Encoded:true }));
  await fail(f.request(event), 'REPLAY');
  for (const client of [1,2]) {
    await fail(f.send({ action:'getUploadStatus', uploadId }, client), 'NOT_FOUND');
    await fail(f.send({ ...upload().batches[0], uploadId }, client), 'NOT_FOUND');
    await fail(f.send({ ...upload().complete, uploadId }, client), 'NOT_FOUND');
  }
  await fail(f.send(begin, 2), 'NOT_FOUND');
  assert.notEqual((await ok(f.send(begin, 1))).uploadId, uploadId);
  assert.throws(() => clients(JSON.stringify([f.config[0], {...f.config[0],clientId:'second'}])));
});

test('未收齐仅可查看断点，重复批次和确认返回原回执，核算服务未启动也能入库', async () => {
  const f = fixture();
  const { begin, batches, complete } = upload();
  const start = await ok(f.send(begin));
  const { uploadId } = start;
  const page = i => ({ ...batches[i], uploadId });
  const finish = { ...complete, uploadId };
  await fail(f.send(page(1)), 'PAGE_OUT_OF_SEQUENCE');
  const ack = await ok(f.send(page(0)));
  assert.deepEqual(await ok(f.send(page(0))), ack);
  const changed = [{ ...trade(2), amountCents:3 }];
  await fail(f.send({ ...page(0), records:changed, digest:hash(JSON.stringify(changed)) }), 'BATCH_CONFLICT');
  await fail(f.send(finish), 'MISSING_BATCH');
  assert.deepEqual(await f.rows(tables.versions), []);
  assert.deepEqual(await f.rows(tables.pending), []);
  const partial = await ok(f.send(begin));
  assert.deepEqual(partial.progress[0], { source:'34', confirmedThrough:1, missingFrom:2, pages:2 });
  await ok(f.send(page(2)));
  await ok(f.send(page(1)));
  const [a,b] = await Promise.all([ok(f.send(finish)),ok(f.send(finish))]);
  assert.deepEqual(a,b);
  assert.deepEqual(a.counts, { '34':2, '1':0, '26':0, bill:1 });
  assert.deepEqual((await ok(f.send({ action:'getUploadStatus', deliveryId:begin.deliveryId }))).receipt, a);
  assert.deepEqual((await ok(f.send(begin))).receipt, a);
  assert.deepEqual(await ok(f.send(page(0))), ack);
  assert.equal((await f.rows(tables.pending)).length, 1);
  assert.equal((await f.rows(tables.batches)).length, 3);
  await fail(f.send(upload({}).begin), 'DELIVERY_CONFLICT');
});

test('来源内容相同跨分批复用版本，保留已消费状态，迟到和订正均保留快照', async () => {
  const f = fixture();
  const a = await ok(f.send(await stage(f)));
  const id = a.rawVersion.slice(0,32);
  await f.store.transact(async tx => tx.put(id, { ...await tx.get(id,tables.pending), status:'done' }, tables.pending));
  const second = upload({ '34':[[trade(2),trade(1)]], bill:[[bill]] }, 3);
  const b = await ok(f.send(await stage(f, second)));
  assert.equal(b.rawVersion, a.rawVersion);
  assert.equal(b.reused, true);
  assert.equal((await f.rows(tables.pending))[0].status, 'done');
  const late = await ok(f.send(await stage(f, upload({}, 2))));
  assert.ok(late.late && late.differs);
  assert.equal((await f.rows(tables.days))[0].rawVersion, a.rawVersion);
  const newer = await ok(f.send(await stage(f, upload({ bill:[[bill]] }, 4))));
  assert.ok(newer.differs && !newer.late);
  assert.equal((await f.rows(tables.days))[0].rawVersion, newer.rawVersion);
  assert.equal((await f.rows(tables.versions)).length, 3);
  assert.equal((await f.rows(tables.sessions)).length, 4);
});

test('校验账日、四份凭据、来源和字段白名单，拒绝分类、敏感信息及超限', async () => {
  const f = fixture();
  const { begin, batches } = upload();
  for (const day of ['2026-02-30','2026-12-23','2026-12-24'])
    await fail(f.send({ ...begin, bizDate:day }), 'INVALID_DATE');
  await fail(f.send({ ...begin, checks:begin.checks.slice(1) }), 'INVALID_PROOF');
  for (const patch of [{ emptyConfirmed:true },{ sourceCount:5 },{ pageCount:0 },{ excludedNetCents:1 }]) {
    const checks = begin.checks.map((c,i) => i ? c : {...c,...patch});
    await fail(f.send({ ...begin, checks }), 'INVALID_PROOF');
  }
  await fail(f.send({ ...begin, checks:begin.checks.map(c => ({...c,categories:{}})) }), 'BAD_REQUEST');
  await fail(f.send({ ...begin, manifestDigest:'0'.repeat(64) }), 'MANIFEST_MISMATCH');
  const { uploadId } = await ok(f.send(begin));
  for (const [patch, code] of [
    [{ time:'2026-12-16 00:00:00' }, 'INVALID_DATE'], [{ amountCents:1.1 }, 'INVALID_RECORD'],
    [{ sourceId:'001' },'INVALID_RECORD'], [{ channelType:'1' },'INVALID_SCOPE'],
    [{ userName:'private' },'BAD_REQUEST'], [{ rentCents:0 },'BAD_REQUEST'],
    [{ description:' ' },'INVALID_RECORD'], [{ serviceFeeCents:null },'INVALID_RECORD'],
  ]) await fail(f.send({ ...batches[0], uploadId, records:[{ ...trade(2), ...patch }] }), code);
  for (const patch of [{accountType:'其他'}, {description:'其他费用'}])
    await fail(f.send({ ...batches[2], uploadId, records:[{ ...bill, ...patch }] }), 'INVALID_SCOPE');
  await fail(f.send({ ...batches[0], uploadId, records:Array(51).fill(trade(2)) }), 'BATCH_SIZE');
  await fail(f.send({ ...batches[0], uploadId, digest:'f'.repeat(64) }), 'DIGEST_MISMATCH');
  assert.deepEqual(await f.rows(tables.batches), []);
});

test('重读时核验跨页、跨渠道编号、原始合计和摘要链', async () => {
  for (const groups of [{ '34':[[trade(1)],[trade(2)]] }, { '34':[[trade(1)]], '26':[[trade(1,'26')]] }]) {
    const f = fixture();
    await fail(f.send(await stage(f, upload(groups))), 'DUPLICATE_OR_ORDER');
  }
  for (const patch of [{ digest:'1'.repeat(64) }, { sourceNetCents:1, netCents:1 }]) {
    const f = fixture();
    const data = upload();
    Object.assign(data.begin.checks[0], patch);
    data.begin.manifestDigest = data.complete.manifestDigest = manifestDigest(bizDate, data.begin.checks);
    await fail(f.send(await stage(f, data)), 'PROOF_MISMATCH');
    assert.deepEqual(await f.rows(tables.pending), []);
  }
  const f = fixture();
  const finish = await stage(f);
  const id = pageId(finish.uploadId, '34', 1);
  await f.store.transact(async tx => tx.put(id, { ...await tx.get(id,tables.batches),
    recordsJson:JSON.stringify([trade(9)]) }, tables.batches));
  await fail(f.send(finish), 'DIGEST_MISMATCH');
});

test('提交中断回滚原始版本、待核算和回执，重试只确认一次', async () => {
  const f = fixture();
  const finish = await stage(f, upload({}));
  const original = f.store.transact;
  f.store.transact = run => original(tx => run({ ...tx, put: async (id,row,table) => {
    if (table === tables.sessions) throw Error('simulated private info');
    return tx.put(id,row,table);
  }}));
  await fail(f.send(finish), 'UNAVAILABLE');
  for (const key of ['versions','pending','days']) assert.deepEqual(await f.rows(tables[key]), []);
  f.store.transact = original;
  assert.equal((await ok(f.send(finish))).status, 'stored');
});

test('六个独立集合仅服务端可用，离线预演不修改旧集合', async () => {
  const old = { orders:[], zanchen_transactions:[] };
  const ops = plan(old, manifest);
  assert.deepEqual(ops.filter(o => o.action === 'createCollection').map(o => o.collection), Object.values(tables));
  assert.deepEqual(plan({ ...old,...manifest }, manifest), []);
  await assert.rejects(initialize({ read:async () => manifest,
    verifyPermissions:async () => { throw Error('blocked'); } }, true, manifest), /blocked/);
});

test('数据库适配器按批号恢复乱序返回，保留缺失批次位置', async () => {
  const adapter = storage({ command:{ in:ids => ids }, collection:() => ({
    where:() => ({ limit:() => ({ get:async () => ({ data:[{_id:'b'},{_id:'a'}] }) }) }),
  }) });
  assert.deepEqual(await adapter.readBatches(['a','missing','b']), [{_id:'a'},undefined,{_id:'b'}]);
});
