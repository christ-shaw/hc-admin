const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const source = fs.readFileSync('src/pages/Orders.tsx', 'utf8');
const functions = [
  'calcChannelCategory', 'normalizeShippingFeeValue', 'hasCompleteOutboundDetails', 'getRecipientFieldsForSave',
  'canApplyDiscounts', 'shouldShowOrderPaymentSection', 'calculateProductAmount', 'getPaymentAccountValue', 'serializeOrderPayment',
  'parsePaymentSplits', 'normalizePaymentSplits', 'isOrderPaymentValid', 'syncOrderPaymentSplits',
  'shouldShowProductPaymentFields', 'getProductStepError', 'serializeProductForSave',
  'hasTransferInfo', 'serializeTransferProducts',
  'isVirtualProductOrder', 'buildEditFormFromRecord', 'buildCopyFormFromRecord',
].map(name => source.match(new RegExp(`function ${name}\\([^]*?\\n}`))[0]);
function load(name, resolve) {
  const code = ts.transpileModule(fs.readFileSync('src/utils/' + name + '.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const api = {};
  new Function('exports', 'require', code)(api, resolve);
  return api;
}
const products = load('orderProducts');
const context = { ...products };
vm.runInNewContext(ts.transpileModule(source.match(/const PLATFORM_CHANNELS = [^\n]+/)[0] + '\nconst CONSIGNEE_PHONE_PATTERN = /^\\d{6,20}$/;\n' + functions.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, context);
test('复制导入订单仅保留货品业务字段，编辑原单仍保留各行导入键', () => {
  const order = {
    onlineOrderNumber: '123', needsOutbound: true,
    products: [1, 2].map(i => ({ brand: '手机', productName: '测试机', quantity: i, sourceOrderItemNo: 'rrzu:123#' + i })),
  };
  const copied = context.buildCopyFormFromRecord(order);
  assert.equal(copied.onlineOrderNumber, '');
  assert.ok(copied.products.every(p => !Object.hasOwn(p, 'sourceOrderItemNo')));
  assert.deepEqual(copied.products.map(p => p.quantity), [1, 2]);
  const edited = context.buildEditFormFromRecord(order);
  assert.deepEqual(edited.products.map(p => p.sourceOrderItemNo), ['rrzu:123#1', 'rrzu:123#2']);
});

test('R企业租按平台处理，支持字典编码与显示名称', () => {
  assert.equal(context.calcChannelCategory('R企业租'), 'platform');
  assert.equal(context.calcChannelCategory('custom-r', { 'custom-r': 'R企业租' }), 'platform');
  assert.equal(context.calcChannelCategory('aRrz'), 'platform');
  assert.equal(context.calcChannelCategory('线下'), 'offline');
});
test('自提空收件资料可继续；寄送仍要求有效姓名电话和地址', () => {
  const empty = { consignee: '', consigneePhone: '', consigneeAddress: '' };
  assert.equal(context.hasCompleteOutboundDetails({ ...empty, shippingFee: 'pickup' }), true);
  assert.equal(context.hasCompleteOutboundDetails({ ...empty, shippingFee: '自提' }), true);
  assert.equal(context.hasCompleteOutboundDetails({ ...empty, shippingFee: 'prepaid' }), false);
  assert.equal(context.hasCompleteOutboundDetails({ consignee: '客户', consigneePhone: '13800138000', consigneeAddress: '地址', shippingFee: 'prepaid' }), true);
});
test('保存自提订单时清空历史收件资料，寄送订单保留并去除首尾空格', () => {
  const fields = {
    needsOutbound: true,
    consignee: ' 客户 ',
    consigneePhone: ' 13800138000 ',
    consigneeAddress: ' 地址 ',
    recipientProfileId: 'recipient-1',
  };
  assert.equal(
    JSON.stringify(context.getRecipientFieldsForSave({ ...fields, shippingFee: 'pickup' })),
    JSON.stringify({ consignee: '', consigneePhone: '', consigneeAddress: '', recipientProfileId: '' }),
  );
  assert.equal(
    JSON.stringify(context.getRecipientFieldsForSave({ ...fields, shippingFee: 'prepaid' })),
    JSON.stringify({ consignee: '客户', consigneePhone: '13800138000', consigneeAddress: '地址', recipientProfileId: 'recipient-1' }),
  );
});

test('订单总额不抵扣已付款，历史拆分、真实零元与缺失金额在界面和导出中可区分', () => {
  const XLSX = require('xlsx');
  let output;
  const excel = load('orderExcel', id => {
    if (id === 'xlsx') return { ...XLSX, writeFile: book => { output = book; } };
    if (id === './orderProducts') return products;
    if (id === '../data/dict') return { getProductLabel: s => s, getBrandLabel: s => s };
    throw Error(id);
  });
  const records = [
    { amount: 1000, paymentAccount: '未收款' },
    { amount: 1000, paymentSplits: [{ account: '现金', amount: 800 }] },
    { products: [{ amount: 800, paymentSplits: '[{"account":"现金","amount":800}]' }, { amount: 200, paymentAccount: '未收款' }] },
    { amount: 0 }, { productName: '缺失金额' }, { products: [{ amount: 0 }, {}] },
  ];
  assert.deepEqual(records.map(products.displayOrderAmount), ['¥1,000.00','¥1,000.00','¥1,000.00','¥0.00','—','—']);
  const discounted = { products: [{ amount: 2000 }, { amount: 2500.09 }], discounts: [{ amount: 0.09, remark: '抹零' }] };
  assert.equal(products.displayOrderAmount(discounted), '¥4,500.00');
  excel.exportOrderExcel([...records, discounted]);
  const [header, ...rows] = XLSX.utils.sheet_to_json(output.Sheets['订单明细'], { header: 1, defval: '' });
  assert.deepEqual(rows.map(row => row[header.indexOf('金额')]), [1000, 1000, 800, 200, 0, '', 0, '', 2000, 2500.09]);
  assert.equal(rows.at(-2)[header.indexOf('订单应收金额')], 4500);
  assert.equal(rows.at(-2)[header.indexOf('订单优惠明细')], '¥0.09 抹零');
  assert.equal(rows.at(-1)[header.indexOf('订单优惠合计')], '');
});

test('租赁2保留货品原金额，订单优惠按分扣减，单笔收款同步、多笔保留原值', () => {
  const product = {
    brand: '虚拟产品', productName: '全部转租赁2', specification: '默认',
    quantity: 21, unitPrice: 214.29, amount: context.calculateProductAmount(21, 214.29),
  };
  const form = {
    orderAttribute: 'rental2', orderSource: 'new', orderType: 'newBusiness', products: [product],
    discounts: [], paymentSplits: [{ account: '微信', amount: 2000 }, { account: '支付宝', amount: 2500 }],
  };
  assert.equal(product.amount, 4500.09);
  assert.equal(context.calculateProductAmount(1, 1.005), 1.01);
  assert.equal(context.getOrderPricing(form).dueCents - context.sumCents(form.paymentSplits), 9);
  assert.match(context.getProductStepError(form), /收款/);
  form.discounts = [{ amount: 0.05, remark: ' 抹零 ' }, { amount: 0.04, remark: '' }];
  assert.equal(context.getProductStepError(form), '');
  assert.equal(context.getOrderTotalAmount(form), 4500);
  assert.equal(context.serializeOrderPayment(form).discounts[0].remark, '抹零');
  assert.deepEqual(context.syncOrderPaymentSplits(form).map(item => item.amount), [2000, 2500]);
  assert.equal(context.serializeProductForSave(product).amount, 4500.09);
  form.paymentSplits = [{ account: '微信', amount: 4500.09 }];
  assert.equal(context.syncOrderPaymentSplits(form)[0].amount, 4500);
  form.paymentSplits[0].amount = 4499.99;
  assert.equal(context.isOrderPaymentValid(form), false);
  for (const amount of [-1, 0, 4500.09, 4501]) {
    form.discounts = [{ amount, remark: '' }];
    assert.match(context.getProductStepError(form), /优惠/);
  }
  assert.equal(context.canApplyDiscounts({ ...form, orderAttribute: '租赁2' }), true);
  assert.equal(context.canApplyDiscounts({ ...form, orderAttribute: 'rental1' }), false);
  assert.equal(context.canApplyDiscounts({ ...form, orderSource: 'service', orderType: 'repair' }), false);
});

test('带优惠的订单新增、修改与删除优惠按实收校验，原金额保持不变', async () => {
  const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');
  const app = fixture();
  app.db.serverDate = () => new Date().toISOString();
  const save = endpoint('saveOrders', app);
  const update = endpoint('updateOrder', app);
  const order = {
    orderAttribute: 'rental2', orderSource: 'new', orderType: 'newBusiness',
    products: [{ brand: '虚拟产品', productName: '全部转租赁2', quantity: 21, unitPrice: 214.29, amount: 4500.09 }],
    discounts: [{ amount: 0.09, remark: '抹零' }],
    paymentSplits: [{ account: '微信', amount: 2000 }, { account: '支付宝', amount: 2500 }],
  };
  const saved = await save({ data: { orders: [order] } });
  assert.equal(saved.success, true, JSON.stringify(saved));
  const _id = saved.savedIds[0];
  const patch = updateData => update({ data: { _id, updateData } });
  assert.equal(app.tables.orders[_id].discounts[0].remark, '抹零');
  assert.equal((await patch({ discounts: [{ amount: -1 }] })).success, false);
  assert.equal((await patch({ discounts: [{ amount: 0.1 }] })).success, false);
  assert.equal((await patch({ discounts: [{ amount: 0.1 }], paymentSplits: [{ account: '微信', amount: 4499.99 }] })).success, true);
  assert.equal((await patch({ discounts: [] })).success, false);
  assert.equal((await patch({ discounts: [], paymentSplits: [{ account: '微信', amount: 4500.09 }] })).success, true);
  assert.equal(app.tables.orders[_id].discounts.length, 0);
  assert.equal(app.tables.orders[_id].products[0].amount, 4500.09);
});

test('部分和全部转租赁2可留空或只填部分信息，空行不写入明细和旧兼容字段', () => {
  const empty = { brand: '', productName: '', specification: '', paidPeriod: 0, paidRent: 0 };
  const partial = { ...empty, brand: '苹果' };
  for (const productName of ['部分转租赁2', '全部转租赁2']) {
    const form = {
      orderAttribute: 'rental2', orderSource: 'new', orderType: 'newBusiness',
      products: [{ brand: '虚拟产品', productName, specification: '默认', quantity: 1, unitPrice: 100, amount: 100 }],
      discounts: [], paymentSplits: [{ account: '微信', amount: 100 }], transferProducts: [empty],
    };
    assert.equal(context.getProductStepError(form), '');
    assert.equal(context.serializeTransferProducts(form.transferProducts).transferItems, '');
    form.transferProducts.push(partial);
    assert.equal(context.getProductStepError(form), '');
    const saved = context.serializeTransferProducts(form.transferProducts);
    assert.equal(saved.transferBrand, '苹果');
    assert.deepEqual(JSON.parse(saved.transferItems), [partial]);
    form.products[0].brand = '';
    assert.match(context.getProductStepError(form), /货品品牌/);
  }
});

test('手工草稿重试只落一单，内容改变必须核对，独立新草稿不受影响', async () => {
  const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');
  const app = fixture(), save = endpoint('saveOrders',app);
  const order = { serialNumber:12, customerName:'本地测试', orderType:'newBusiness', orderAttribute:'rental1' };
  const draftId = 'dec10000-abcd-4123-8000-890000000000';
  const submit = (input = order, id = draftId) => save({data:{orders:[input],draftId:id}});
  const first = await submit();
  assert.equal(first.success,true,JSON.stringify(first));
  const retry = await submit(Object.fromEntries(Object.entries(order).reverse()));
  assert.ok(retry.success && retry.replayed);
  assert.equal(first.savedIds[0],retry.savedIds[0]);
  const conflict = await submit({...order,customerName:'修改后的客户'});
  assert.equal(conflict.success,false);
  assert.match(conflict.errors[0].error,/已保存/);
  assert.equal(Object.keys(app.tables.orders).length,2);
  const another = await submit(order,draftId.slice(0,-1)+'1');
  assert.ok(another.success && another.savedIds[0]!==first.savedIds[0]);
  assert.equal((await save({data:{orders:[order,order],draftId}})).success,false);
});

test('同一草稿并发提交最多创建一条订单', async () => {
  const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');
  const app = fixture(), save = endpoint('saveOrders',app);
  const data = { draftId:'dec10000-abcd-4123-8000-890000000002',orders:[{serialNumber:23,customerName:'并发测试'}] };
  const results = await Promise.all([save({data}),save({data})]);
  assert.ok(results.some(result=>result.success));
  assert.equal(Object.values(app.tables.orders).filter(r=>r.serialNumber===23).length,1);
  assert.equal((await save({data})).replayed,true);
});

test('订单编辑遇到新物流关联或寄送信息变化时拒绝覆盖，历史单号受保护', async () => {
  const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');
  const app = fixture(), update = endpoint('updateOrder',app);
  const submit = (expectedShipment,updateData) => update({data:{_id:'source',expectedShipment,updateData}});
  const original = {...app.tables.orders.source};
  Object.assign(app.tables.orders.source, { trackingNumber:'OLD',outboundRecordId:'linked',consignee:'甲' });
  assert.equal((await submit(original,{consignee:'乙'})).success,false);
  const current = {...app.tables.orders.source};
  assert.equal((await submit(current,{needsOutbound:false,trackingNumber:''})).success,false);
  assert.equal(app.tables.orders.source.trackingNumber,'OLD');
  assert.equal((await submit(current,{consignee:'乙'})).success,true);
  assert.equal((await submit(current,{consignee:'丙'})).success,false);
  assert.equal(app.tables.orders.source.consignee,'乙');
});

test('订单异常筛选与首页使用同一未退回口径，兼容空值并排除旧售后和撤销单',async()=>{
  const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');
  const app=fixture(), query=endpoint('queryOrders',app);
  const base={orderType:'postRentalShip',date:'2026-12-01'};
  for (const [key,fields] of Object.entries({
    absent:{},blank:{returnStatus:''},waiting:{returnStatus:'notReturned'},returning:{orderType:'postRentalReturn',returnStatus:'inTransit'},
    done:{returnStatus:'returned'},manual:{importSource:'manual-after-sale'},cancelled:{cancellationState:'cancelled'},
  })) app.tables.orders[key]={...base,...fields,_id:key};
  const page=await query({data:{abnormalStatus:'unreturned'}});
  assert.equal(page.success,true,JSON.stringify(page));
  assert.deepEqual(Array.from(page.data,r=>r._id).sort(),['absent','blank','returning','waiting']);
  const home=await query({data:{action:'dynamicMessages'}});
  assert.equal(home.data.unreturned.total,page.total);
});

test('公司名称中的括号和点按字面检索',async()=>{
  const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');
  const app=fixture(), query=endpoint('queryCompanies',app);
  app.tables.companies={a:{_id:'a',companyName:'A.B(总公司)'},b:{_id:'b',companyName:'ACB分公司'}};
  const page=await query({data:{companyName:'a.b('}});
  assert.equal(page.success,true);
  assert.deepEqual(Array.from(page.data,row=>row._id),['a']);
});
