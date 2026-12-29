function hasPayment(row) {
  if (row.paymentAccount && row.paymentAccount !== '未收款') return true;
  let splits = row.paymentSplits;
  if (typeof splits === 'string' && splits.trim()) {
    try { splits = JSON.parse(splits); } catch { return true; }
  }
  return Boolean(splits && (!Array.isArray(splits) || splits.some(s => !s || s.account !== '未收款')));
}

function hasFinancialEvidence(order) {
  return hasPayment(order) || (order.products || []).some(hasPayment) || Number(order.paidRent || 0) !== 0 || Number(order.paidPeriod || 0) !== 0 ||
    ['deposit', 'postRentalPayment', '押金', '租后款项'].includes(order.orderType);
}

// Follow only reciprocal import-batch links. A cancelled order without a current successor still blocks financial entries.
async function hasCurrentSuccessor(tx, source, order) {
  const seen = new Set();
  while (source?.cancellationState === 'cancelled' && !seen.has(source._id)) {
    seen.add(source._id);
    if (order.importBatchPreviousId === source._id && (!source.importBatchNextId || source.importBatchNextId === order._id)) return true;
    if (!source.importBatchNextId) return false;
    const next = (await tx.collection('orders').doc(source.importBatchNextId).get()).data;
    if (!next || next.importBatchPreviousId !== source._id || next.importSource !== 'hc-order-assist' ||
        next.onlineOrderNumber !== order.onlineOrderNumber) return false;
    source = next;
  }
  return source?.salesChannel === order.salesChannel && (!source.cancellationState || source.cancellationState === 'active');
}

// Historical financial entries can refer to the fulfillment order by shop and platform
// number alone. Claim that order in the same transaction that introduces the entry.
async function claimFinancialSources(db, tx, order) {
  if (!order.onlineOrderNumber || !order.salesChannel) return;
  if (!hasFinancialEvidence(order)) return;
  const scope = { onlineOrderNumber: order.onlineOrderNumber, salesChannel: order.salesChannel };
  const rows = (await db.collection('orders').where(scope).limit(100).get()).data;
  if (rows.length === 100) throw new Error('相同网店单号关联过多，请核实财务归属');
  for (const row of rows) {
    if (row._id === order._id || !['newBusiness', '新增业务'].includes(row.orderType)) continue;
    const source = (await tx.collection('orders').doc(row._id).get()).data;
    if (!source || source.onlineOrderNumber !== scope.onlineOrderNumber || source.salesChannel !== scope.salesChannel) throw new Error('财务来源订单已变化，请重试');
    if (source.cancellationState === 'cancelled' && source.importSource === 'hc-order-assist' && await hasCurrentSuccessor(tx, source, order)) continue;
    if (source.cancellationState && source.cancellationState !== 'active') throw new Error('财务来源订单正在撤销或已撤销');
    await tx.collection('orders').doc(source._id).update({ data: { updateTime: db.serverDate() } });
  }
}
// 只有带优惠的订单使用新校验，避免改变历史订单和导入数据的收款规则。
function validateOrderDiscounts(order, previous) {
  const hadDiscount = previous?.discounts?.length > 0;
  if (order.discounts == null && !hadDiscount) return;
  if (!Array.isArray(order.discounts)) throw new Error('订单优惠格式无效');
  if (!order.discounts.length && !hadDiscount) return;
  const noPayment = order.orderSource === 'service' && ['postRentalShip', 'postRentalReturn', 'repair'].includes(order.orderType);
  if (noPayment || !['rental2', '租赁2'].includes(order.orderAttribute)) {
    if (order.discounts.length) throw new Error('仅租赁2收款订单支持优惠');
    return;
  }
  const cents = value => {
    const n = Number(value) * 100;
    if (!Number.isSafeInteger(Math.round(n)) || n < 0 || Math.abs(n - Math.round(n)) > 0.00001) throw new Error('金额无效或超过两位小数');
    return Math.round(n);
  };
  const discount = order.discounts.reduce((sum, row) => {
    if (typeof row?.amount !== 'number' || row.amount <= 0) throw new Error('请填写大于 0 的优惠金额');
    if (row.remark != null && typeof row.remark !== 'string') throw new Error('优惠备注格式无效');
    const amount = cents(row.amount);
    if (!amount) throw new Error('优惠金额至少为一分');
    return sum + amount;
  }, 0);
  const gross = (order.products || []).reduce((sum, p) => sum + cents(p.amount), 0);
  if (discount >= gross) throw new Error('优惠合计须小于货品合计');
  const splits = order.paymentSplits;
  if (!Array.isArray(splits) || splits.some(s => !s?.account || cents(s.amount) <= 0)
    || splits.reduce((sum, s) => sum + cents(s.amount), 0) !== gross - discount) {
    throw new Error('收款合计须等于优惠后的应收金额');
  }
}
module.exports = { hasFinancialEvidence, claimFinancialSources, validateOrderDiscounts };
