'use strict';

const { createHash } = require('node:crypto');
const names = { full: '全部转租赁2', partial: '部分转租赁2' };
class BuyoutError extends Error {}
function check(condition, message) {
  if (!condition) throw new BuyoutError(message);
}
function buyoutId(requestId) {
  check(typeof requestId === 'string' && /^[\w-]{8,100}$/.test(requestId), '买断请求标识无效');
  return 'buyout_' + createHash('sha256').update(requestId).digest('hex').slice(0, 24);
}

function validateBuyoutScope(order, channels) {
  check(typeof order.sourceOrderNo === 'string' && /^[a-z0-9-]{1,200}$/i.test(order.sourceOrderNo)
    && channels.has(order.salesChannel), '请核对网店订单号和销售渠道');
  check(['待归还', '已逾期'].includes(order.sourceStatus), '只有待归还或已逾期订单才能申请买断');
  check(Number.isSafeInteger(order.goodsQuantity) && order.goodsQuantity > 0, '请核对赞晨原始数量');
}

function getBuyoutContext(rows, order, channels) {
  validateBuyoutScope(order, channels);
  check(rows.length < 100, '同一网店订单号关联过多，请到 HC 核对');
  const sources = [];
  let converted = 0;
  for (const row of rows) {
    if (row.cancellationState === 'cancelled') continue;
    if (row.sourcePlatform && row.sourcePlatform !== 'zanchenzu') continue;
    if (String(row.sourceOrderItemNo || row.products?.[0]?.sourceOrderItemNo || '').startsWith('rrzu:')) continue;
    check(!row.cancellationState || row.cancellationState === 'active', '关联订单正在撤销，请稍后重试');
    if (!['newBusiness', '新增业务'].includes(row.orderType)) continue;
    const products = row.products?.length ? row.products : [row];
    if (['rental2', '租赁2'].includes(row.orderAttribute)) {
      for (const item of products) {
        if (item.brand !== '虚拟产品') continue;
        check(item.productName !== names.full, '该订单已全部转租赁2，请在 HC 核对');
        if (item.productName === names.partial) {
          const qty = Number(item.quantity);
          check(Number.isSafeInteger(qty) && qty > 0, '历史部分买断数量异常，请在 HC 核对');
          converted += qty;
        }
      }
      continue;
    }
    if (!['rental1', '租赁1'].includes(row.orderAttribute) || row.afterSaleSourceOrderId
      || row.rental2TransferSourceOrderId || row.importSource === 'manual-after-sale') continue;
    const phones = products.filter(p => p.brand && p.brand !== '虚拟产品')
      .map(p => ({ brand: p.brand, productName: p.productName || '', specification: p.specification || '默认' }));
    if (phones.length) sources.push({ id: row._id, serialNumber: row.serialNumber || 0,
      customerName: row.customerName || '', salesperson: row.salesperson || '', phones });
  }
  const remaining = order.goodsQuantity - converted;
  check(remaining > 0, '该订单已无可买断数量，请在 HC 核对');
  return { sources, remaining, converted };
}

function cents(value, allowZero = false) {
  check(typeof value === 'number' && Number.isSafeInteger(Math.round(value * 100))
    && Math.round(value * 100) / 100 === value && (allowZero ? value >= 0 : value > 0),
  '单价须大于零，已付租金不得为负，金额最多两位小数');
  return Math.round(value * 100);
}

function buildBuyoutOrder(order, context, catalog, serialNumber, now, date) {
  const source = context.sources.find(s => s.id === order.sourceId);
  check(source || (!context.sources.length && !order.sourceId), '请重新核对 HC 原订单');
  const customerName = String(order.customerName || '').trim();
  check(customerName && (!source?.customerName || source.customerName.trim() === customerName), '请核对客户名称和来源订单');
  const { salesChannel, responsiblePerson, paymentAccount, mode, quantity, unitPrice } = order;
  check(catalog.people.some(p => p.value === responsiblePerson) && catalog.accounts.some(a => a.value === paymentAccount),
    '请重新选择有效的负责人和收款账户');
  check(mode === 'full' || mode === 'partial', '请选择全部或部分转租赁2');
  check(order.remaining === context.remaining, '可买断数量已变化，请重新打开买断弹窗');
  check(Number.isSafeInteger(quantity) && quantity > 0 &&
    (mode === 'full' ? quantity === context.remaining : quantity < context.remaining),
  '全部买断须等于剩余数量，部分买断须小于剩余数量');
  const total = cents(unitPrice) * quantity;
  check(Number.isSafeInteger(total), '买断金额过大');
  const amount = total / 100;
  check(Array.isArray(order.phones) && order.phones.length && order.phones.length <= quantity, '请核对手机型号组数和买断数量');
  const items = order.phones.map(phone => {
    const { brand, productName, specification, paidPeriod, paidRent } = phone || {};
    check(brand && brand !== '虚拟产品' && productName && specification && catalog.brands.some(b =>
      b.brand === brand && b.products.some(p => p.name === productName && p.specs.some(s => s.name === specification))),
    '请选择有效的实体品牌、手机型号和规格');
    check(Number.isSafeInteger(paidPeriod) && paidPeriod >= 0, '已交租期须为非负整数');
    cents(paidRent, true);
    return { brand, productName, specification, paidPeriod, paidRent };
  });
  const first = items[0];
  return {
    _id: buyoutId(order.buyoutRequestId), importSource: 'hc-order-assist-buyout', sourcePlatform: 'zanchenzu',
    buyoutRequestId: order.buyoutRequestId, serialNumber, date, createTime: now,
    orderSource: 'new', orderType: 'newBusiness', orderAttribute: 'rental2',
    salesChannel, channelCategory: 'platform', salesperson: responsiblePerson,
    onlineOrderNumber: order.sourceOrderNo, customerName, customerRemark: String(order.remark || '').trim(),
    rental2TransferMode: mode,
    ...(source ? { rental2TransferSourceOrderId: source.id, rental2TransferSourceSerialNumber: source.serialNumber } : {}),
    products: [{ brand: '虚拟产品', productName: names[mode], specification: '默认', quantity, unitPrice, amount }],
    paymentAccount, paymentSplits: [{ account: paymentAccount, amount }], discounts: [],
    transferBrand: first.brand, transferProductName: first.productName, transferSpecification: first.specification,
    paidPeriod: first.paidPeriod, paidRent: first.paidRent, transferItems: JSON.stringify(items),
    status: 'noShip', needsOutbound: false, outboundRecordId: '', trackingNumber: '', shippingFee: '',
    consignee: '', consigneePhone: '', consigneeAddress: '', returnStatus: '', returnTrackingNumbers: '', attachments: [],
  };
}
module.exports = { buyoutId, BuyoutError, validateBuyoutScope, getBuyoutContext, buildBuyoutOrder };
