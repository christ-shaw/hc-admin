const test = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('./runtime.cjs');

const ok = result => { assert.equal(result.success, true, JSON.stringify(result)); return result; };
const get = async (r, collection, id) => (await r.db.collection(collection).doc(id).get()).data;
async function merge(r, ids = ['demo-order-2', 'demo-order-1']) {
  const primary = await get(r, 'orders', ids[0]);
  const recipientChoice = Object.fromEntries(['consignee', 'consigneePhone', 'consigneeAddress', 'shippingFee'].map(key => [key, primary[key]]));
  return r.invoke('applySfExpress', { sourceOrderId: ids[0], mergeOrderIds: ids, recipientChoice });
}
async function outbound(r, orderId) {
  const order = await get(r, 'orders', orderId);
  const id = `out-${orderId}`;
  r.put('orders', { ...order, outboundRecordId: id });
  r.put('outbound_records', { _id: id, outboundStatus: 'pending', orderIds: [orderId], trackingNumber: '' });
}
async function printed(r) {
  const result = ok(await r.invoke('applySfExpress', { sourceOrderId: 'demo-order-1' }));
  const record = await get(r, 'sf_express_orders', result.sfExpressOrderId);
  r.put('sf_express_orders', { ...record, printCount: 1, lastPrintTime: new Date().toISOString() });
  return { action: 'appendOrders', sfExpressOrderId: record._id, shipmentVersion: record.shipmentVersion,
    sourceOrderIds: ['demo-order-2'], requestId: 'append-test', confirmShipmentRecipient: true };
}

test('已回库的独占补发件：已交接禁止撤面单，已封箱未交接可取得顺丰取消回执', async () => {
  const r = createRuntime();
  const id = 'demo-order-1';
  await outbound(r, id);
  const result = ok(await r.invoke('applySfExpress', { sourceOrderId: id }));
  const record = await get(r, 'sf_express_orders', result.sfExpressOrderId);
  const order = await get(r, 'orders', id);
  const out = await get(r, 'outbound_records', order.outboundRecordId);
  r.put('outbound_records', { ...out, outboundStatus: 'completed' });
  r.put('orders', { ...order, status: 'shipped', orderType: 'postRentalShip', returnStatus: 'returned' });
  const sealed = { ...record, shipmentStatus: 'sealed', shipmentHistory: [{ action: 'all_outbounds_completed', outboundRecordId: out._id }] };
  r.put('sf_express_orders', { ...sealed, handedOverAt: 'earlier' });
  const cancel = () => r.invoke('cancelSfExpress', { sfExpressOrderId: record._id });
  assert.equal((await cancel()).success, false);
  r.put('sf_express_orders', sealed);
  ok(await cancel());
  assert.ok((await get(r, 'sf_express_orders', record._id)).cancelTime);
  assert.equal((await get(r, 'orders', id)).returnStatus, 'returned');
});

test('不同收件信息合并仅创建一单，按选择确定收件信息并同步全部订单和出库单', async () => {
  const r = createRuntime();
  await outbound(r, 'demo-order-1'); await outbound(r, 'demo-order-2');
  const original = await get(r, 'orders', 'demo-order-1');
  const result = ok(await merge(r));
  assert.equal(r.calls.filter(call => call.service === 'EXP_RECE_CREATE_ORDER').length, 1);
  const record = await get(r, 'sf_express_orders', result.sfExpressOrderId);
  assert.equal(record.sourceOrderId, 'demo-order-2');
  assert.equal(record.orderSnapshot.consignee, '测试收件人 2');
  const request = JSON.parse(record.requestSummary);
  assert.equal(request.contactInfoList.find(contact => contact.contactType === 2).contact, '测试收件人 2');
  assert.equal(request.cargoDetails[0].count, 2);
  assert.equal(record.shipmentRemarkEntries.length, 2);
  for (const id of record.linkedOrderIds) {
    const order = await get(r, 'orders', id);
    assert.equal(order.trackingNumber, result.waybillNo);
    assert.equal(order.sfExpressOrderRecordId, record._id);
    assert.equal(order.sharedWaybill, true);
    assert.equal((await get(r, 'outbound_records', order.outboundRecordId)).trackingNumber, result.waybillNo);
  }
  assert.equal((await get(r, 'orders', original._id)).consignee, original.consignee);
});

test('按完整运单号跨日期查找主单和合寄单，沿用筛选和分页', async () => {
  const r = createRuntime();
  const shipment = ok(await merge(r));
  const query = (extra = {}) => r.invoke('querySfExpressOrders', {
    date: '2001-01-01', waybillNo: ' ' + shipment.waybillNo.toLowerCase() + ' ', ...extra,
  });
  const member = await get(r, 'orders', 'demo-order-1');
  r.put('orders', { ...member, trackingNumber: '' });
  const first = ok(await query({ limit: 1 }));
  assert.equal(first.data[0].order._id, 'demo-order-2');
  const second = ok(await query({ limit: 1, cursor: first.cursor }));
  assert.equal(second.data[0].order._id, member._id);
  assert.equal(second.hasMore, false);
  assert.equal(ok(await query({ waybillNo: shipment.waybillNo.slice(0, -1) })).data.length, 0);
  assert.equal(ok(await query({ serialNumber: '3' })).data.length, 0);
  const legacy = await get(r, 'orders', 'demo-order-3');
  r.put('orders', { ...legacy, expressProvider: 'sf', trackingNumber: 'SF5163582088964' });
  assert.equal(ok(await query({ waybillNo: 'SF5163582088964' })).data[0].order._id, legacy._id);
  r.put('orders', { ...member, cancellationState: 'cancelled' });
  assert.equal(ok(await query()).data.length, 1);
});

