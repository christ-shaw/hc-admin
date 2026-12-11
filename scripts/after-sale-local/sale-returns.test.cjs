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

test('换机补发支持先补发再收旧机、更换型号、校验原单数量上限并回传进度', async () => {
  const { app, call } = setup();
  const main = endpoint('manageAfterSaleOrders', app);
  const createReship = (overrides = {}) => main({
    data: {
      action: 'create',
      sourceOrderId: 'source',
      requestId: 'reship-1',
      products: [{ brand: '华为', productName: 'Mate 60', specification: '512G', quantity: 5 }],
      needsOutbound: true,
      consignee: '张三',
      consigneePhone: '13800138000',
      consigneeAddress: '上海市浦东新区1号',
      shippingFee: 'prepaid',
      customerRemark: '客户急用先补发',
      ...overrides,
    },
  });

  const first = await createReship();
  assert.equal(first.success, true, JSON.stringify(first));
  assert.equal(first.duplicated, false);
  assert.equal(first.order.orderType, 'postRentalShip');
  assert.equal(first.order.products[0].unitPrice, 0);
  assert.equal(first.order.products[0].amount, 0);
  assert.equal(first.order.afterSaleSourceOrderId, 'source');
  assert.equal(first.order.afterSaleReturnId, '');
  assert.deepEqual(app.tables.orders.source.afterSaleReshipOrderIds, [first.orderId]);

  // 相同 requestId 重试幂等，不同 afterSaleReturnId 冲突
  assert.equal((await createReship()).duplicated, true);
  assert.equal((await createReship({ afterSaleReturnId: 'other-return' })).success, false);

  // 原单共 12 台，已补 5 台，再补 8 台超额拒绝，补 7 台成功
  const over = await createReship({ requestId: 'reship-over', products: [{ brand: 'Apple', productName: 'iPhone', specification: '256G', quantity: 8 }] });
  assert.equal(over.success, false);
  assert.match(over.errMsg, /超出原订单剩余可补发数量/);

  const second = await createReship({ requestId: 'reship-2', products: [{ brand: 'Apple', productName: 'iPhone', specification: '256G', quantity: 7 }] });
  assert.equal(second.success, true);

  // 模拟第一单已完成出库发货
  app.tables.outbound_records = {
    out1: { _id: 'out1', outboundStatus: 'completed', trackingNumber: 'SF1001' },
  };
  app.tables.orders[first.orderId].outboundRecordId = 'out1';
  app.tables.orders[first.orderId].status = 'shipped';

  const view = await call('getReturns');
  assert.equal(view.reshipments.length, 2);
  assert.equal(view.reshipSummary.canReship, true);
  assert.equal(view.reshipSummary.sourceTotalQuantity, 12);
  assert.equal(view.reshipSummary.activeQuantity, 12);
  assert.equal(view.reshipSummary.shippedQuantity, 5);
  assert.equal(view.reshipSummary.availableQuantity, 0);
  const enrichedFirst = view.reshipments.find(item => item._id === first.orderId);
  assert.equal(enrichedFirst.outboundStatus, 'completed');
  assert.equal(enrichedFirst.outboundTrackingNumber, 'SF1001');
});

