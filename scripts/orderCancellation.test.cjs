const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');
const { audit } = require('./audit-order-cancellation.cjs');

function setup(withOutbound = false) {
  const app = fixture();
  const order = app.tables.orders.source;
  Object.assign(order, { status: 'unshipped', trackingNumber: '', consigneeAddress: 'private-address', products: [{ quantity: 2 }] });
  app.tables.roles.role.pagePermissions = ['/orders'];
  if (withOutbound) {
    order.outboundRecordId = 'out';
    app.tables.outbound_records = { out: { _id: 'out', source: 'order', orderIds: ['source'], outboundStatus: 'pending' } };
  }
  const invoke = endpoint('manageOrderCancellation', app);
  const preview = () => invoke({ data: { action: 'previewOrderCancellation', orderId: 'source' } });
  const cancel = (version, requestId = 'r1') => invoke({ data: {
    action: 'cancelOrder', orderId: 'source', reason: '录入重复', requestId, previewVersion: version, operatorId: 'spoof',
  } });
  return { app, order, invoke, preview, cancel };
}

for (const withOutbound of [false, true]) {
  test('事务保留订单和历史，按请求与订单幂等，独占出库单=' + withOutbound, async () => {
    const { app, preview, cancel, invoke } = setup(withOutbound);
    const p = (await preview()).preview;
    assert.equal(p.allowed, true); assert.equal(p.quantity, 2);
    const results = await Promise.all([cancel(p.previewVersion), cancel(p.previewVersion, 'different')]);
    assert.ok(results.every(r => r.success));
    const task = results[0].task;
    assert.equal(task._id, results[1].task._id);
    assert.equal((await cancel(p.previewVersion)).task._id, task._id);
    assert.equal(Object.keys(app.tables.order_cancellation_tasks).length, 1);
    assert.equal(app.tables.orders.source.status, 'unshipped');
    assert.equal(app.tables.orders.source.cancellationState, 'cancelled');
    if (withOutbound) {
      assert.equal(app.tables.outbound_records.out.outboundStatus, 'cancelled');
      assert.equal(app.tables.orders.source.outboundRecordId, 'out');
    }
    const record = await invoke({ data: { action: 'getOrderCancellation', taskId: task._id } });
    assert.equal(record.task.operatorId, 'user');
    assert.equal(record.task.reason, '录入重复');
    assert.doesNotMatch(JSON.stringify(record.task), /private-address/);
  });
}

for (const [type, status, returnStatus, importSource] of [
  ['postRentalReturn', 'unshipped', '客户未退回', ''],
  ['postRentalShip', 'noShip', 'notReturned', 'manual-after-sale'],
  ['postRentalShip', 'unshipped', 'notReturned', 'hc-order-assist-after-sale'],
]) test('未履约的售后订单可单独撤销：' + type + '/' + (importSource || '后台录入'), async () => {
  const pending = status === 'unshipped';
  const { app, order, preview, cancel } = setup(pending);
  Object.assign(order, { orderType: type, status, returnStatus, importSource });
  if (importSource) order.afterSaleRequestId = 'as-request';
  if (importSource === 'manual-after-sale') {
    order.afterSaleSourceOrderId = 'parent';
    app.tables.orders.parent = { _id: 'parent', salesChannel: order.salesChannel,
      onlineOrderNumber: order.onlineOrderNumber, status: 'shipped', paymentAccount: '其他' };
  }
  if (importSource === 'hc-order-assist-after-sale') order.products[0].sourceOrderItemNo = 'as-item';
  const parent = structuredClone(app.tables.orders.parent);
  const p = (await preview()).preview;
  assert.equal(p.allowed, true, p.reasons.join(' '));
  assert.equal((await cancel(p.previewVersion)).success, true);
  assert.equal(app.tables.orders.source.cancellationState, 'cancelled');
  assert.deepEqual(app.tables.orders.parent, parent);
  if (pending) assert.equal(app.tables.outbound_records.out.outboundStatus, 'cancelled');
});

test('售后预检通过后发生回库，旧预检不能撤销', async () => {
  const { order, preview, cancel } = setup(true);
  Object.assign(order, { orderType: 'postRentalReturn', returnStatus: 'notReturned' });
  const p = (await preview()).preview;
  assert.equal(p.allowed, true);
  order.returnStatus = 'returned';
  assert.equal((await cancel(p.previewVersion)).code, 'STALE_PREVIEW');
  assert.equal((await preview()).preview.scope, 'reshipment');
});

