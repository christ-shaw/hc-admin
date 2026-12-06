const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, endpoint } = require('./runtime.cjs');

function setup() {
  const app = fixture();
  const order = app.tables.orders.source;
  Object.assign(order, { orderAttribute: 'rental2', orderType: 'newBusiness' });
  order.products.push({ ...order.products[0], specification: '256G', quantity: 2 });
  const main = endpoint('manageAfterSaleOrders', app);
  const call = (action, input = {}) => main({ data: { orderId: 'source', action, ...input } });
  const register = (lines = [{ key: 'apple/iphone/128g', quantity: 3 }], extra = {}) => call('registerReturn', {
    requestId: 'first', trackingNumbers: ['甲', '乙'], lines, ...extra,
  });
  function inbound(id, trackingNumber, items) {
    app.tables.inbound_records ||= {};
    app.tables.inbound_records[id] = { _id: id, trackingNumber, inboundDate: '2026-11-29',
      phoneModels: items.map(([model, quantity]) => ({ model, quantity })) };
  }
  const sync = () => call('reconcileReturns');
  const confirm = (issue, quantities, returnId = 'first') => call('confirmReturnException', {
    returnId, inboundId: issue.inboundId, token: issue.token, quantities,
  });
  return { app, call, register, inbound, sync, confirm };

}

test('原单登记类型、多个型号、单号去重、重复提交及累计可登记余量', async () => {
  const { app, register } = setup();
  const lines = [{ key: 'apple/iphone/128g', quantity: 3 }, { key: 'apple/iphone/256g', quantity: 2 }];
  const payload = { trackingNumbers: ['甲', '乙', '甲'] };
  const result = await register(lines, payload);
  assert.equal(result.records[0].status, '待核对');
  assert.deepEqual(result.records[0].trackingNumbers, ['甲', '乙']);
  assert.equal((await register(lines, payload)).records.length, 1);
  assert.equal((await register(undefined)).success, false);
  assert.equal((await register(lines, { requestId: 'next' })).success, false);
  assert.equal((await register([], { requestId: 'blank' })).success, false);
  assert.equal((await register(undefined, { trackingNumbers: [] })).success, false);
  assert.deepEqual(Object.keys(app.tables.orders), ['source']);
  assert.equal(app.tables.inbound_records, undefined);
});

test('已有入库登记即自动核对，后来入库由后台逐批核对，重复扫描不重计', async () => {
  const { app, call, register, inbound } = setup();
  const { reconcilePending } = require('../../cloud_functions/manageAfterSaleOrders/saleReturns');
  inbound('1', '甲', [['Apple / iPhone / 128G', 2]]);
  let record = (await register()).records[0];
  assert.equal(record.status, '部分入库');
  assert.equal(record.checks[0].method, 'auto');
  assert.equal(record.shortage, undefined);
  inbound('2', '乙', [['iPhone 128G', 1]]);
  await reconcilePending(app.db);
  await reconcilePending(app.db);
  record = (await call('getReturns')).records[0];
  assert.equal(record.status, '已全部入库');
  assert.equal(record.lines[0].received, 3);
  assert.equal(record.checks.length, 2);
  assert.deepEqual(record.exceptions, []);
  assert.deepEqual(Object.keys(app.tables.inbound_records), ['1','2']);
});

test('错型、规格缺失与超量在订单上处理；用户确认只能计入本单可收的台数', async () => {
  const { register, inbound, sync, confirm, app } = setup();
  await register([{ key:'apple/iphone/128g', quantity:2 }, { key:'apple/iphone/256g', quantity:1 }]);
  inbound('mixed', '乙', [['iPhone / 128G', 3], ['iPhone / 512G', 1], ['iPhone', 1]]);
  const row = (await sync()).records[0].exceptions[0];
  assert.deepEqual(row.items.map(i => i.maximum), [2, 0, 0]);
  assert.equal(app.tables.inbound_records.mixed.afterSaleAllocated, undefined);
  assert.equal((await confirm(row, [2,1,0])).success, false);
  const r = (await confirm(row, [2,0,0])).records[0];
  assert.equal(r.status, '部分入库');
  assert.deepEqual(r.lines.map(l => l.received), [2,0]);
  assert.equal(r.checks[0].method, 'user');
  assert.ok(r.checks[0].checkedBy);
  assert.deepEqual((await confirm(row, [2,0,0])).records[0].exceptions, []);
  assert.equal((await sync()).records[0].lines[0].received, 2);
});

test('所有单号到货才提示少收，用户确认差异后仍可自动计入后续到货', async () => {
  const { register, inbound, call, sync } = setup();
  inbound('a', '甲', [['iPhone 128G', 1]]);
  await register();
  inbound('b', '乙', [['iPhone 128G', 1]]);
  let r = (await sync()).records[0];
  assert.match(r.shortage.detail, /少 1 台/);
  r = (await call('acknowledgeShortage', { returnId:r.id, token:r.shortage.token })).records[0];
  assert.ok(r.shortage.confirmedAt);
  assert.equal(r.lines[0].received, 2);
  inbound('c', '乙', [['iPhone 128G', 1]]);
  r = (await sync()).records[0];
  assert.equal(r.status, '已全部入库');
  assert.equal(r.shortage, undefined);
});

