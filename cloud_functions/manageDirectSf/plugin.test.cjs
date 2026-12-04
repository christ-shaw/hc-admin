const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('../../scripts/sf-local/runtime.cjs');
const { createService, COLLECTION, EVENTS } = require('./service');
function setup() {
  const runtime = createRuntime(); let time = Date.now(), userId = 'local-admin';
  const id = 'direct_' + 'a'.repeat(32);
  const record = { _id: id, status: 'applied', sfConfigProfile: 'hongcheng', env: 'sandbox', waybillNo: 'SF-MOCK', parcel: { remark: '测试' }, pdfCount: 2, leaseUntil: 0 };
  runtime.put(COLLECTION, record);
  const calls = [];
  const config = { partnerID: 'mock-partner', env: record.env, sfConfigProfile: record.sfConfigProfile, pluginPrintEnabled: true };
  const provider = { pluginConfig: async r => { calls.push(['config', r]); return config; },
    pluginPrepare: async (r, force) => { calls.push(['prepare', r, force]); return { ...config, accessToken: 'secret-never-persist', expiresAt: time + 600000, templateCode: 'test', version: '2.0', documents: [{ masterWaybillNo: r.waybillNo, remark: r.parcel.remark }] }; },
    request: async () => ({ success: true }), print: async () => ({ pdfBase64: 'JVBERi0=' }) };
  function guard(db) { return { ...db, collection(name) {
    assert.ok([COLLECTION, EVENTS, 'roles', 'user_roles'].includes(name), 'Forbidden old business collection: ' + name);
    return db.collection(name);
  }, async startTransaction() { return guard(await db.startTransaction()); } }; }
  const main = createService({ db: guard(runtime.db), provider, now: () => time, getUser: async () => ({ id: userId }) });
  const call = (action, data = {}) => main({ data: { action, id, ...data } });
  const prepare = (operation = 'print', data = {}) => call('pluginPrepare', { operation, ...data });
  const callback = (p, data = {}) => call('pluginRecord', { requestID: p.data.requestID, operation: 'print', code: 1, ...data });
  const get = async () => (await call('get')).data;
  return { runtime, provider, config, record, id, calls, call, prepare, callback, get, advance: () => { time += 600001; }, user: id => { userId = id; } };
}
test('plugin flow stays isolated: callback counted once; PDF count and old data unchanged; no tokens persisted', async () => {
  const s = setup(), before = s.runtime.snapshot();
  const boot = await s.call('pluginBootstrap'); assert.equal(boot.success, true); assert.equal(boot.data.accessToken, undefined);
  const p = await s.prepare(); assert.equal(p.success, true); assert.match(p.data.requestID, /^[a-f0-9]{32}$/);
  assert.equal(p.data.documents[0].masterWaybillNo, 'SF-MOCK');
  assert.equal((await s.get()).pluginPrintCount, undefined);
  const done = await s.callback(p); assert.equal(done.data.status, 'succeeded'); assert.equal(done.data.counted, true);
  assert.equal((await s.callback(p)).data.duplicated, true);
  assert.equal((await s.get()).pluginPrintCount, 1); assert.equal((await s.get()).pdfCount, 2);
  const logs = (await s.runtime.db.collection(EVENTS).get()).data;
  assert.ok(!JSON.stringify(logs).includes('secret-never-persist'));
  assert.deepEqual(s.runtime.snapshot(), before);
});
test('preview codes 1 and 15 and failed print never increase print count', async () => {
  const s = setup();
  for (const code of [1, 15]) {
    const p = await s.prepare('preview'); const r = await s.callback(p, { operation: 'preview', code });
    assert.equal(r.data.status, 'previewed'); assert.equal(r.data.counted, false);
  }
  const p = await s.prepare(); assert.equal((await s.callback(p, { code: 12 })).data.status, 'failed');
  assert.equal((await s.get()).pluginPrintCount, undefined);
});
test('pending plugin session excludes PDF, cancel and other plugin prepare; callback releases it', async () => {
  const s = setup(), p = await s.prepare();
  assert.equal((await s.prepare()).success, false);
  assert.match((await s.call('cancel')).errMsg, /10 分钟/);
  for (const action of ['print', 'cancel']) assert.equal((await s.call(action)).success, false);
  await s.callback(p); assert.equal((await s.call('cancel')).data.status, 'cancelled');
  for (const action of ['pluginBootstrap', 'pluginPrepare']) assert.equal((await s.call(action, { operation: 'print' })).success, false);
});
test('only one concurrent plugin reservation succeeds', async () => {
  const s = setup(), results = await Promise.all([s.prepare(), s.prepare()]);
  assert.equal(results.filter(r => r.success).length, 1); assert.equal(s.calls.filter(c => c[0] === 'prepare').length, 1);
});
test('expired callback never counts or releases a newer session', async () => {
  const s = setup(), old = await s.prepare(); s.advance(); const next = await s.prepare();
  assert.equal((await s.callback(old)).data.status, 'expired');
  assert.equal((await s.call('cancel')).success, false);
  assert.equal((await s.callback(next)).data.counted, true); assert.equal((await s.get()).pluginPrintCount, 1);
});
test('expired session allows cancellation; late successful callback cannot resurrect it', async () => {
  const s = setup(), p = await s.prepare(); s.advance(); await s.call('cancel');
  assert.equal((await s.callback(p)).data.status, 'expired'); assert.equal((await s.get()).status, 'cancelled');
});
test('permissions enforced on every plugin action and callbacks bound to user, shipment and operation', async () => {
  const s = setup(), p = await s.prepare();
  s.runtime.put('roles', { _id: 'viewer', pagePermissions: ['/direct-shipping'], actionPermissions: ['sf:print', 'directSf:read'] });
  s.user('local-viewer');
  for (const action of ['pluginBootstrap', 'pluginPrepare', 'pluginRecord']) assert.equal((await s.call(action)).success, false);
  s.runtime.put('roles', { _id: 'viewer', pagePermissions: ['/direct-shipping'], actionPermissions: ['directSf:print', 'directSf:read'] });
  assert.equal((await s.callback(p)).success, false);
  s.user('local-admin');
  assert.equal((await s.callback(p, { operation: 'preview' })).success, false);
  assert.equal((await s.callback(p, { id: 'direct_' + 'b'.repeat(32) })).success, false);
  assert.equal((await s.callback(p, { code: null })).success, false);
  assert.equal((await s.callback(p)).data.counted, true);
});
test('A1011 retry allowed once only and bound to original job; messages sanitized', async () => {
  const s = setup(), p = await s.prepare();
  assert.equal((await s.prepare('print', { retryOfRequestID: p.data.requestID })).success, false);
  await s.callback(p, { code: 12, apiResultCode: 'A1011', msg: 'accessToken=secret-test' });
  assert.equal((await s.prepare('preview', { retryOfRequestID: p.data.requestID })).success, false);
  const retry = await s.prepare('print', { retryOfRequestID: p.data.requestID }); assert.equal(retry.success, true);
  assert.equal(s.calls.at(-1)[2], true);
  await s.callback(retry, { code: 12, apiResultCode: 'A1011' });
  assert.equal((await s.prepare('print', { retryOfRequestID: p.data.requestID })).success, false);
  assert.equal((await s.prepare('print', { retryOfRequestID: retry.data.requestID })).success, false);
  assert.ok(!JSON.stringify((await s.runtime.db.collection(EVENTS).get()).data).includes('secret-test'));
});
test('provider preparation failure or mismatched route releases reservation, no session or count', async () => {
  const s = setup(); s.provider.pluginPrepare = async () => { throw new Error('disabled or token unavailable'); };
  assert.equal((await s.prepare()).success, false); assert.equal((await s.get()).leaseUntil, 0);
  s.provider.pluginPrepare = async () => ({ env: 'production', sfConfigProfile: 'huichuan' });
  assert.equal((await s.prepare()).success, false); assert.equal((await s.get()).leaseUntil, 0);
  assert.equal((await s.runtime.db.collection(EVENTS).get()).data.length, 0);
});