function cancelledWaybills() {
  const s = setup(true);
  Object.assign(s.order, { sfExpressOrderRecordId: 'sf2', priorTrackingNumber: 'SF1' });
  s.app.tables.sf_express_orders = Object.fromEntries([1, 2].map(n => [`sf${n}`, {
    _id: `sf${n}`, sourceOrderId: 'source', linkedOrderIds: ['source'], linkedOutboundIds: ['out'],
    status: 'cancelled', shipmentStatus: 'cancelled', cancelTime: '2026-12-05T09:27:12.348Z', waybillNo: `SF${n}`,
  }]));
  return s;
}

test('普通订单的多次历史运单均已取消时可撤销，保留运单及审计记录', async () => {
  const { app, order, preview, cancel } = cancelledWaybills();
  const carriers = structuredClone(app.tables.sf_express_orders);
  const p = (await preview()).preview;
  assert.equal(p.allowed, true, p.reasons.join(' '));
  assert.deepEqual(p.waybills, ['SF1', 'SF2']);
  const result = await cancel(p.previewVersion);
  assert.equal(result.success, true);
  assert.equal(app.tables.orders.source.cancellationState, 'cancelled');
  assert.equal(app.tables.outbound_records.out.outboundStatus, 'cancelled');
  assert.deepEqual(result.task.sfIds, ['sf1', 'sf2']);
  assert.deepEqual(result.task.waybills, ['SF1', 'SF2']);
  assert.deepEqual(app.tables.sf_express_orders, carriers);
  assert.equal(order.priorTrackingNumber, 'SF1');
});

for (const [name, change] of [
  ['仍有效', s => { s.app.tables.sf_express_orders.sf1.status = 'applied'; }],
  ['取消缺少回执时间', s => { delete s.app.tables.sf_express_orders.sf1.cancelTime; }],
  ['取消结果未知', s => { s.app.tables.sf_express_orders.sf1.status = 'cancel_unknown'; }],
  ['已有交接', s => { s.app.tables.sf_express_orders.sf1.handedOverAt = 'earlier'; }],
  ['已有揽收', s => { s.app.tables.sf_express_orders.sf1.pickedUpAt = 'earlier'; }],
  ['历史交接未清除', s => { s.app.tables.sf_express_orders.sf1.shipmentHistory = [{ action: 'confirm_handover' }]; }],
  ['关联其他订单', s => { s.app.tables.sf_express_orders.sf1.linkedOrderIds.push('other'); }],
  ['关联其他出库单', s => { s.app.tables.sf_express_orders.sf1.linkedOutboundIds.push('other'); }],
  ['来源订单不匹配', s => { s.app.tables.sf_express_orders.sf1.sourceOrderId = 'other'; }],
  ['运单记录缺失', s => { s.order.sfExpressOrderRecordId = 'missing'; }],
  ['历史单号无法核实', s => { s.order.priorTrackingNumber = 'UNKNOWN'; }],
  ['出库已完成', s => { s.app.tables.outbound_records.out.outboundStatus = 'completed'; }],
  ['订单已收款', s => { s.order.paymentAccount = '其他'; }],
]) test('普通订单取消运单仍保留拦截：' + name, async () => {
  const s = cancelledWaybills(); change(s);
  const before = structuredClone(s.app.tables);
  const p = (await s.preview()).preview;
  assert.equal(p.allowed, false);
  assert.equal((await s.cancel(p.previewVersion)).code, 'REVIEW_REQUIRED');
  assert.deepEqual(s.app.tables, before);
});

test('普通订单预检后顺丰回执改变必须重新预检', async () => {
  const { app, preview, cancel } = cancelledWaybills();
  const p = (await preview()).preview;
  app.tables.sf_express_orders.sf1.cancelTime = '2026-12-05T10:00:00.000Z';
  assert.equal((await cancel(p.previewVersion)).code, 'STALE_PREVIEW');
  assert.equal(app.tables.orders.source.cancellationState, undefined);
  assert.equal(app.tables.outbound_records.out.outboundStatus, 'pending');
});