test('关联退货登记补发校验本次应退上限，保护原单与退货取消，撤销补发后恢复额度', async () => {
  const { app, call, register } = setup();
  app.tables.roles.role.pagePermissions = ['/orders'];
  await register([{ key: 'apple/iphone/128g', quantity: 3 }]);
  const main = endpoint('manageAfterSaleOrders', app);
  const cancelApi = endpoint('manageOrderCancellation', app);
  const updateOrderApi = endpoint('updateOrder', app);

  const createLinked = (requestId, quantity, model = { brand: 'Apple', productName: 'iPhone', specification: '256G' }) => main({
    data: {
      action: 'create',
      sourceOrderId: 'source',
      afterSaleReturnId: 'first',
      requestId,
      products: [{ ...model, quantity }],
      needsOutbound: true,
      consignee: '张三',
      consigneePhone: '13800138000',
      consigneeAddress: '上海市1号',
      shippingFee: 'prepaid',
      customerRemark: '',
    },
  });

  const r1 = await createLinked('linked-1', 2);
  assert.equal(r1.success, true, JSON.stringify(r1));
  // 同一退货登记剩余仅 1 台，再申请 2 台被拒绝
  const tooMany = await createLinked('linked-over', 2);
  assert.equal(tooMany.success, false);
  assert.match(tooMany.errMsg, /超出该退货登记剩余可补发数量/);

  const r2 = await createLinked('linked-2', 1);
  assert.equal(r2.success, true);

  // 编辑补发单加数量超限被拦截
  const editReshipOver = await updateOrderApi({
    data: {
      _id: r2.orderId,
      updateData: { products: [{ brand: 'Apple', productName: 'iPhone', specification: '256G', quantity: 2, unitPrice: 0, amount: 0 }] },
    },
  });
  assert.equal(editReshipOver.success, false);
  assert.match(editReshipOver.errMsg, /超出关联退货登记可补发数量/);

  // 退货登记已关联有效补发单，不能直接取消退货登记
  const blockedCancelReturn = await call('cancelReturn', { returnId: 'first' });
  assert.equal(blockedCancelReturn.success, false);
  assert.match(blockedCancelReturn.errMsg, /已关联有效补发订单/);

  // 同一原单下有多笔未发货补发单时，可逐笔独立撤销并释放额度
  for (const orderId of [r1.orderId, r2.orderId]) {
    const preview = await cancelApi({ data: { action: 'previewOrderCancellation', orderId } });
    assert.equal(preview.success, true, JSON.stringify(preview));
    assert.equal(preview.preview.allowed, true, JSON.stringify(preview.preview.reasons));
    const cancelled = await cancelApi({
      data: {
        action: 'cancelOrder',
        orderId,
        requestId: 'cancel-' + orderId,
        reason: '客户取消换机',
        previewVersion: preview.preview.previewVersion,
      },
    });
    assert.equal(cancelled.success, true, JSON.stringify(cancelled));
  }

  const afterCancel = await call('getReturns');
  assert.equal(afterCancel.reshipSummary.activeQuantity, 0);
  assert.equal(afterCancel.reshipSummary.availableQuantity, 12);

  // 两笔关联补发均已撤销且实收为 0，此时可以取消退货登记
  const cancelledReturn = await call('cancelReturn', { returnId: 'first' });
  assert.equal(cancelledReturn.success, true);
  assert.equal(cancelledReturn.records[0].status, '已取消');
});

test('未发货原单、纯虚拟货品原单及并发超额补发均受保护', async () => {
  const { app, call } = setup();
  const main = endpoint('manageAfterSaleOrders', app);
  const submit = (requestId, quantity) => main({
    data: {
      action: 'create',
      sourceOrderId: 'source',
      requestId,
      products: [{ brand: 'Apple', productName: 'iPhone', specification: '128G', quantity }],
      needsOutbound: false,
      consignee: '',
      consigneePhone: '',
      consigneeAddress: '',
      shippingFee: '',
      customerRemark: '',
    },
  });

  // 未发货原单不可补发
  app.tables.orders.source.status = 'unshipped';
  assert.equal((await call('getReturns')).reshipSummary.canReship, false);
  assert.equal((await submit('unshipped-attempt', 1)).success, false);
  app.tables.orders.source.status = 'shipped';

  // 并发提交两笔各 8 台（总计 16 > 12），只能成功一笔
  const results = await Promise.all([submit('race-a', 8), submit('race-b', 8)]);
  assert.equal(results.filter(r => r.success).length, 1);
  assert.equal((await call('getReturns')).reshipSummary.activeQuantity, 8);

  // 已有补发记录的原单不可篡改货品数量
  const updateOrderApi = endpoint('updateOrder', app);
  const editSource = await updateOrderApi({
    data: {
      _id: 'source',
      updateData: { products: [{ brand: 'Apple', productName: 'iPhone', specification: '128G', quantity: 1 }] },
    },
  });
  assert.equal(editSource.success, false);
  assert.match(editSource.errMsg, /退货登记或换机补发/);

  // 纯虚拟货品原单不可补发
  app.tables.orders.virtual = {
    ...app.tables.orders.source,
    _id: 'virtual',
    afterSaleReshipOrderIds: [],
    products: [{ brand: '虚拟产品', productName: '全部转租赁2', specification: '默认', quantity: 1 }],
  };
  const virtualAttempt = await main({
    data: {
      action: 'create',
      sourceOrderId: 'virtual',
      requestId: 'virtual-reship',
      products: [{ brand: 'Apple', productName: 'iPhone', specification: '128G', quantity: 1 }],
      needsOutbound: false,
      consignee: '',
      consigneePhone: '',
      consigneeAddress: '',
      shippingFee: '',
      customerRemark: '',
    },
  });
  assert.equal(virtualAttempt.success, false);
  assert.match(virtualAttempt.errMsg, /无可补发的实体货品/);
});

