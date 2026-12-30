const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('../../scripts/sf-local/runtime.cjs');
const { createService, COLLECTION, EVENTS } = require('./service');
function setup() {
  const runtime = createRuntime(); let clock = Date.now();
  const calls = [];
  const config = { sfConfigProfile: 'hongcheng', env: 'sandbox', expressTypeId: 2, prepaidEnabled: true,
    senderMap: { seller: { contact: '寄件员', tel: '13800000000', address: '广东省深圳市测试仓库' } } };
  const provider = { options: async () => structuredClone(config), request: async (r, a) => { calls.push([a, r]); return { success: true, waybillNo: 'SF-DIRECT-001' }; },
    print: async r => { calls.push(['print', r]); return { pdfBase64: 'JVBERi0=', fileName: 'test.pdf' }; } };
  function guarded(db) {
    return { ...db, collection(name) { assert.ok([COLLECTION, EVENTS, 'roles', 'user_roles'].includes(name), `Unexpected access: ${name}`); return db.collection(name); },
      async startTransaction() { return guarded(await db.startTransaction()); } };
  }
  const main = createService({ db: guarded(runtime.db), provider, getUser: async () => ({ id: `local-${runtime.state.role}` }), now: () => clock });
  const call = (action, data = {}) => main({ data: { action, ...data } });
  async function payload() { return { requestId: 'fixed-request-0001', optionsFingerprint: (await call('options')).data.optionsFingerprint, senderKey: 'seller',
    receiver: { contact: '测试客户', tel: '13900000000', address: '北京市朝阳区测试路1号' }, parcel: { cargoName: '手机', cargoCount: 3, weight: 1, payMethod: 'cod', remark: '' } }; }
  return { runtime, provider, config, calls, call, payload, advance: () => { clock += 180001; } };
}
test('standalone create, repeat, PDF, cancel never touch order or outbound collections', async () => {
  const s = setup(), input = await s.payload(), before = s.runtime.snapshot();
  const first = await s.call('create', input); assert.equal(first.data.status, 'applied');
  const repeat = await s.call('create', input); assert.equal(repeat.data._id, first.data._id);
  assert.equal(s.calls.filter(([a]) => a === 'create').length, 1);
  const id = first.data._id;
  assert.equal((await s.call('print', { id })).success, true);
  assert.equal((await s.call('print', { id })).success, true);
  assert.equal((await s.call('get', { id })).data.pdfCount, 2);
  assert.equal((await s.call('cancel', { id })).data.status, 'cancelled');
  assert.equal((await s.call('print', { id })).success, false);
  assert.equal((await s.call('query', { id })).data.status, 'cancelled');
  assert.equal((await s.call('cancel', { id })).data.status, 'cancelled');
  assert.equal(s.calls.filter(([a]) => a === 'cancel').length, 1);
  assert.deepEqual(s.runtime.snapshot(), before);
  assert.equal((await s.runtime.db.collection(EVENTS).get()).data.length, 5);
});
test('same request cannot be reused with changed contents', async () => {
  const s = setup(), p = await s.payload(); await s.call('create', p);
  assert.equal((await s.call('create', { ...p, receiver: { ...p.receiver, contact: '另一个人' } })).success, false);
  assert.equal(s.calls.length, 1);
});
test('concurrent create has one reservation and one carrier call', async () => {
  const s = setup(), p = await s.payload();
  const results = await Promise.all([s.call('create', p), s.call('create', p)]);
  assert.ok(results.some(r => r.success)); assert.equal(s.calls.length, 1);
  assert.equal((await s.call('create', p)).data.status, 'applied');
});
test('network timeout recovers by query without creating another carrier order', async () => {
  const s = setup(), p = await s.payload(); let count = 0;
  s.provider.request = async (r, action) => { if (action === 'create') { count++; throw new Error('timeout after SF created'); } return { success: true, waybillNo: 'SF-RECOVERED' }; };
  const record = (await s.call('create', p)).data; assert.equal(record.status, 'unknown');
  assert.equal((await s.call('create', p)).data._id, record._id);
  assert.equal((await s.call('query', { id: record._id })).data.waybillNo, 'SF-RECOVERED'); assert.equal(count, 1);
});
test('process interruption keeps creation reserved; expired lease allows only query recovery', async () => {
  const s = setup(), p = await s.payload(); const record = (await s.call('create', p)).data;
  s.runtime.put(COLLECTION, { ...record, status: 'pending', lease: 'dead-process', leaseUntil: Date.now() + 170000 });
  assert.equal((await s.call('query', { id: record._id })).success, false);
  s.advance(); assert.equal((await s.call('query', { id: record._id })).data.status, 'applied');
  assert.equal(s.calls.filter(([a]) => a === 'create').length, 1);
});
test('route and sender snapshots survive active configuration switch', async () => {
  const s = setup(), p = await s.payload(), record = (await s.call('create', p)).data;
  s.config.sfConfigProfile = 'huichuan'; s.config.env = 'production'; s.config.senderMap.seller.contact = '新人';
  assert.equal((await s.call('create', p)).data._id, record._id);
  await s.call('print', { id: record._id }); await s.call('cancel', { id: record._id });
  for (const [, r] of s.calls) { assert.equal(r.sfConfigProfile, 'hongcheng'); assert.equal(r.env, 'sandbox'); assert.equal(r.sender.contact, '寄件员'); }
  assert.equal((await s.call('create', { ...p, requestId: 'a-new-request-0002' })).success, false);
});
test('legacy order permissions do not grant direct shipping access', async () => {
  const s = setup(); s.runtime.state.role = 'viewer';
  for (const a of ['list', 'options', 'create', 'print', 'cancel', 'get', 'query']) assert.equal((await s.call(a)).success, false);
  assert.equal(s.calls.length, 0);
});
test('read-only direct permission cannot create, print or cancel; page permission also required', async () => {
  const s = setup(); s.runtime.state.role = 'viewer';
  s.runtime.put('roles', { _id: 'viewer', pagePermissions: ['/direct-shipping'], actionPermissions: ['directSf:read'] });
  assert.equal((await s.call('list')).success, true);
  for (const a of ['options', 'create', 'print', 'cancel']) assert.equal((await s.call(a)).success, false);
  s.runtime.put('roles', { _id: 'viewer', actionPermissions: ['directSf:read'] });
  assert.equal((await s.call('list')).success, false);
});
test('cancel timeout cannot be resurrected or printed; retry confirms cancellation', async () => {
  const s = setup(), r = (await s.call('create', await s.payload())).data; let tries = 0;
  s.provider.request = async (_, action) => { assert.equal(action, 'cancel'); if (++tries === 1) throw new Error('timeout'); return { success: true }; };
  assert.equal((await s.call('cancel', { id: r._id })).data.status, 'cancel_unknown');
  assert.equal((await s.call('query', { id: r._id })).data.status, 'cancel_unknown');
  assert.equal((await s.call('print', { id: r._id })).success, false);
  assert.equal((await s.call('cancel', { id: r._id })).data.status, 'cancelled');
});
test('printing and cancellation cannot run concurrently', async () => {
  const s = setup(), r = (await s.call('create', await s.payload())).data;
  let release, entered; const ready = new Promise(resolve => { entered = resolve; });
  s.provider.print = async () => { entered(); return new Promise(resolve => { release = () => resolve({ pdfBase64: 'ok' }); }); };
  const print = s.call('print', { id: r._id }); await ready;
  assert.equal((await s.call('cancel', { id: r._id })).success, false); release(); await print;
  assert.equal((await s.call('cancel', { id: r._id })).data.status, 'cancelled');
});
test('validation rejects invalid quantities, missing contact and unsupported payment before persistence', async () => {
  const s = setup(), p = await s.payload();
  for (const parcel of [{ ...p.parcel, cargoCount: 0 }, { ...p.parcel, weight: -1 }, { ...p.parcel, payMethod: 'pickup' }]) assert.equal((await s.call('create', { ...p, parcel })).success, false);
  assert.equal((await s.call('create', { ...p, receiver: { ...p.receiver, tel: 'invalid' } })).success, false);
  assert.equal((await s.call('list')).data.items.length, 0); assert.equal(s.calls.length, 0);
});
test('name/phone/waybill filters, rejected status and pagination work independently', async () => {
  const s = setup(), p = await s.payload();
  for (let n = 0; n < 22; n++) await s.call('create', { ...p, requestId: `request-number-${String(n).padStart(4, '0')}`, receiver: { ...p.receiver, contact: '客户' + n } });
  assert.equal((await s.call('list')).data.items.length, 20);
  assert.equal((await s.call('list', { page: 2 })).data.items.length, 2);
  assert.equal((await s.call('list', { keyword: '客户21' })).data.items.length, 1);
  assert.equal((await s.call('list', { keyword: '139', searchField: 'phone' })).data.hasMore, true);
  assert.equal((await s.call('list', { keyword: 'SF-DIRECT', searchField: 'waybill' })).data.items.length, 20);
  assert.equal((await s.call('list', { keyword: '.*' })).data.items.length, 0);
  s.provider.request = async () => ({ success: false, rejected: true, errMsg: '地址不支持' });
  const failed = (await s.call('create', p)).data; assert.equal(failed.status, 'failed');
  assert.equal((await s.call('list', { status: 'failed' })).data.items.length, 1);
});
test('confirmed rejection of initial cancellation preserves a usable waybill', async () => {
  const s = setup(), r = (await s.call('create', await s.payload())).data;
  s.provider.request = async () => ({ success: false, rejected: true, errMsg: '包裹已揽收，不能取消' });
  assert.equal((await s.call('cancel', { id: r._id })).data.status, 'applied');
  assert.equal((await s.call('print', { id: r._id })).success, true);
});
test('validation/config errors explicitly report no submission; conflicts never do', async () => {
  const s = setup(), p = await s.payload();
  assert.equal((await s.call('create', { ...p, senderKey: '' })).code, 'DIRECT_SF_NOT_SUBMITTED');
  await s.call('create', p);
  assert.notEqual((await s.call('create', { ...p, senderKey: 'other' })).code, 'DIRECT_SF_NOT_SUBMITTED');
});
test('schema plan provisions only isolated collections and catches index conflicts', () => {
  const { plan, manifest } = require('../../scripts/initialize-direct-sf-schema.cjs');
  assert.deepEqual(plan(manifest), []);
  assert.deepEqual([...new Set(plan({}).map(op => op.collection))], [COLLECTION, EVENTS]);
  assert.throws(() => plan({ [COLLECTION]: [{ ...manifest[COLLECTION][0], Unique: true }] }), /冲突/);
});
test('核对上次直接寄件只读原请求，未查到不触发下单', async () => {
  const s=setup(), input=await s.payload();
  const lookup=()=>s.call('get',{requestId:input.requestId});
  assert.equal((await lookup()).success,false);
  assert.equal(s.calls.length,0);
  const first=await s.call('create',input);
  assert.equal((await lookup()).data._id,first.data._id);
  assert.equal(s.calls.length,1);
});