function returnedReshipment() {
  const s = setup(true);
  Object.assign(s.order, { orderType: 'postRentalShip', returnStatus: 'returned', needsOutbound: true,
    returnTrackingNumbers: 'INBOUND-1', paymentAccount: '其他', sfExpressOrderRecordId: 'sf' });
  s.app.tables.inbound_records = { receipt: { _id: 'receipt', trackingNumber: 'INBOUND-1', quantity: 2 } };
  const sf = { _id: 'sf', sourceOrderId: 'source', linkedOrderIds: ['source'], linkedOutboundIds: ['out'],
    status: 'failed', isCurrent: true, shipmentStatus: 'packing', errorCode: '6109',
    responseSummary: JSON.stringify({ apiResultCode: 'A1000', apiResultData: JSON.stringify({
      success: false, errorCode: '6109', errorMsg: '到件方所在省为空',
    }) }) };
  s.app.tables.sf_express_orders = { sf };
  return { ...s, sf, stop: previewVersion => s.invoke({ data: { action: 'cancelReshipment', orderId: 'source',
    reason: '客户无需补发', requestId: 'stop', previewVersion } }) };
}

test('拒单未生成运单可只取消补发，保留入库、财务和售后单，重复提交幂等', async () => {
  const { app, preview, cancel, stop } = returnedReshipment();
  const before = structuredClone(app.tables);
  const p = (await preview()).preview;
  assert.equal(p.scope, 'reshipment'); assert.equal(p.allowed, true, p.reasons.join(' '));
  assert.deepEqual(app.tables, before);
  assert.equal((await cancel(p.previewVersion)).code, 'STALE_PREVIEW');
  const { task } = await stop(p.previewVersion);
  assert.equal(task.scope, 'reshipment');
  assert.equal((await stop(p.previewVersion)).task._id, task._id);
  const order = app.tables.orders.source;
  assert.equal(order.status, 'noShip'); assert.equal(order.needsOutbound, false);
  assert.equal(order.afterSaleReshipCancellationTaskId, task._id); assert.equal(order.cancellationState, undefined);
  assert.equal(order.returnStatus, 'returned'); assert.equal(order.returnTrackingNumbers, 'INBOUND-1');
  assert.equal(order.paymentAccount, '其他'); assert.equal(app.tables.outbound_records.out.outboundStatus, 'cancelled');
  assert.deepEqual(app.tables.inbound_records, before.inbound_records);
  assert.equal(app.tables.sf_express_orders.sf.isCurrent, false);
  assert.equal((await endpoint('updateOrder', app)({ data: { _id: 'source', updateData: { needsOutbound: true } } })).success, false);
});

for (const [name, patch] of [
  ['已交接', { handedOverAt: 'now' }], ['已揽收', { shipmentStatus: 'picked_up' }],
  ['申请中', { status: 'applying' }], ['收单状态未知', { responseSummary: '' }],
  ['有效面单', { status: 'applied', waybillNo: 'SF1' }], ['共享包裹', { linkedOrderIds: ['source','other'] }],
]) test('已回库订单预检后物流变化应阻止取消补发：' + name, async () => {
  const { sf, preview, stop, app } = returnedReshipment();
  const p = (await preview()).preview;
  Object.assign(sf, patch);
  assert.equal((await stop(p.previewVersion)).code, 'STALE_PREVIEW');
  assert.equal((await preview()).preview.allowed, false);
  assert.equal(app.tables.outbound_records.out.outboundStatus, 'pending');
});

test('独占面单有顺丰取消回执后可继续取消补发', async () => {
  const { sf, order, preview } = returnedReshipment();
  Object.assign(sf, { status: 'cancelled', shipmentStatus: 'cancelled', cancelTime: 'now', waybillNo: 'SF1' });
  order.priorTrackingNumber = 'SF1';
  assert.equal((await preview()).preview.allowed, true);
  order.priorTrackingNumber = 'unrelated';
  assert.equal((await preview()).preview.allowed, false);
});

test('已完成出库的补发只有在能核实封箱、面单已取消且没有交接时才可作废', async () => {
  const { app, sf, order, preview, stop } = returnedReshipment();
  Object.assign(order, { status: 'shipped', trackingNumber: 'SF1' });
  Object.assign(app.tables.outbound_records.out, { completedAt: 'now', outboundStatus: 'completed',
    sfExpressOrderRecordId: 'sf', trackingNumber: 'SF1' });
  Object.assign(sf, { status: 'applied', waybillNo: 'SF1', shipmentStatus: 'sealed',
    shipmentHistory: [{ action: 'all_outbounds_completed', outboundRecordId: 'out' }] });
  assert.equal((await preview()).preview.allowed, false);
  Object.assign(sf, { status: 'cancelled', shipmentStatus: 'cancelled', cancelTime: 'now' });
  sf.handedOverAt = 'earlier';
  assert.equal((await preview()).preview.allowed, false);
  delete sf.handedOverAt;
  const p = (await preview()).preview;
  assert.equal(p.allowed, true);
  assert.equal((await stop(p.previewVersion)).success, true);
  assert.equal(app.tables.outbound_records.out.outboundStatus, 'cancelled');
  assert.equal(app.tables.orders.source.returnStatus, 'returned');
});

