const { createHash } = require('node:crypto');
const { hasFinancialEvidence } = require('./orderFinance');
const TASKS = 'order_cancellation_tasks';
const unique = values => [...new Set(values.filter(Boolean))].sort();
function hash(value) {
  const canonical = JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
  return createHash('sha256').update(canonical).digest('hex');
}
function fail(code, message) { throw Object.assign(new Error(message), { code }); }

async function get(store, collection, id) {
  try { return (await store.collection(collection).doc(id).get()).data || null; }
  catch (error) {
    const message = String(error.message || '');
    if (!/collection.*(?:not exist|not found)/i.test(message) &&
        /document(?: with _id [^ ]+)? (?:does not exist|not exists?|not found)|DOCUMENT_NOT_(?:FOUND|EXIST)/i.test(message)) return null;
    throw error;
  }
}

// CloudBase transactions read documents by ID. Discover reverse links with indexed
// queries, then reread the order and affected documents under the transaction.
// Writers creating a new relationship must also claim its order before committing.
async function related(db, collection, selectors) {
  if (!selectors.length) return [];
  const condition = selectors.length === 1 ? selectors[0] : db.command.or(selectors);
  const rows = (await db.collection(collection).where(condition).limit(100).get()).data;
  if (rows.length >= 100) fail('REVIEW_REQUIRED', '关联记录过多，请人工核实');
  return rows.sort((a, b) => a._id.localeCompare(b._id));
}

function owners(outbound) {
  return unique([...(outbound.orderIds || []), outbound.linkedOrderId, outbound.orderId,
    ...(outbound.orderLines || []).map(line => line.orderId)]);
}

function checkReshipmentCarrier(record, orderId, outboundIds) {
  if (record.sourceOrderId !== orderId || (record.linkedOrderIds || []).some(id => id !== orderId) ||
      (record.linkedOutboundIds || []).some(id => !outboundIds.includes(id))) return '补发包裹涉及其他单据，请先核实包裹归属';
  if (record.handedOverAt || record.pickedUpAt || ['handed_over', 'picked_up'].includes(record.shipmentStatus) ||
      record.shipmentHistory?.some(e => e.action === 'confirm_handover')) return '补发包裹已有交接或揽收记录';
  if (record.status === 'cancelled' && record.cancelTime) return '';
  if (record.status === 'applied') return '顺丰面单仍有效，请先在「顺丰快递」取消该面单，再重新预检';
  // 失败也可能是超时或重复下单。只采信可核实的承运商字段校验拒单回执。
  if (record.status === 'failed' && !record.waybillNo && !record.waybillNoInfoList?.length &&
      !record.applyTime && !record.printCount && !record.lastPrintTime) {
    try {
      const raw = JSON.parse(record.responseSummary || '{}');
      const result = typeof raw.apiResultData === 'string' ? JSON.parse(raw.apiResultData) : raw.apiResultData;
      if (raw.apiResultCode === 'A1000' && record.errorCode && String(result?.errorCode) === String(record.errorCode) &&
          /为空|不能为空|格式不正确/.test(result?.errorMsg || '') && [false, 'false'].includes(result?.success)) return '';
    } catch { /* 没有可核实的拒单回执，保留物流拦截。 */ }
  }
  return '顺丰申请结果或交寄状态待核实，请先核实物流';
}

function checkCancelledCarrier(record, orderId, outboundIds) {
  const label = record.waybillNo ? `顺丰运单 ${record.waybillNo}` : '顺丰申请（未生成运单号）';
  if (record.sourceOrderId !== orderId || (record.linkedOrderIds || []).some(id => id !== orderId) ||
      (record.linkedOutboundIds || []).some(id => !outboundIds.includes(id))) return `${label} 涉及其他单据，请先核实包裹归属`;
  if (record.handedOverAt || record.pickedUpAt || ['handed_over', 'picked_up'].includes(record.shipmentStatus) ||
      record.shipmentHistory?.some(e => e.action === 'confirm_handover')) return `${label} 已有交接或揽收记录，请先核实物流`;
  if (record.status === 'cancelled' && record.cancelTime) return '';
  if (record.status === 'applied') return `${label} 仍有效，请先在「顺丰快递」取消该面单，再重新打开撤销窗口`;
  return `${label} 尚无确认取消记录，请先核实物流`;
}

