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
module.exports = { hasFinancialEvidence, claimFinancialSources };