test('经办人优先使用撤销时的昵称，旧记录按原经办人查找，找不到时保留记录', async () => {
  const { app, preview, cancel, invoke } = setup();
  app.tables.user_roles.assigned.nickName = '小林';
  const p = (await preview()).preview;
  const { task } = await cancel(p.previewVersion);
  assert.equal(task.operatorName, '小林');
  const read = async () => (await invoke({ data: { action: 'getOrderCancellation', taskId: task._id } })).task;
  app.tables.user_roles.assigned.nickName = '同名新账号';
  assert.equal((await read()).operatorName, '小林');
  const old = app.tables.order_cancellation_tasks[task._id];
  delete old.operatorName;
  old.operatorId = 'former-user';
  app.tables.permission_users = { former: { userId: 'former-user', username: '仓库小陈' } };
  assert.equal((await read()).operatorName, '仓库小陈');
  app.tables.permission_users.former.username = 'former-user';
  assert.equal((await read()).operatorName, undefined);
});

test('中途订单写入失败，任务与出库作废也回滚', async () => {
  const { app, preview, cancel } = setup(true);
  const p = (await preview()).preview;
  const start = app.db.startTransaction;
  app.db.startTransaction = async () => {
    const tx = await start(), collection = tx.collection;
    tx.collection = name => {
      const c = collection(name), doc = c.doc;
      if (name === 'orders') c.doc = id => ({ ...doc(id), update: async () => { throw Error('injected write failure'); } });
      return c;
    };
    return tx;
  };
  assert.equal((await cancel(p.previewVersion)).success, false);
  assert.equal(app.tables.orders.source.cancellationState, undefined);
  assert.equal(app.tables.outbound_records.out.outboundStatus, 'pending');
  assert.deepEqual(Object.keys(app.tables.order_cancellation_tasks || {}), []);
});

test('预览后发货使版本失效；并发发货与撤销只有一个提交', async () => {
  for (const concurrent of [false, true]) {
    const { app, preview, cancel } = setup(true);
    const p = (await preview()).preview;
    const ship = () => endpoint('completeOutbound', app)({ data: { outboundId: 'out', trackingNumber: 'SF123' } });
    const [s, c] = concurrent ? await Promise.all([ship(), cancel(p.previewVersion)]) : [await ship(), await cancel(p.previewVersion)];
    assert.equal(Number(s.success) + Number(c.success), 1);
    if (s.success) {
      assert.equal(c.code, 'STALE_PREVIEW');
      assert.equal(app.tables.orders.source.status, 'shipped');
      assert.equal(app.tables.outbound_records.out.outboundStatus, 'completed');
    } else assert.equal(app.tables.outbound_records.out.outboundStatus, 'cancelled');
  }
});

const blocked = [
  ['售后退回在途', ({ order }) => Object.assign(order, { orderType: 'postRentalReturn', returnStatus: 'inTransit' }), '回库'],
  ['售后已填归还单号', ({ order }) => Object.assign(order, { orderType: 'postRentalShip', returnTrackingNumbers: 'SF123' }), '归还物流'],
  ['售后已有寄出运单', ({ order }) => Object.assign(order, { orderType: 'postRentalShip', trackingNumber: 'SF123' }), '运单'],
  ['售后待出库但已收款', ({ order }) => Object.assign(order, { orderType: 'postRentalShip', paymentAccount: '其他' }), '收款'],
  ['售后有追加批次', ({ order }) => Object.assign(order, { orderType: 'postRentalShip', importSource: 'hc-order-assist-after-sale',
    afterSaleRequestId: 'as-request', importBatchState: 'appended' }), '批次'],
  ['手填运单', ({ order }) => { order.trackingNumber = 'legacy'; }, '运单'],
  ['清空过运单', ({ order }) => { order.priorTrackingNumber = 'old'; }, '运单'],
  ['反向顺丰共享', ({ app }) => { app.tables.sf_express_orders = { sf: { _id: 'sf', linkedOrderIds: ['source', 'second'], waybillNo: 'SF123' } }; }, '顺丰'],
  ['共用出库单', ({ app }) => { app.tables.outbound_records.out.orderIds.push('second'); }, 'second'],
  ['其他订单单向引用', ({ app }) => { app.tables.orders.second = { _id: 'second', linkedOutboundId: 'out' }; }, 'second'],
  ['仅有反向出库关联', ({ order }) => { delete order.outboundRecordId; }, '双向'],
  ['缺失关联出库单', ({ order }) => { order.linkedOutboundId = 'missing'; }, 'missing'],
  ['已有收款', ({ order }) => { order.products[0].paymentSplits = '[{"account":"XX微信","amount":2}]'; }, '收款'],
  ['已开票', ({ app }) => { app.tables.invoiceOrderLinks = { source: { _id: 'source', invoiceId: 'INV1' } }; }, 'INV1'],
  ['售后反向关联', ({ app }) => { app.tables.after_sale_cases = { as: { _id: 'as', replacementOrderId: 'source' } }; }, '售后'],
  ['追加导入', ({ order }) => { order.importSource = 'hc-order-assist'; order.importBatchState = 'appended'; }, '批次'],
  ['顺丰状态不明', ({ order }) => { order.sfExpressOrderRecordId = 'missing'; }, '顺丰'],
];
for (const [name, change, expected] of blocked) test(name + '拦截且不写入', async () => {
  const s = setup(true); change(s);
  const p = (await s.preview()).preview;
  assert.equal(p.allowed, false); assert.ok(p.reasons.join(' ').includes(expected));
  assert.equal((await s.cancel(p.previewVersion)).code, 'REVIEW_REQUIRED');
  assert.equal(s.app.tables.orders.source.cancellationState, undefined);
  assert.equal(s.app.tables.order_cancellation_tasks, undefined);
});