// 旧版复制订单保留了货品行的导入键。只有服务端记录了人工创建，且每个键
// 都能追溯到同一张其他订单时，才将其视为副本。原单的日志不进入撤销任务。
async function verifiedManualCopy(db, store, order, lines, logs) {
  if (logs.length || order.importSource || order.sourceOrderItemNo || order.importBatchState ||
      order.importBatchPreviousId || order.importBatchNextId || order.importBatchFingerprint ||
      order.customerIngestVersion !== 1 || typeof order.customerIngestActor !== 'string' ||
      !order.customerIngestActor.trim() || order.customerIngestActor.startsWith('service:') ||
      !order.onlineOrderNumber || !order.salesChannel || order.orderSource !== 'new' || order.orderType !== 'newBusiness') return false;
  const keys = lines.map(line => line.sourceOrderItemNo).filter(Boolean);
  if (!keys.length || new Set(keys).size !== keys.length) return false;
  const number = order.onlineOrderNumber;
  const matches = await related(db, 'order_import_logs', [{ sourceOrderNo: number }]);
  let ownerId;
  for (const key of keys) {
    const rows = matches.filter(row => row.sourceOrderItemNo === key);
    if (rows.length !== 1) return false;
    const log = await get(store, 'order_import_logs', rows[0]._id);
    if (!log || log.sourceOrderNo !== number || log.sourceOrderItemNo !== key || log.status !== 'success' ||
        log.cancellationTaskId || !log.createdOrderId || log.createdOrderId === order._id ||
        (ownerId && ownerId !== log.createdOrderId)) return false;
    ownerId = log.createdOrderId;
  }
  const owner = await get(store, 'orders', ownerId);
  return owner?.importSource === 'hc-order-assist' && owner.importBatchState === 'single' &&
    (!owner.cancellationState || owner.cancellationState === 'active') &&
    owner.onlineOrderNumber === number && owner.salesChannel === order.salesChannel &&
    keys.every(key => owner.products?.some(line => line.sourceOrderItemNo === key));
}