test('合并申请超时后查询能恢复所有成员，避免子订单漏回填', async () => {
  const r = createRuntime(); r.state.timeoutNextCreate = true;
  const failed = await merge(r); assert.equal(failed.success, false);
  const recovered = ok(await r.invoke('querySfOrderResult', { sfExpressOrderId: failed.sfExpressOrderId }));
  for (const id of ['demo-order-1', 'demo-order-2']) assert.equal((await get(r, 'orders', id)).trackingNumber, recovered.waybillNo);
});

test('合并申请失败后从主订单重试保留全部成员', async () => {
  const r = createRuntime(); r.state.timeoutNextCreate = true;
  assert.equal((await merge(r)).success, false);
  const result = ok(await r.invoke('applySfExpress', { sourceOrderId: 'demo-order-2' }));
  assert.equal((await get(r, 'orders', 'demo-order-1')).trackingNumber, result.waybillNo);
});

test('已出单、已打印、已取消及其他环境历史都不能加入新合并', async () => {
  for (const patch of [{ waybillNo: 'SF-OLD' }, { printCount: 1 }, { status: 'cancelled' }, { env: 'production', waybillNo: 'SF-PROD' }]) {
    const r = createRuntime();
    r.put('sf_express_orders', { _id: 'history', sourceOrderId: 'demo-order-1', env: 'sandbox', status: 'failed', ...patch });
    assert.equal((await merge(r)).success, false);
    assert.equal(r.calls.length, 0);
  }
});

test('确认的收件资料已修改时拒绝出单', async () => {
  const r = createRuntime();
  const result = await r.invoke('applySfExpress', { sourceOrderId: 'demo-order-1', mergeOrderIds: ['demo-order-1', 'demo-order-2'], recipientChoice: {} });
  assert.equal(result.success, false); assert.equal(r.calls.length, 0);
});

test('合并占用订单后其他单独出单请求被拒绝且不影响原合并', async () => {
  const r = createRuntime(); let competing;
  r.state.beforeCreate = async () => {
    r.state.beforeCreate = null;
    competing = await r.invoke('applySfExpress', { sourceOrderId: 'demo-order-1' });
  };
  const result = ok(await merge(r));
  assert.equal(competing.success, false);
  assert.equal((await get(r, 'orders', 'demo-order-1')).trackingNumber, result.waybillNo);
  assert.equal(r.calls.filter(call => call.service === 'EXP_RECE_CREATE_ORDER').length, 1);
});

test('已打印运单无需开放追加，可追加不同收件信息订单且不生成新单', async () => {
  const r = createRuntime(); const payload = await printed(r);
  const before = r.calls.length;
  const result = ok(await r.invoke('manageSfShipment', payload));
  assert.equal(r.calls.length, before);
  assert.equal((await get(r, 'orders', 'demo-order-2')).trackingNumber, result.waybillNo);
  const record = await get(r, 'sf_express_orders', payload.sfExpressOrderId);
  assert.equal(record.orderSnapshot.consignee, '测试收件人 1');
  assert.equal(record.shipmentRemarkEntries.length, 2);
  assert.equal(record.shipmentHistory.at(-1).recipientConfirmed, true);
  assert.equal(ok(await r.invoke('manageSfShipment', payload)).duplicated, true);
});

test('批量追加任一订单不合格时整个事务不写回', async () => {
  const r = createRuntime(); const payload = await printed(r);
  await outbound(r, 'demo-order-2');
  const order = await get(r, 'orders', 'demo-order-3'); r.put('orders', { ...order, trackingNumber: 'OTHER' });
  const before = await get(r, 'sf_express_orders', payload.sfExpressOrderId);
  const result = await r.invoke('manageSfShipment', { ...payload, sourceOrderIds: ['demo-order-2', 'demo-order-3'] });
  assert.equal(result.success, false);
  assert.deepEqual(await get(r, 'sf_express_orders', payload.sfExpressOrderId), before);
  assert.equal((await get(r, 'outbound_records', 'out-demo-order-2')).trackingNumber, '');
});