test('订单范围及独立操作权限均由服务器校验，旧页面不能删除', async () => {
  const { app, cancel, preview } = setup();
  const p = (await preview()).preview;
  for (const [pages, actions] of [[[], ['orders:cancel']], [['/orders'], ['orders:delete']]]) {
    Object.assign(app.tables.roles.role, { pagePermissions: pages, actionPermissions: actions });
    assert.equal((await cancel(p.previewVersion)).code, 'ACCESS_DENIED');
    assert.equal((await preview()).code, 'ACCESS_DENIED');
  }
  assert.equal((await endpoint('manageOrderCancellation', app, { anonymous: true })({ data: { action: 'cancelOrder', currentUser: { id: 'user' } } })).code, 'LOGIN_REQUIRED');
  assert.equal((await endpoint('deleteOrder', app)({ data: { _id: 'source' } })).success, false);
  assert.ok(app.tables.orders.source); assert.equal(app.tables.order_cancellation_tasks, undefined);
});
test('已作废单不能编辑、生成或完成出库，未知出库状态不能发货', async () => {
  const { app, preview, cancel } = setup(true);
  await cancel((await preview()).preview.previewVersion);
  for (const [name, data] of [
    ['updateOrder', { _id: 'source', updateData: { status: 'shipped', cancellationState: 'active' } }],
    ['generateOutboundFromOrders', { orderIds: ['source'], shippingMethod: 'prepaid' }],
    ['updateRecord', { type: 'outbound', recordId: 'out', updateData: { outboundStatus: 'pending' } }],
    ['completeOutbound', { outboundId: 'out', trackingNumber: 'manual' }],
  ]) assert.equal((await endpoint(name, app)({ data })).success, false, name);
  assert.equal(app.tables.outbound_records.out.outboundStatus, 'cancelled');
  delete app.tables.outbound_records.out.outboundStatus;
  assert.equal((await endpoint('completeOutbound', app)({ data: { outboundId: 'out', trackingNumber: 'manual' } })).success, false);
});

function copiedOrder() {
  const s = setup(true);
  const { orders, outbound_records } = s.app.tables;
  const key = 'rrzu:123#1';
  Object.assign(s.order, { orderSource: 'new', orderType: 'newBusiness', customerIngestVersion: 1,
    customerIngestActor: 'user', products: [{ sourceOrderItemNo: key, productName: '耗材', quantity: 20 }] });
  orders.original = { _id: 'original', status: 'shipped', importSource: 'hc-order-assist', importBatchState: 'single',
    onlineOrderNumber: '123', salesChannel: s.order.salesChannel, outboundRecordId: 'originalOut',
    products: [{ sourceOrderItemNo: key, productName: '手机', quantity: 20 }] };
  outbound_records.originalOut = { _id: 'originalOut', orderIds: ['original'], outboundStatus: 'completed' };
  s.app.tables.order_import_logs = { first: { _id: 'first', sourceOrderNo: '123', sourceOrderItemNo: key,
    createdOrderId: 'original', status: 'success' } };
  return s;
}