test('错型确认后原登记追加新单号，保留历史，按实际到货自动补足且重复提交不重计', async () => {
  const { app, register, inbound, call, confirm } = setup();
  const append = trackingNumbers => call('appendReturnTracking', { returnId: 'first', trackingNumbers });
  inbound('a', '甲', [['iPhone 128G', 2]]);
  inbound('b', '乙', [['iPhone 512G', 1]]);
  let r = (await register()).records[0];
  r = (await confirm(r.exceptions[0], [0])).records[0];
  const originalChecks = r.checks;
  r = (await call('acknowledgeShortage', { returnId: r.id, token: r.shortage.token })).records[0];
  const shortage = r.shortage;
  app.tables.roles.role.actionPermissions = ['orders:read'];
  assert.equal((await append(['丙'])).code, 'PERMISSION_DENIED');
  app.tables.roles.role.actionPermissions = ['orders:read', 'orders:update'];
  assert.equal((await append([' '])).success, false);
  assert.equal((await call('appendReturnTracking', { returnId: 'missing', trackingNumbers: ['丙'] })).success, false);
  r = (await append(['丙', '丙', '乙'])).records[0];
  assert.deepEqual(r.trackingNumbers, ['甲', '乙', '丙']);
  assert.deepEqual(r.checks, originalChecks);
  assert.deepEqual(r.pastShortages, [shortage]);
  assert.equal(r.shortage, undefined);
  assert.equal(r.lines[0].received, 2);
  inbound('c', '丙', [['iPhone 128G', 1]]);
  await require('../../cloud_functions/manageAfterSaleOrders/saleReturns').reconcilePending(app.db);
  r = (await call('getReturns')).records[0];
  assert.equal(r.status, '已全部入库');
  assert.equal(r.lines[0].quantity, 3);
  assert.equal(r.lines[0].received, 3);
  assert.deepEqual(r.checks.slice(0, 2), originalChecks);
  assert.equal(r.checks[2].method, 'auto');
  assert.deepEqual((await append(['丙'])).records, [r]);
  assert.equal((await append(['丁'])).success, false);
});

test('一次补录多个单号会即时核对已有入库，其他登记不变', async () => {
  const { register, inbound, call } = setup();
  await register(undefined, { requestId: 'another', trackingNumbers: ['其他'] });
  const other = (await register()).records[0];
  inbound('c', '丙', [['iPhone 128G', 1]]);
  inbound('d', '丁', [['iPhone 128G', 2]]);
  const result = await call('appendReturnTracking', { returnId: 'first', trackingNumbers: ['丙', '丁'] });
  assert.deepEqual(result.records[0], other);
  assert.equal(result.records[1].status, '已全部入库');
  assert.deepEqual(result.records[1].trackingNumbers, ['甲', '乙', '丙', '丁']);
});

test('同号跨原单有歧义时不自动分配，两人选择同一入库不能重复累计', async () => {
  const { app, register, inbound, call, sync, confirm } = setup();
  app.tables.orders.other = { ...app.tables.orders.source, _id:'other' };
  await register();
  await register(undefined, { orderId:'other', requestId:'second' });
  inbound('shared', '甲', [['iPhone 128G', 3]]);
  const first = (await sync()).records[0].exceptions[0];
  const second = (await call('reconcileReturns', { orderId:'other' })).records[0].exceptions[0];
  assert.match(first.reason, /多笔退货/);
  await Promise.all([confirm(first, [3]), call('confirmReturnException', { orderId:'other', returnId:'second', inboundId:'shared', token:second.token, quantities:[3] })]);
  assert.equal(app.tables.inbound_records.shared.afterSaleAllocated[0], 3);
  assert.equal(Object.values(app.tables.orders).reduce((n, o) => n + o.afterSaleReturns[0].lines[0].received, 0), 3);
});

test('分批合计超量时不按查询顺序抢先计入；确认前重新检查仓库事实', async () => {
  const { register, inbound, sync, confirm, app } = setup();
  await register();
  inbound('a', '甲', [['iPhone 128G', 2]]);
  inbound('b', '乙', [['iPhone 128G', 2]]);
  const r = (await sync()).records[0];
  assert.equal(r.lines[0].received, 0);
  assert.equal(r.exceptions.length, 2);
  app.tables.inbound_records.a.phoneModels[0].model = 'B';
  assert.equal((await confirm(r.exceptions[0], [2])).success, false);
  assert.equal(app.tables.inbound_records.a.afterSaleAllocated, undefined);
});