test('历史补发单反查保护原单与列表徽标；租赁2补发单不写旧归还状态且拒绝关联缺失时调增', async () => {
  const { app } = setup();
  const updateOrderApi = endpoint('updateOrder', app);
  const afterSaleApi = endpoint('manageAfterSaleOrders', app);

  // 1) 历史数据：仅子单指向原单，原单无 afterSaleReshipOrderIds
  app.tables.orders.legacy_reship = {
    _id: 'legacy_reship',
    serialNumber: 20,
    orderAttribute: 'rental2',
    orderType: 'postRentalShip',
    importSource: 'manual-after-sale',
    afterSaleSourceOrderId: 'source',
    status: 'shipped',
    returnStatus: 'notReturned',
    products: [{ brand: 'Apple', productName: 'iPhone', specification: '128G', quantity: 3, unitPrice: 0, amount: 0 }],
  };
  const editLegacySource = await updateOrderApi({
    data: {
      _id: 'source',
      updateData: { products: [{ brand: 'Apple', productName: 'iPhone', specification: '128G', quantity: 1 }] },
    },
  });
  assert.equal(editLegacySource.success, false);
  assert.match(editLegacySource.errMsg, /退货登记或换机补发/);

  // 1b) queryOrders 查询列表时也能反查历史补发单补齐原单的 afterSaleReshipOrderIds，且未退回筛选排除手工补发单
  const queryOrdersApi = endpoint('queryOrders', app);
  const listRes = await queryOrdersApi({ data: { limit: 20 } });
  assert.equal(listRes.success, true, JSON.stringify(listRes));
  const listedSource = listRes.data.find(item => item._id === 'source');
  assert.ok(listedSource.afterSaleReshipOrderIds.includes('legacy_reship'));
  const unreturnedRes = await queryOrdersApi({ data: { abnormalStatus: 'unreturned', limit: 20 } });
  assert.equal(unreturnedRes.success, true, JSON.stringify(unreturnedRes));
  assert.equal(unreturnedRes.data.some(item => item._id === 'legacy_reship'), false);

  // 2) 新建补发单默认 returnStatus 为空，且禁止通过 updateOrder 改写旧归还状态
  const created = await afterSaleApi({
    data: {
      action: 'create',
      sourceOrderId: 'source',
      requestId: 'new-reship-return-status',
      products: [{ brand: 'Apple', productName: 'iPhone', specification: '128G', quantity: 1 }],
      needsOutbound: false,
      consignee: '',
      consigneePhone: '',
      consigneeAddress: '',
      shippingFee: '',
      customerRemark: '',
    },
  });
  assert.equal(created.success, true, JSON.stringify(created));
  assert.equal(created.order.returnStatus, '');

  const tryOldInboundConfirm = await updateOrderApi({
    data: {
      _id: created.orderId,
      updateData: { returnStatus: 'returned', returnTrackingNumbers: 'SF999', customerRemark: 'SF999' },
    },
  });
  assert.equal(tryOldInboundConfirm.success, false);
  assert.match(tryOldInboundConfirm.errMsg, /原订单「退货 \/ 换机」/);

  // 3) 关联退货登记缺失或原单缺失时，补发单调增数量一律拒绝（Fail-Closed）
  app.tables.orders[created.orderId].afterSaleReturnId = 'missing-return-id';
  const missingReturnIncrease = await updateOrderApi({
    data: {
      _id: created.orderId,
      updateData: { products: [{ brand: 'Apple', productName: 'iPhone', specification: '128G', quantity: 2, unitPrice: 0, amount: 0 }] },
    },
  });
  assert.equal(missingReturnIncrease.success, false);
  assert.match(missingReturnIncrease.errMsg, /关联的退货登记不存在/);

  app.tables.orders[created.orderId].afterSaleReturnId = '';
  app.tables.orders[created.orderId].afterSaleSourceOrderId = 'deleted-source';
  const missingSourceIncrease = await updateOrderApi({
    data: {
      _id: created.orderId,
      updateData: { products: [{ brand: 'Apple', productName: 'iPhone', specification: '128G', quantity: 2, unitPrice: 0, amount: 0 }] },
    },
  });
  assert.equal(missingSourceIncrease.success, false);
  assert.match(missingSourceIncrease.errMsg, /原订单不存在或已删除/);
});