test('旧手工副本沿用原单导入键，仅撤销副本和独占待出库单', async () => {
  const { app, preview, cancel } = copiedOrder();
  const before = structuredClone(app.tables);
  const p = (await preview()).preview;
  assert.equal(p.allowed, true, p.reasons.join(' '));
  assert.equal(p.quantity, 20);
  assert.deepEqual(p.orderIds, ['source']);
  const result = await cancel(p.previewVersion);
  assert.equal(result.success, true);
  assert.deepEqual(result.task.snapshot.importLogIds, []);
  assert.equal(app.tables.orders.source.cancellationState, 'cancelled');
  assert.equal(app.tables.outbound_records.out.outboundStatus, 'cancelled');
  assert.deepEqual(app.tables.orders.original, before.orders.original);
  assert.deepEqual(app.tables.outbound_records.originalOut, before.outbound_records.originalOut);
  assert.deepEqual(app.tables.order_import_logs, before.order_import_logs);
});

test('副本缺少人工创建凭据、导入归属不唯一、原单有追加或涉及收款时仍拦截', async () => {
  for (const change of [
    t => { delete t.orders.source.customerIngestActor; },
    t => { t.orders.source.customerIngestActor = 'service:hc-order-assist'; },
    t => { t.orders.source.importSource = 'hc-order-assist'; },
    t => { t.orders.source.importBatchState = 'appended'; },
    t => { t.orders.original.importBatchState = 'appended'; },
    t => { t.orders.original.salesChannel = 'other'; },
    t => { t.orders.source.products.push({ sourceOrderItemNo: 'unverified', quantity: 1 }); },
    t => { t.order_import_logs = {}; },
    t => { t.order_import_logs.other = { ...t.order_import_logs.first, _id: 'other' }; },
    t => { t.order_import_logs.first.createdOrderId = 'source'; },
    t => { t.orders.source.paymentAccount = '微信'; },
    t => { t.outbound_records.out.orderIds.push('original'); },
  ]) {
    const { app, preview } = copiedOrder();
    change(app.tables);
    assert.equal((await preview()).preview.allowed, false, String(change));
  }
});

test('副本预览后原单导入归属变化，确认时再次核对', async () => {
  const { app, preview, cancel } = copiedOrder();
  const p = (await preview()).preview;
  assert.equal(p.allowed, true);
  app.tables.order_import_logs.first.status = 'pending';
  assert.equal((await cancel(p.previewVersion)).success, false);
  assert.equal(app.tables.outbound_records.out.outboundStatus, 'pending');
});

test('确认单一导入批次才撤销，保留成功日志及原请求重放结果', async () => {
  const s = setup();
  Object.assign(s.order, { importSource: 'hc-order-assist', onlineOrderNumber: 'EXT', products: [{ sourceOrderItemNo: 'L1', quantity: 1 }] });
  s.app.tables.order_import_logs = { first: { _id: 'first', sourceOrderNo: 'EXT', sourceOrderItemNo: 'L1', createdOrderId: 'source', status: 'success' } };
  assert.equal((await s.preview()).preview.allowed, false);
  s.app.tables.order_import_logs.first.normalizedPayload = { products: s.order.products };
  const p = (await s.preview()).preview;
  assert.equal(p.allowed, true);
  const r = await s.cancel(p.previewVersion);
  assert.equal(s.app.tables.order_import_logs.first.cancellationTaskId, r.task._id);
  assert.equal(s.app.tables.order_import_logs.first.status, 'success');
  assert.equal(s.app.tables.order_import_logs.first.createdOrderId, 'source');
});

test('只读巡检识别孤立出库、缺失运单原单和矛盾指针', () => {
  const data = { orders: [{ _id: 'o', outboundRecordId: 'missing' }], outbound_records: [{ _id: 'b', orderIds: ['lost'] }],
    sf_express_orders: [{ _id: 'sf', status: 'applied', sourceOrderId: 'lost' }] };
  const original = structuredClone(data);
  assert.equal(audit(data).findings.length, 3);
  assert.deepEqual(data, original);
});

