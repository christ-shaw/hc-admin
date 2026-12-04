const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('../../scripts/sf-local/runtime.cjs');
const { createProvider, parseResult } = require('./provider');
const sfProfile = require('./sfProfile');
const success = msgData => ({ apiResultCode: 'A1000', apiResultData: { success: true, errorCode: 'S0000', msgData } });
test('SF response parser treats missing waybill/duplicate/invalid cancel as unconfirmed', () => {
  assert.equal(parseResult(success({}), 'create').success, false);
  assert.equal(parseResult(success({ resStatus: '1' }), 'cancel').success, false);
  assert.equal(parseResult(success({ resStatus: '2' }), 'cancel').success, true);
  for (const errorCode of ['8016', 'OTHER']) assert.equal(parseResult({ apiResultCode: 'A1000', apiResultData: { success: false, errorCode, errorMsg: '客户订单号重复' } }, 'create').rejected, false);
  assert.equal(parseResult({ apiResultCode: 'A1011' }, 'create').authFailed, true);
  assert.equal(parseResult({ apiResultCode: 'A1000', apiResultData: { success: false, errorCode: 'ADDRESS', errorMsg: '地址错误' } }, 'create').rejected, true);
});
test('actual provider request preserves independent SF ID and account/env; token retries stay on route', async t => {
  const runtime = createRuntime(), requests = [], tokenCalls = [];
  const env = { SF_HONGCHENG_SANDBOX_CLIENT_CODE: 'test-hongcheng', SF_HONGCHENG_SANDBOX_MONTHLY_CARD: 'test-monthly', SF_HUICHUAN_PROD_CLIENT_CODE: 'test-huichuan' };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]])); Object.assign(process.env, env);
  t.after(() => { for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  for (const id of ['sandbox', 'huichuan:production']) runtime.put('sf_tokens', { _id: id, accessToken: id + '-token', expiresAt: Date.now() + 600000 });
  runtime.put('system_config', { _id: 'sf_senders_hongcheng_sandbox', senderMap: { seller: { contact: '寄件人', tel: '13800000000', address: '广东省深圳市仓库' } } });
  let authRetry = true;
  const provider = createProvider({ db: runtime.db, cloud: { callFunction: async input => { tokenCalls.push(input); return { result: { success: true } }; } }, fetch: async (url, options) => {
    const body = Object.fromEntries(new URLSearchParams(options.body)); requests.push({ url, body, msg: JSON.parse(body.msgData) });
    const result = authRetry ? { apiResultCode: 'A1011' } : success(body.serviceCode === 'EXP_RECE_UPDATE_ORDER' ? { resStatus: '2' } : { waybillNoInfoList: [{ waybillType: 1, waybillNo: 'SF-TEST' }] });
    authRetry = false; return { ok: true, text: async () => JSON.stringify(result) };
  } });
  const opts = await provider.options(); assert.equal(opts.senderMap.seller.contact, '寄件人');
  const record = { ...opts, sfOrderId: 'DIRECT-independent-id', sender: opts.senderMap.seller, receiver: { contact: '收件', tel: '13900000000', address: '上海市测试街道' },
    parcel: { payMethod: 'prepaid', cargoName: '手机', cargoCount: 3, weight: 1, remark: '测试' }, waybillNo: 'SF-TEST' };
  assert.equal((await provider.request(record, 'create')).waybillNo, 'SF-TEST');
  assert.equal(requests[0].msg.orderId, record.sfOrderId); assert.equal(requests[0].msg.parcelQty, 1);
  assert.equal(requests[0].msg.payMethod, 1); assert.equal(requests[0].msg.monthlyCard, 'test-monthly');
  assert.equal(requests[0].msg.cargoDetails[0].count, 3); assert.equal(requests[0].msg.contactInfoList[1].contact, '收件');
  assert.equal(requests[0].body.requestID, requests[1].body.requestID);
  assert.equal(tokenCalls[1].data.forceRefresh, true);
  runtime.put('system_config', { _id: 'sf_express', activeProfile: 'huichuan', env: 'production' });
  await provider.request(record, 'query'); await provider.request(record, 'cancel');
  for (const r of requests) { assert.equal(r.body.partnerID, 'test-hongcheng'); assert.ok(r.url.includes('sbox')); assert.equal(r.body.accessToken, 'sandbox-token'); }
  await provider.request({ ...record, sfConfigProfile: 'huichuan', env: 'production' }, 'query');
  assert.equal(requests.at(-1).body.partnerID, 'test-huichuan'); assert.equal(requests.at(-1).body.accessToken, 'huichuan:production-token');
  assert.equal(sfProfile.route(), undefined);
});
test('plugin uses captured account, environment, template and token without PDF requests; disabled config fails closed', async t => {
  const runtime = createRuntime(), tokenCalls = [];
  const env = { SF_HUICHUAN_PROD_CLIENT_CODE: 'plugin-huichuan', SF_HUICHUAN_PROD_PRINT_TEMPLATE_CODE: 'template-huichuan', SF_HUICHUAN_PROD_CUSTOM_TEMPLATE_CODE: 'custom-huichuan' };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]])); Object.assign(process.env, env);
  t.after(() => { for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  runtime.put('system_config', { _id: 'sf_express', activeProfile: 'hongcheng', env: 'sandbox', pluginPrintEnabledByProfile: { huichuan: { production: true } } });
  runtime.put('sf_tokens', { _id: 'huichuan:production', accessToken: 'mock-plugin-token', expiresAt: Date.now() + 600000 });
  const provider = createProvider({ db: runtime.db, cloud: { callFunction: async input => { tokenCalls.push(input); return { result: { success: true } }; } }, fetch: async () => { throw new Error('Must not request PDF or SF order'); } });
  const record = { sfConfigProfile: 'huichuan', env: 'production', waybillNo: 'SF-MOCK', parcel: { remark: '原始备注' } };
  assert.equal((await provider.pluginConfig(record)).pluginPrintEnabled, true); assert.equal(tokenCalls.length, 0);
  const prepared = await provider.pluginPrepare(record, true);
  assert.equal(prepared.partnerID, 'plugin-huichuan'); assert.equal(prepared.templateCode, 'template-huichuan');
  assert.equal(prepared.customTemplateCode, 'custom-huichuan'); assert.equal(prepared.accessToken, 'mock-plugin-token');
  assert.deepEqual(prepared.documents, [{ masterWaybillNo: 'SF-MOCK', remark: '原始备注', customData: { hc_text: '原始备注' } }]);
  assert.deepEqual(tokenCalls[0].data, { forceRefresh: true, sfEnv: 'production', sfConfigProfile: 'huichuan' });
  runtime.put('system_config', { _id: 'sf_express', pluginPrintEnabledByProfile: { huichuan: { production: false } } });
  await assert.rejects(provider.pluginPrepare(record, false), /未开启/); assert.equal(tokenCalls.length, 1);
});