async function inspect(db, store, order) {
  const id = order._id;
  const reasons = [];
  const forward = unique([order.outboundRecordId, order.linkedOutboundId]);
  const lines = order.products?.length ? order.products : [order];
  const state = order.cancellationState || 'active';
  const afterSaleOrder = ['postRentalShip', 'postRentalReturn', '租后发货', '售后发货', '租后退货'].includes(order.orderType);
  const reship = afterSaleOrder && ['returned', '产品已退回入库'].includes(order.returnStatus);
  const scope = reship ? 'reshipment' : 'order';
  if (order.afterSaleReshipCancellationTaskId) reasons.push('补发已取消');
  if (state !== 'active') reasons.push(state === 'cancelled' ? '订单已撤销' : '订单正在撤销或状态待核实');
  const markedShipped = ['shipped', '已发货'].includes(order.status);
  if (!(reship && markedShipped) && !['unshipped', '未发货', 'noShip', '不用发货'].includes(order.status)) reasons.push('已发货或履约状态未确认，请核实物流');
  if (!reship && (order.afterSaleReturns?.length || order.afterSaleCaseId || order.afterSaleHasCases || (!afterSaleOrder && order.afterSaleSourceOrderId))) {
    reasons.push('订单已关联退货登记或售后业务，请核实关联记录');
  }
  const awaitingReturn = afterSaleOrder && ['notReturned', '客户未退回'].includes(order.returnStatus);
  if (!reship && ((order.returnStatus && !awaitingReturn) || order.returnTrackingNumbers)) reasons.push('订单已有退回状态或归还物流单号，请核实回库记录');
  if (!reship && hasFinancialEvidence(order)) reasons.push('订单涉及收款，请先核实财务冲销');

  const outSelectors = [{ orderIds: id }, { orderId: id }, { linkedOrderId: id }, { 'orderLines.orderId': id }];
  if (order.linkedOutboundNumber) outSelectors.push({ outboundNumber: order.linkedOutboundNumber });
  const [reverse, cases, children, invoices, invoiceLink, logs, sameNumber] = await Promise.all([
    related(db, 'outbound_records', outSelectors),
    reship ? [] : related(db, 'after_sale_cases', [{ sourceOrderId: id }, { rootOrderId: id }, { replacementOrderId: id }]),
    reship ? [] : related(db, 'orders', [{ afterSaleSourceOrderId: id }, { renewalSourceOrderId: id }, { rental2TransferSourceOrderId: id }]),
    reship ? [] : related(db, 'invoices', [{ 'linkedOrders.orderId': id }]),
    reship ? null : get(store, 'invoiceOrderLinks', id),
    reship ? [] : related(db, 'order_import_logs', [{ createdOrderId: id }]),
    reship ? [] : related(db, 'orders', order.onlineOrderNumber ? [{ onlineOrderNumber: order.onlineOrderNumber,
      ...(order.salesChannel ? { salesChannel: order.salesChannel } : {}) }] : []),
  ]);
  if (!reship && (cases.length || children.length)) reasons.push('存在售后或衍生单据：' + [...cases, ...children].map(r => r._id).join('、'));
  if (!reship && (invoices.length || invoiceLink)) reasons.push('订单已关联发票：' + unique([invoiceLink?.invoiceId, ...invoices.map(r => r._id)]).join('、'));

  const outboundIds = unique([...forward, ...reverse.map(r => r._id)]);
  const orderIds = new Set([id, ...children.map(r => r._id)]);
  for (const other of reship ? [] : sameNumber) {
    if (other._id === id || other.cancellationState === 'cancelled') continue;
    if (afterSaleOrder && other._id === order.afterSaleSourceOrderId) continue;
    if (afterSaleOrder && order.importSource === 'manual-after-sale' && order.afterSaleSourceOrderId
      && other.importSource === 'manual-after-sale' && other.afterSaleSourceOrderId === order.afterSaleSourceOrderId
      && !hasFinancialEvidence(other) && !other.afterSaleCaseId && !other.afterSaleHasCases) continue;
    if (hasFinancialEvidence(other) || other.afterSaleCaseId || other.afterSaleHasCases ||
        (order.importSource && order.importSource === other.importSource)) {
      reasons.push('相同网店订单号存在财务、售后或导入归属待核实的订单：' + other._id);
      orderIds.add(other._id);
    }
  }
  const sfIds = [order.sfExpressOrderRecordId];
  if (order.sfOrderId || order.sfRequestId || order.expressApplyTime || order.expressApplyStatus ||
      order.sfCancelRequestId || Number(order.sfPrintCount) > 0 || order.sfWaybillNoInfoList?.length) reasons.push('存在旧版顺丰申请或回执，请核实承运商记录');
  const tracking = [order.trackingNumber, order.priorTrackingNumber, order.sfWaybillNo];
  const outbounds = [];
  if (outboundIds.length > 1) reasons.push('订单关联多张出库单，请核实');
  if (order.outboundSyncStatus === 'completed' || order.shippedAt || order.deliveredAt || order.pickedUpAt) reasons.push('订单已有履约记录，请先核实物流');
  if (!forward.length && (order.linkedOutboundNumber || (order.outboundSyncStatus && order.outboundSyncStatus !== 'none'))) reasons.push('订单缺少出库单关联 ID');
  for (const oid of outboundIds) {
    const out = await get(store, 'outbound_records', oid);
    if (!out) { reasons.push('出库单不存在：' + oid); continue; }
    outbounds.push(out);
    const backlinks = owners(out);
    const others = await related(db, 'orders', [{ outboundRecordId: oid }, { linkedOutboundId: oid },
      ...(out.outboundNumber ? [{ linkedOutboundNumber: out.outboundNumber }] : [])]);
    const memberIds = unique([...backlinks, ...others.map(r => r._id)]);
    memberIds.forEach(member => orderIds.add(member));
    if (!forward.includes(oid) || !backlinks.includes(id) ||
      (order.linkedOutboundNumber && order.linkedOutboundNumber !== out.outboundNumber)) reasons.push('出库单双向关联不一致：' + oid);
    if (memberIds.some(member => member !== id)) reasons.push('共享出库单 ' + oid + '，涉及订单 ' + memberIds.join('、'));
    if (!(reship && out.outboundStatus === 'completed') && (out.outboundStatus !== 'pending' || out.completedAt || out.completedDate)) reasons.push('出库单非待出库或已有发货记录：' + oid);
    if (!reship && (out.afterSaleCaseId || out.afterSaleLinked)) reasons.push('出库单已关联售后：' + oid);
    sfIds.push(out.sfExpressOrderRecordId);
    tracking.push(out.trackingNumber, out.priorTrackingNumber, out.sfWaybillNo);
  }

  const sf = await related(db, 'sf_express_orders', [{ sourceOrderId: id }, { linkedOrderIds: id },
    ...outboundIds.map(oid => ({ linkedOutboundIds: oid })), ...unique(sfIds).map(_id => ({ _id })),
    ...unique(tracking).map(waybillNo => ({ waybillNo }))]);
  const carrierRecords = [];
  for (const row of sf) {
    // Reread carrier evidence in the transaction before allowing cancellation.
    const record = await get(store, 'sf_express_orders', row._id);
    if (!record) fail('STALE_PREVIEW', '顺丰记录已变化，请重新预检');
    carrierRecords.push(record);
    sfIds.push(record._id);
    tracking.push(record.waybillNo);
    for (const member of [record.sourceOrderId, ...(record.linkedOrderIds || [])].filter(Boolean)) orderIds.add(member);
  }
  const waybills = unique(tracking);
  if (reship) {
    const completed = outbounds.filter(out => out.outboundStatus === 'completed');
    if ((markedShipped && !completed.length) || completed.some(out => !carrierRecords.some(r =>
      r._id === out.sfExpressOrderRecordId && r.waybillNo && r.waybillNo === out.trackingNumber &&
      ['applied', 'cancelled'].includes(r.status) && r.shipmentHistory?.some(e =>
        e.action === 'all_outbounds_completed' && e.outboundRecordId === out._id)))) {
      reasons.push('补发已标记发货，缺少可核对的独占顺丰封箱记录');
    }
    const cancelledNumbers = carrierRecords.filter(r => r.status === 'cancelled' && r.cancelTime).map(r => r.waybillNo);
    if (order.sharedWaybill || unique(sfIds).length !== carrierRecords.length ||
        (order.expressProvider === 'sf' && !carrierRecords.length) || waybills.some(n => !cancelledNumbers.includes(n) && !carrierRecords.some(r => r.waybillNo === n && r.status === 'applied'))) {
      reasons.push('补发运单归属或交寄状态待核实');
    }
    for (const record of carrierRecords) {
      const reason = checkReshipmentCarrier(record, id, outboundIds);
      if (reason) reasons.push(reason);
    }
  } else if (waybills.length || unique(sfIds).length || order.sharedWaybill || order.expressProvider === 'sf') {
    const cancelledNumbers = carrierRecords.filter(r => r.status === 'cancelled' && r.cancelTime).map(r => r.waybillNo);
    if (order.sharedWaybill || unique(sfIds).length !== carrierRecords.length ||
        (order.expressProvider === 'sf' && !carrierRecords.length) || waybills.some(n => !cancelledNumbers.includes(n))) {
      reasons.push('存在未核实取消的运单或顺丰关联，请先核实物流');
    }
    for (const record of carrierRecords) {
      const reason = checkCancelledCarrier(record, id, outboundIds);
      if (reason) reasons.push(reason);
    }
  }
  // 手工售后及插件的独立售后请求不使用普通订单的分批导入日志。
  const standaloneAfterSale = afterSaleOrder && order.afterSaleRequestId && (
    (order.importSource === 'manual-after-sale' && order.afterSaleSourceOrderId) ||
    order.importSource === 'hc-order-assist-after-sale'
  );
  const imported = logs.length || order.importBatchState ||
    (!standaloneAfterSale && (order.importSource || lines.some(line => line.sourceOrderItemNo)));
  if (!reship && imported && !(await verifiedManualCopy(db, store, order, lines, logs))) {
    // Each original per-item log contains the normalized *initial* batch; append logs do not.
    const matchesLines = rows => JSON.stringify((rows || []).map(l => [l.sourceOrderItemNo, Number(l.quantity)]).sort()) ===
      JSON.stringify(lines.map(l => [l.sourceOrderItemNo, Number(l.quantity)]).sort());
    const provenLegacyBatch = !order.importBatchState && logs.length > 0 &&
      logs.every(log => matchesLines(log.normalizedPayload?.products));
    const lineKeys = lines.map(line => line.sourceOrderItemNo);
    if (order.importSource !== 'hc-order-assist' || (order.importBatchState !== 'single' && !provenLegacyBatch) ||
        !logs.length || logs.some(log => log.status !== 'success' || log.sourceOrderNo !== order.onlineOrderNumber) || lineKeys.some(k => !k) ||
        lineKeys.length !== logs.length || JSON.stringify([...lineKeys].sort()) !== JSON.stringify(logs.map(l => l.sourceOrderItemNo).sort())) {
      reasons.push('导入订单已有追加或无法确认单一批次，请按批次人工核对');
    }
  }

  const snapshot = { orderId: id, status: order.status || '', lines: lines.map((line, i) => ({
    lineId: line.sourceOrderItemNo || line.id || String(i), quantity: Number(line.quantity) || 0,
  })), outbounds: outbounds.map(out => ({ id: out._id, status: out.outboundStatus || '', orderIds: owners(out) })),
    importLogIds: reship ? [] : logs.map(l => l._id) };
  const previewVersion = hash([scope, order, outbounds, snapshot, [...orderIds].sort(), carrierRecords, unique(sfIds), waybills, reasons]);
  return { scope, allowed: !reasons.length, reasons, orderIds: [...orderIds].sort(), outboundIds: unique([...outboundIds, ...sf.flatMap(record => record.linkedOutboundIds || [])]), sfIds: unique(sfIds),
    waybills, quantity: snapshot.lines.reduce((n, line) => n + line.quantity, 0), previewVersion, snapshot };
}