test('插件入口重放原货品、拒绝重导新货品，按外部号查物流跳过撤销单', async () => {
  const s = setup();
  const assist = endpoint('importOrderFromAssist', s.app);
  const item = { sourceOrderItemNo: 'SKU1', brand: '苹果', productName: '手机', specification: '默认', quantity: 2 };
  const order = { sourceOrderNo: 'EXT2', sourceStatusCode: 'PENDING_SHIPMENT', recipient: '测试', recipientPhone: '123',
    recipientAddress: '测试地址', salesChannel: 'yuntu', responsiblePerson: 'XX', items: [item] };
  const send = async data => JSON.parse((await assist({ apiToken: 'test-token', ...data })).body);
  const status = async () => (await send({ action: 'getImportStatus', sourceOrderNo: 'EXT2' })).data;
  assert.equal((await status()).state, 'notImported');
  const first = await send({ order });
  assert.equal(first.success, true, JSON.stringify(first));
  const orderId = first.data.orderId;
  assert.equal((await status()).orderId, orderId);
  assert.equal((await status()).state, 'active');
  const p = (await s.invoke({ data: { action: 'previewOrderCancellation', orderId } })).preview;
  assert.equal(p.allowed, true, JSON.stringify(p));
  const saved = await s.invoke({ data: { action: 'cancelOrder', orderId, reason: '重复下单', requestId: 'assist-cancel', previewVersion: p.previewVersion } });
  assert.equal(saved.success, true);
  assert.equal((await status()).taskId, saved.task._id);
  assert.equal((await status()).state, 'cancelled');
  const before = structuredClone(s.app.tables.order_import_logs);
  const replay = await send({ order });
  assert.equal(replay.data.duplicated, true);
  assert.equal(replay.data.cancellationState, 'cancelled');
  assert.equal(replay.data.orderId, orderId);
  const fresh = await send({ order: { ...order, items: [{ ...item, sourceOrderItemNo: 'SKU2' }] } });
  assert.equal(fresh.success, false);
  assert.deepEqual(s.app.tables.order_import_logs, before);
  assert.equal(Object.keys(s.app.tables.orders).length, 2);
  const tracking = await send({ action: 'getTracking', sourceOrderNo: 'EXT2' });
  assert.equal(tracking.data.found, false);
  s.app.tables.orders.another = { ...s.app.tables.orders[orderId], _id: 'another' };
  assert.deepEqual(await status(), { state: 'ambiguous' });
});

test('人人租撤销入口校验原始明细平台、订单编号及唯一归属', async () => {
  const { app } = setup();
  const assist = endpoint('importOrderFromAssist', app);
  async function lookup(source = 'rrzu') {
    const result = await assist({ apiToken: 'test-token', action: 'getImportStatus', source, sourceOrderNo: '1001' });
    return JSON.parse(result.body).data;
  }
  assert.deepEqual(await lookup(), { source: 'rrzu', sourceOrderNo: '1001', state: 'notImported' });
  const order = app.tables.orders.source;
  Object.assign(order, { onlineOrderNumber: '1001', importSource: 'hc-order-assist', sourceOrderItemNo: 'rrzu:1001#1',
    products: [{ sourceOrderItemNo: 'rrzu:1001#1' }], cancellationState: 'cancelled' });
  assert.equal((await lookup()).state, 'cancelled');
  assert.equal((await lookup('zanchenzu')).state, 'ambiguous');
  for (const itemKey of ['1001#2', 'rrzu:1002#1', '', 'rrzu:1001#after-sale#1']) {
    order.products.push({ sourceOrderItemNo: itemKey });
    const result = await lookup();
    assert.equal(result.state, 'ambiguous');
    assert.equal(result.orderId, undefined);
    order.products.pop();
  }
  app.tables.orders.duplicate = { ...order, _id: 'duplicate' };
  assert.equal((await lookup()).state, 'ambiguous');
});

test('已撤销订单不能新申请顺丰，运单表和承运商保持零调用', async () => {
  const r = require('./sf-local/runtime.cjs').createRuntime();
  const id = 'demo-order-1';
  const order = (await r.db.collection('orders').doc(id).get()).data;
  r.put('orders', { ...order, cancellationState: 'cancelled' });
  const result = await r.invoke('applySfExpress', { sourceOrderId: id });
  assert.equal(result.success, false);
  assert.equal((await r.db.collection('sf_express_orders').get()).data.length, 0);
  assert.equal(r.calls.length, 0);
});

test('按渠道和网店单号登记收款与整单撤销互斥', async () => {
  const s = setup();
  Object.assign(s.order, { orderType: 'newBusiness', salesChannel: 'yuntu', onlineOrderNumber: 'FIN123' });
  const p = (await s.preview()).preview;
  const financial = { orderType: 'postRentalPayment', salesChannel: 'yuntu', onlineOrderNumber: 'FIN123', paymentAccount: 'XX微信' };
  const [receipt, cancelled] = await Promise.all([
    endpoint('saveOrders', s.app)({ data: { orders: [financial] } }),
    s.cancel(p.previewVersion),
  ]);
  assert.equal(Number(receipt.savedCount) + Number(cancelled.success), 1);
  if (receipt.savedCount) {
    const latest = (await s.preview()).preview;
    assert.equal(latest.allowed, false);
    assert.ok(latest.orderIds.includes(receipt.savedIds[0]));
  } else assert.equal(s.app.tables.orders.source.cancellationState, 'cancelled');
});