test('错型确认可计入零台，只读和仅仓库角色无法确认，订单编辑用户可以处理', async () => {
  const { app, register, inbound, call, confirm } = setup();
  const order = app.tables.orders.source;
  for (const [field,value] of [['orderAttribute','rental1'],['orderType','postRentalShip'],['cancellationState','cancelled'],['afterSaleSourceOrderId','old']]) {
    const prior = order[field]; order[field] = value;
    assert.equal((await register()).success, false); order[field] = prior;
  }
  Object.assign(order, order.products[0], { products:[] });
  inbound('a', '甲', [['B',1]]);
  const e = (await register()).records[0].exceptions[0];
  app.tables.roles.role.actionPermissions = ['orders:read','inbound:read','inbound:create'];
  assert.equal((await call('getReturns')).success, true);
  assert.equal((await confirm(e,[0])).code, 'PERMISSION_DENIED');
  app.tables.roles.role.actionPermissions = ['orders:read','orders:update'];
  const r = (await confirm(e,[0])).records[0];
  assert.equal(r.lines[0].received,0);
  assert.deepEqual(r.exceptions,[]);
  assert.match(r.checks[0].reason,/型号/);
});

test('取消零实收登记保留错型记录，恢复额度，后续包裹仅核对新登记', async () => {
  const { app, call, register, inbound, confirm, sync } = setup();
  inbound('wrong', '甲', [['iPhone 512G', 1]]);
  const first = (await register()).records[0];
  const checked = (await confirm(first.exceptions[0], [0])).records[0];
  const cancel = () => call('cancelReturn', { returnId: first.id });
  app.tables.roles.role.actionPermissions = ['orders:read'];
  assert.equal((await cancel()).code, 'PERMISSION_DENIED');
  app.tables.roles.role.actionPermissions.push('orders:update');
  const result = await cancel();
  const record = result.records[0];
  assert.equal(record.status, '已取消');
  assert.ok(record.cancelledBy && record.cancelledAt);
  assert.deepEqual(record.checks, checked.checks);
  assert.equal(result.products[0].available, 10);
  assert.deepEqual((await cancel()).records, [record]);
  assert.equal((await call('appendReturnTracking', { returnId: first.id, trackingNumbers: ['丙'] })).success, false);
  assert.equal((await confirm(first.exceptions[0], [0])).success, false);
  inbound('later', '乙', [['iPhone 128G', 3]]);
  assert.deepEqual((await sync()).records, [record]);
  assert.equal(app.tables.inbound_records.later.afterSaleAllocated, undefined);
  assert.deepEqual((await register()).records, [record]);
  const newReturn = await register(undefined, { requestId: 'new', trackingNumbers: ['乙'] });
  assert.deepEqual(newReturn.records[0], record);
  assert.equal(newReturn.records[1].status, '已全部入库');
  assert.equal(newReturn.records[1].checks[0].method, 'auto');
});

test('部分或全部实收时不能取消，入库分配及登记数量保持一致', async () => {
  for (const quantity of [1, 3]) {
    const { app, call, register, inbound } = setup();
    inbound('received', '甲', [['iPhone 128G', quantity]]);
    const initial = await register();
    const result = await call('cancelReturn', { returnId: 'first' });
    assert.equal(result.success, false);
    assert.match(result.errMsg, /已有实收/);
    assert.deepEqual((await call('getReturns')).records, initial.records);
    assert.equal(app.tables.inbound_records.received.afterSaleAllocated[0], quantity);
  }
});

test('自动核对与取消并发时只会保留一个结果', async () => {
  const { app, call, register, inbound, sync } = setup();
  await register();
  inbound('race', '甲', [['iPhone 128G', 1]]);
  await Promise.all([sync(), call('cancelReturn', { returnId: 'first' })]);
  const r = (await sync()).records[0];
  const expected = r.status === '已取消' ? 0 : 1;
  assert.equal(r.lines[0].received, expected);
  assert.equal(app.tables.inbound_records.race.afterSaleAllocated?.[0] || 0, expected);
});

test('其他订单中已取消的同号不阻止当前登记自动核对', async () => {
  const { app, call, register, inbound } = setup();
  app.tables.orders.other = { ...app.tables.orders.source, _id: 'other' };
  await register(undefined, { orderId: 'other' });
  assert.equal((await call('cancelReturn', { orderId: 'other', returnId: 'first' })).success, true);
  inbound('parcel', '甲', [['iPhone 128G', 3]]);
  const result = await register();
  assert.equal(result.records[0].status, '已全部入库');
  assert.deepEqual(result.records[0].exceptions, []);
});

test('老版插件仍可生成原有服务订单，不创建统一售后处理单', async () => {
  const { app } = setup();
  const main = endpoint('importOrderFromAssist', app);
  const order = { sourceOrderNo:'123', salesChannel:'aRrz', shopName:'门店', responsiblePerson:'销售', orderDate:'2026-11-29', orderPerson:'客户',
    recipient:'客户', recipientPhone:'13800000000', recipientAddress:'地址', afterSaleRequestId:'old-plugin', remark:'旧插件服务订单',
    items:[{ sourceOrderItemNo:'123#1', brand:'Apple', productName:'iPhone', spec:'默认', specification:'默认', quantity:1 }] };
  const response = await main({ apiToken:'test-token', action:'createAfterSaleOrder', source:'rrzu', order });
  const result = JSON.parse(response.body);
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(app.tables.after_sale_cases, undefined);
});