test('先出单再追加：只申请一次，首次打印包含两单备注', async () => {
  const r = createRuntime();
  for (const i of [1, 2]) {
    const order = await get(r, 'orders', 'demo-order-' + i);
    r.put('orders', { ...order, customerRemark: '备注' + i });
  }
  const { sfExpressOrderId, waybillNo } = ok(await r.invoke('applySfExpress', { sourceOrderId: 'demo-order-1' }));
  const record = await get(r, 'sf_express_orders', sfExpressOrderId);
  ok(await r.invoke('manageSfShipment', {
    action: 'appendOrders', sfExpressOrderId, shipmentVersion: record.shipmentVersion,
    sourceOrderIds: ['demo-order-2'], requestId: 'before-print', confirmShipmentRecipient: true,
  }));
  const updated = await get(r, 'sf_express_orders', sfExpressOrderId);
  assert.equal(updated.printCount, 0);
  assert.equal(updated.waybillNo, waybillNo);
  assert.equal(r.calls.filter(call => call.service === 'EXP_RECE_CREATE_ORDER').length, 1);
  const print = ok(await r.invoke('manageSfPluginPrint', { action: 'prepare', sfExpressOrderId, operation: 'print' }));
  assert.equal(print.documents.length, 1);
  assert.equal(print.documents[0].customData.hc_text, updated.shipmentPrintRemark);
  assert.match(updated.shipmentPrintRemark, /备注1.*\n.*备注2/);
});

test('追加需要未交接、正确版本及明确确认', async () => {
  for (const patch of [{ shipmentStatus: 'handed_over' }, { shipmentStatus: 'picked_up' }, { status: 'cancelled' }, { shipmentVersion: 9 }]) {
    const r = createRuntime(); const payload = await printed(r);
    r.put('sf_express_orders', { ...await get(r, 'sf_express_orders', payload.sfExpressOrderId), ...patch });
    assert.equal((await r.invoke('manageSfShipment', payload)).success, false);
  }
  const r = createRuntime(); const payload = await printed(r);
  assert.equal((await r.invoke('manageSfShipment', { ...payload, confirmShipmentRecipient: false })).success, false);
  r.state.role = 'viewer';
  assert.equal((await r.invoke('manageSfShipment', payload)).success, false);
});

test('已打印面单候选支持日期和精确订单号筛选，排除已有单号订单', async () => {
  const r = createRuntime(); const payload = await printed(r);
  const target = await get(r, 'orders', 'demo-order-2'); r.put('orders', { ...target, onlineOrderNumber: 'TARGET' });
  const result = ok(await r.invoke('manageSfShipment', { action: 'listAppendOrders', sfExpressOrderId: payload.sfExpressOrderId, date: target.date, onlineOrderNumber: 'TARGET' }));
  assert.deepEqual(Array.from(result.data, order => order._id), ['demo-order-2']);
});

test('无权限不能合并出单', async () => {
  const r = createRuntime(); r.state.role = 'viewer';
  assert.equal((await merge(r)).success, false);
  assert.equal(r.calls.length, 0);
});

test('合并后再生成出库单，回填包裹关联；缺少任一出库单不能确认交接', async () => {
  const r = createRuntime(); const result = ok(await merge(r));
  const generated = ok(await r.invoke('generateOutboundFromOrders', { orderIds: ['demo-order-1'], shippingMethod: 'cod' }));
  const record = await get(r, 'sf_express_orders', result.sfExpressOrderId);
  assert.ok(record.linkedOutboundIds.includes(generated.outboundId));
  const out = await get(r, 'outbound_records', generated.outboundId);
  assert.equal(out.sfExpressOrderRecordId, record._id);
  assert.equal(out.trackingNumber, record.waybillNo);
  r.put('outbound_records', { ...out, outboundStatus: 'completed' });
  const handover = await r.invoke('manageSfShipment', { action: 'confirmHandover', sfExpressOrderId: record._id });
  assert.equal(handover.success, false);
  assert.match(handover.errMsg, /全部关联订单/);
});

test('勾选与提交都识别已定向重置的作废面单，并保留原始出单次数', async () => {
  for (const patch of [{}, { printCount: 1 }, { lastPrintTime: '2026-11-23' }, { isCurrent: true },
    { env: 'production' }, { mergeAfterReset: false }, { linkedOrderIds: ['demo-order-2', 'demo-order-3'] }]) {
    const r = createRuntime();
    const primary = await get(r, 'orders', 'demo-order-2');
    const history = { _id: 'old', sourceOrderId: primary._id, linkedOrderIds: [primary._id],
      env: 'sandbox', status: 'cancelled', shipmentStatus: 'cancelled', cancelTime: primary.date,
      printCount: 0, waybillNo: 'SF-OLD', isCurrent: false, attemptNo: 1, mergeAfterReset: true, ...patch };
    r.put('sf_express_orders', history);
    const result = ok(await r.invoke('querySfExpressOrders', { date: primary.date }));
    const row = result.data.find(item => item.order._id === primary._id);
    const eligible = Object.keys(patch).length === 0;
    assert.equal(row.mergeEligible, eligible);
    assert.equal((await merge(r)).success, eligible);
    assert.deepEqual(await get(r, 'sf_express_orders', 'old'), history);
    if (eligible) {
      assert.equal(row.sfStatus, 'not_created');
      assert.equal(r.snapshot().records.find(record => record.isCurrent).attemptNo, 2);
    } else assert.equal(r.calls.length, 0);
  }
});