test('赞晨重新选货建新单，保留撤销历史，并发和过期提交不重复建单', async () => {
  const s = setup();
  const assist = endpoint('importOrderFromAssist', s.app);
  const send = async payload => JSON.parse((await assist({
    httpMethod: 'POST', headers: { authorization: 'Bearer test-token' }, body: JSON.stringify(payload),
  })).body);
  const lookup = () => send({ action: 'getImportStatus', source: 'zanchenzu', sourceOrderNo: 'ME123' });
  const order = { sourceOrderNo: 'ME123', sourceStatusCode: 'PENDING_SHIPMENT', recipient: '客户', recipientPhone: '13800000000',
    recipientAddress: '地址', salesChannel: 'yuntu', responsiblePerson: 'XX', items: [
      { sourceOrderItemNo: 'ME123#1', brand: 'A', productName: '旧型号', specification: '128G', quantity: 1 },
    ] };
  const original = (await send({ order, source: 'zanchenzu' })).data.orderId;
  const revoke = async orderId => {
    const invoke = endpoint('manageOrderCancellation', s.app);
    const { preview } = await invoke({ data: { action: 'previewOrderCancellation', orderId } });
    assert.equal(preview.allowed, true, JSON.stringify(preview.reasons));
    const result = await invoke({ data: { action: 'cancelOrder', orderId, reason: '测试撤销', requestId: 'req-' + orderId, previewVersion: preview.previewVersion } });
    assert.equal(result.success, true);
    return result.task;
  };
  const input = { action: 'reimportCancelledOrder', source: 'zanchenzu', previousOrderId: original,
    autoOutbound: { enabled: true, shippingMethod: 'cod' }, order: { ...order, items: [{ ...order.items[0], productName: '新型号', quantity: 5 }] } };
  assert.equal((await send(input)).success, false);
  const oldTask = await revoke(original);
  const oldLogs = structuredClone(s.app.tables.order_import_logs);
  for (const invalid of [{ source: 'rrzu' }, { previousOrderId: 'source' }, { order: { ...order, sourceStatusCode: 'SHIPPED' } },
    { order: { ...order, items: [{ ...order.items[0], sourceOrderItemNo: 'rrzu:ME123#1' }] } }]) {
    assert.equal((await send({ ...input, ...invalid })).success, false);
  }
  const [a, b] = await Promise.all([send(input), send(input)]);
  assert.ok(a.success && b.success, JSON.stringify([a,b]));
  const newId = a.data.orderId;
  assert.notEqual(original, newId);
  assert.equal(b.data.orderId, newId);
  assert.equal([a,b].filter(x => x.code === 'CREATED').length, 1);
  assert.equal((await send({ ...input, order })).success, false);
  assert.equal(s.app.tables.orders[original].products[0].productName, '旧型号');
  assert.equal(s.app.tables.orders[original].cancellationState, 'cancelled');
  assert.deepEqual(s.app.tables.order_cancellation_tasks[oldTask._id], oldTask);
  for (const [id,log] of Object.entries(oldLogs)) assert.deepEqual(s.app.tables.order_import_logs[id], log);
  const current = s.app.tables.orders[newId];
  assert.notEqual(current.serialNumber, s.app.tables.orders[original].serialNumber);
  assert.equal(current.products[0].quantity, 5);
  assert.equal(current.products[0].productName, '新型号');
  assert.equal(Object.keys(s.app.tables.outbound_records).length, 1);
  assert.deepEqual(s.app.tables.outbound_records[current.outboundRecordId].orderIds, [newId]);
  const status = (await lookup()).data;
  assert.equal(status.orderId, newId);
  assert.equal(status.previousOrder.taskId, oldTask._id);
  const newTask = await revoke(newId);
  assert.equal((await send(input)).success, false);
  const second = await send({ ...input, previousOrderId: newId });
  assert.ok(second.success);
  assert.equal((await lookup()).data.previousOrder.taskId, newTask._id);
  const receipt = await endpoint('saveOrders', s.app)({ data: { orders: [{ orderType: 'postRentalPayment', salesChannel: 'yuntu',
    onlineOrderNumber: 'ME123', paymentAccount: 'XX微信' }] } });
  assert.equal(receipt.savedCount, 1);
});