function accountName(account, userId) {
  return [account?.nickName, account?.username]
    .map(value => typeof value === 'string' ? value.trim() : '')
    .find(value => value && value !== userId && !/^(?:\d{16,}|[a-f\d]{24,}|[a-f\d-]{36})$/i.test(value)) || '';
}

async function taskForDisplay(db, task) {
  if (task.operatorName || !task.operatorId) return task;
  for (const collection of ['user_roles', 'permission_users']) {
    try {
      const { data } = await db.collection(collection).where({ userId: task.operatorId }).limit(1).get();
      const name = accountName(data[0], task.operatorId);
      if (name) return { ...task, operatorName: name };
    } catch (error) {
      console.warn('撤销记录无法读取经办人名称', collection, error.code || error.errCode);
    }
  }
  return task;
}

async function authorize(db, actor) {
  if (!actor?.id) fail('LOGIN_REQUIRED', '请先登录');
  const assignment = (await db.collection('user_roles').where({ userId: actor.id }).limit(1).get()).data[0];
  const role = assignment && await get(db, 'roles', assignment.roleId);
  const actions = role?.actionPermissions || [];
  // Orders currently have a global /orders page scope. Both grants are required.
  if (!role?.pagePermissions?.some(p => p === '/orders' || p === '*') ||
      !actions.some(p => p === 'orders:cancel' || p === '*')) fail('ACCESS_DENIED', '需要订单页面及订单撤销权限');
  return assignment;
}
async function execute(db, input, actor) {
  const assignment = await authorize(db, actor);
  if (input.action === 'getOrderCancellation') {
    if (typeof input.taskId !== 'string' || !input.taskId) fail('INVALID_INPUT', '缺少任务 ID');
    const task = await get(db, TASKS, input.taskId);
    if (!task) fail('NOT_FOUND', '撤销任务不存在');
    return { success: true, task: await taskForDisplay(db, task) };
  }
  const { action, orderId, previewVersion, requestId } = input;
  if (typeof orderId !== 'string' || !orderId) fail('INVALID_INPUT', '缺少订单 ID');
  if (action === 'previewOrderCancellation') {
    const order = await get(db, 'orders', orderId);
    if (!order) fail('NOT_FOUND', '订单不存在');
    const { snapshot, ...preview } = await inspect(db, db, order);
    return { success: true, preview };
  }
  if (!['cancelOrder', 'cancelReshipment'].includes(action)) fail('INVALID_INPUT', '未知的撤销操作');
  const reship = action === 'cancelReshipment';
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 500 || typeof requestId !== 'string' || !requestId.trim() || requestId.length > 100 ||
      typeof previewVersion !== 'string' || !previewVersion) fail('INVALID_INPUT', '请重新预览并填写 1 至 500 字撤销原因');
  for (let attempt = 0; ; attempt++) {
    const tx = await db.startTransaction();
    try {
      const order = await get(tx, 'orders', orderId);
      if (!order) fail('NOT_FOUND', '订单不存在');
      const previousTaskId = reship ? order.afterSaleReshipCancellationTaskId : order.cancellationTaskId;
      if (previousTaskId) {
        const task = await get(tx, TASKS, previousTaskId);
        if (!task || task.orderId !== orderId) fail('REVIEW_REQUIRED', '撤销任务关联异常');
        await tx.rollback();
        return { success: true, task: await taskForDisplay(db, task) };
      }
      const plan = await inspect(db, tx, order);
      if ((plan.scope === 'reshipment') !== reship) fail('STALE_PREVIEW', '操作范围已变化，请刷新页面后重新预检');
      if (plan.previewVersion !== previewVersion) fail('STALE_PREVIEW', '状态已变化，请重新预览');
      if (!plan.allowed) fail('REVIEW_REQUIRED', plan.reasons.join('；'));
      const taskId = hash([reship ? 'cancelReshipment' : 'cancel', orderId]).slice(0, 32);
      const now = new Date().toISOString();
      const task = { _id: taskId, orderId, requestId, reason, operatorId: actor.id, operatorName: accountName(assignment, actor.id), stage: 'completed',
        scope: plan.scope, createdAt: now, completedAt: now, previewVersion, snapshot: plan.snapshot, outboundIds: plan.outboundIds,
        sfIds: plan.sfIds, waybills: plan.waybills };
      await tx.collection(TASKS).add({ data: task });
      for (const id of plan.outboundIds) await tx.collection('outbound_records').doc(id).update({ data: {
        outboundStatus: 'cancelled', cancellationTaskId: taskId, cancelledAt: now, updateTime: db.serverDate(),
      } });
      for (const id of plan.snapshot.importLogIds) await tx.collection('order_import_logs').doc(id).update({ data: { cancellationTaskId: taskId } });
      if (reship) for (const sfId of plan.sfIds) await tx.collection('sf_express_orders').doc(sfId).update({ data: { isCurrent: false } });
      await tx.collection('orders').doc(orderId).update({ data: reship ? {
        afterSaleReshipCancellationTaskId: taskId, status: 'noShip', needsOutbound: false, updateTime: db.serverDate(),
        ...(order.trackingNumber ? { priorTrackingNumber: order.trackingNumber, trackingNumber: '' } : {}),
      } : {
        cancellationState: 'cancelled', cancellationTaskId: taskId, cancelledAt: now, updateTime: db.serverDate(),
      } });
      await tx.commit();
      return { success: true, task: await taskForDisplay(db, task) };
    } catch (error) {
      await tx.rollback().catch(() => {});
      if (attempt < 2 && /conflict|duplicate|transaction.*(?:abort|fail)|write conflict/i.test(error.message || '')) continue;
      throw error;
    }
  }
}
module.exports = { execute, owners };
