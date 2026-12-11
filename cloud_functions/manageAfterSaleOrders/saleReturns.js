const { createHash } = require('node:crypto');

const permissions = {
  getReturns: ['orders:read'],
  registerReturn: ['orders:read', 'orders:update'],
  cancelReturn: ['orders:read', 'orders:update'],
  appendReturnTracking: ['orders:read', 'orders:update'],
  reconcileReturns: ['orders:read', 'orders:update'],
  confirmReturnException: ['orders:read', 'orders:update'],
  acknowledgeShortage: ['orders:read', 'orders:update'],
};

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = value => typeof value === 'string' ? value.trim() : '';
const normalizeModel = value => text(value).normalize('NFKC').toLowerCase().replace(/\s*\/\s*/g, '/').replace(/\/默认$/, '').replace(/\s+/g, ' ');
const positive = value => Number.isSafeInteger(value) && value > 0;
const activeReturns = order => (order.afterSaleReturns || []).filter(r => r.status !== '已取消');

function products(order) {
  const rows = order.products?.length ? order.products : [order];
  const models = new Map();
  for (const p of rows) {
    if (!p.productName || p.brand === '虚拟产品' || !positive(Number(p.quantity))) continue;
    const parts = [p.brand, p.productName, p.specification === '默认' ? '' : p.specification].map(text);
    const model = parts.filter(Boolean).join(' / ');
    const key = normalizeModel(model);
    const aliases = [parts.filter(Boolean).join(' '), parts.slice(1).filter(Boolean).join(' / '), parts.slice(1).filter(Boolean).join(' ')]
      .map(normalizeModel);
    const current = models.get(key) || { key, model, aliases, quantity: 0, available: 0 };
    current.quantity += Number(p.quantity);
    current.available = current.quantity;
    models.set(key, current);
  }
  for (const record of activeReturns(order)) {
    for (const line of record.lines) {
      const p = models.get(line.key);
      if (p) p.available -= line.quantity;
    }
  }
  return [...models.values()];
}

async function readOrder(store, id) {
  if (!text(id)) throw new Error('缺少原订单');
  const order = (await store.collection('orders').doc(id).get()).data;
  if (!order || !['rental2', '租赁2'].includes(order.orderAttribute)
    || !['newBusiness', '新增业务', '新业务'].includes(order.orderType)
    || order.afterSaleSourceOrderId || order.afterSaleCaseId || order.renewalSourceOrderId
    || ['manual-after-sale', 'hc-order-assist-after-sale'].includes(order.importSource)) {
    throw new Error('请选择租赁2销售原订单');
  }
  if (order.cancellationState && order.cancellationState !== 'active') throw new Error('原订单已撤销或正在撤销');
  return order;
}

function view(order) {
  return { products: products(order), records: order.afterSaleReturns || [] };
}

function validatedNumbers(numbers) {
  if (!Array.isArray(numbers) || !numbers.length || numbers.some(n => !text(n) || /\s/.test(text(n)))) {
    throw new Error('请填写有效的退货快递单号');
  }
  return [...new Set(numbers.map(text))];
}

function cancelReturn(order, returnId, actor) {
  const record = order.afterSaleReturns?.find(r => r.id === returnId);
  if (!record) throw new Error('未找到这条退货登记');
  if (record.status === '已取消') return;
  if (record.lines.some(line => line.received !== 0)) throw new Error('这条退货登记已有实收，不能取消');
  Object.assign(record, { status: '已取消', cancelledAt: new Date().toISOString(), cancelledBy: actor });
}

function appendTracking(order, input) {
  const records = order.afterSaleReturns || [];
  const record = records.find(r => r.id === input.returnId);
  if (!record) throw new Error('未找到这条退货登记');
  if (record.status === '已取消') throw new Error('这条退货登记已取消');
  const additions = validatedNumbers(input.trackingNumbers).filter(n => !record.trackingNumbers.includes(n));
  if (!additions.length) return records;
  if (!record.lines.some(l => l.received < l.quantity)) throw new Error('这条退货登记已收齐');
  record.trackingNumbers.push(...additions);
  if (record.shortage?.confirmedAt) {
    record.pastShortages = [...(record.pastShortages || []), record.shortage];
  }
  delete record.shortage;
  return records;
}

function register(order, input, actor) {
  if (!text(input.requestId) || input.requestId.length > 100) throw new Error('登记请求无效');
  const trackingNumbers = validatedNumbers(input.trackingNumbers);
  if (!Array.isArray(input.lines) || !input.lines.length) throw new Error('请选择型号并填写退货数量');
  const entries = input.lines.map(l => ({ key: l.key, quantity: l.quantity }));
  const fingerprint = digest([entries, trackingNumbers]);
  const records = order.afterSaleReturns || [];
  const previous = records.find(r => r.id === input.requestId);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new Error('本次请求内容已变更，请刷新后核对');
    return records;
  }
  const available = products(order);
  const used = new Set();
  const lines = entries.map(({ key, quantity }) => {
    const p = available.find(item => item.key === key);
    if (!p || used.has(key) || !positive(quantity) || quantity > p.available) throw new Error('退货型号重复或数量超出原单可登记数量');
    used.add(key);
    // Historic inbound rows may omit the brand. Accept that spelling only when unambiguous on the original order.
    const aliases = [...new Set(p.aliases)].filter(alias =>
      available.every(item => item.key === key || (item.key !== alias && !item.aliases.includes(alias))));
    return { key, aliases, model: p.model, quantity, received: 0 };
  });
  return [...records, { id: input.requestId, fingerprint, lines, trackingNumbers, checks: [],
    status: '待核对', createdAt: new Date().toISOString(), createdBy: actor }];
}

// Proposal and transactional recheck use the same model, parcel and quantity rules.
function preview(record, inbound) {
  const remaining = new Map(record.lines.map(l => [l.key, l.quantity - l.received]));
  const prior = record.checks.find(c => c.inboundId === inbound._id);
  const items = (inbound.phoneModels || []).map((p, index) => {
    const label = normalizeModel(p.model);
    const matched = record.lines.find(l => l.key === label) || record.lines.find(l => l.aliases?.includes(label));
    const key = matched?.key || label;
    const allocated = inbound.afterSaleAllocated?.[index] || 0;
    const left = Number(p.quantity) - allocated;
    const known = remaining.has(key);
    const maximum = known && positive(left) ? Math.min(left, remaining.get(key)) : 0;
    if (known) remaining.set(key, remaining.get(key) - maximum);
    const confirmed = prior?.items[index]?.confirmed || 0;
    let issue = '';
    if (!positive(Number(p.quantity)) || !Number.isSafeInteger(left) || left < 0) issue = '入库数量待核实';
    else if (!known) issue = '型号或规格不符';
    else if (left > maximum) issue = '超出本次待收数量';
    else if (!maximum && !confirmed) issue = '已分配至其他记录';
    return { index, key, model: p.model, quantity: Number(p.quantity), maximum, confirmed, issue };
  });
  const token = digest([inbound._id, inbound.inboundDate, inbound.trackingNumber, items, record.lines]);
  return { inboundId: inbound._id, date: inbound.inboundDate || '', trackingNumber: inbound.trackingNumber,
    token, items };
}

async function collectEvidence(db, order) {
  const parcels = new Map();
  const records = activeReturns(order);
  const numbers = new Set(records.flatMap(r => r.trackingNumbers));
  for (const number of numbers) {
    let shared = records.filter(r => r.trackingNumbers.includes(number)).length > 1;
    for (let offset = 0; !shared; offset += 100) {
      const owners = await db.collection('orders').where({ 'afterSaleReturns.trackingNumbers': number })
        .orderBy('_id', 'asc').skip(offset).limit(100).get();
      shared = owners.data.some(o => o._id !== order._id && activeReturns(o).some(r => r.trackingNumbers.includes(number)));
      if (owners.data.length < 100) break;
    }
    const ids = [];
    for (let offset = 0; ; offset += 100) {
      const page = await db.collection('inbound_records').where({ trackingNumber: number })
        .orderBy('_id', 'asc').skip(offset).limit(100).get();
      ids.push(...page.data.map(r => r._id));
      if (page.data.length < 100) break;
    }
    parcels.set(number, { shared, ids });
  }
  return parcels;
}

async function applyCheck(tx, record, inbound, proposal, quantities, actor, reason) {
  if (!Array.isArray(quantities) || quantities.length !== proposal.items.length) throw new Error('请核对各型号本次计入数量');
  const allocated = { ...inbound.afterSaleAllocated };
  const items = proposal.items.map((item, index) => {
    const quantity = quantities[index];
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > item.maximum) throw new Error('数量超过可计入范围');
    if (quantity) {
      record.lines.find(l => l.key === item.key).received += quantity;
      allocated[index] = (allocated[index] || 0) + quantity;
    }
    return { model: item.model, quantity: item.quantity, confirmed: item.confirmed + quantity, issue: item.issue };
  });
  const check = { inboundId: inbound._id, trackingNumber: inbound.trackingNumber, date: proposal.date, items,
    method: actor ? 'user' : 'auto', reason, checkedBy: actor || '系统', checkedAt: new Date().toISOString(),
    fingerprint: digest([proposal.token, quantities]) };
  record.checks = [...record.checks.filter(c => c.inboundId !== inbound._id), check];
  if (quantities.some(n => n > 0)) {
    inbound.afterSaleAllocated = allocated;
    await tx.collection('inbound_records').doc(inbound._id).update({ data: { afterSaleAllocated: allocated, afterSaleLinked: true } });
  }
  record.status = record.lines.every(l => l.received === l.quantity) ? '已全部入库'
    : record.lines.some(l => l.received > 0) ? '部分入库' : '待核对';
}

async function reconcile(db, orderId, decision, actor) {
  const stored = await readOrder(db, orderId);
  if (decision && stored.afterSaleReturns?.some(r => r.id === decision.returnId && r.status === '已取消')) {
    throw new Error('这条退货登记已取消');
  }
  if (!stored.afterSaleReturns?.length) return view(stored);
  const parcels = await collectEvidence(db, stored);
  const tx = await db.startTransaction();
  try {
    const order = await readOrder(tx, orderId);
    const before = JSON.stringify(order.afterSaleReturns);
    if (before !== JSON.stringify(stored.afterSaleReturns)) throw new Error('退货进度已更新，请刷新后重试');
    const received = new Map();
    for (const { ids } of parcels.values()) {
      for (const id of ids) {
        if (!received.has(id)) received.set(id, (await tx.collection('inbound_records').doc(id).get()).data);
      }
    }
    let handled = !decision;
    for (const record of activeReturns(order)) {
      const candidates = [];
      const totals = new Map();
      const decidedHere = decision && record.id === decision.returnId;
      for (const number of record.trackingNumbers) {
        const { ids, shared } = parcels.get(number);
        for (const id of ids) {
          const inbound = received.get(id);
          if (!inbound || inbound.trackingNumber !== number) continue;
          const previous = record.checks.find(c => c.inboundId === id);
          if (previous && previous.date === (inbound.inboundDate || '') && previous.items.length === (inbound.phoneModels || []).length
            && previous.items.every((item, index) => item.model === inbound.phoneModels[index].model && item.quantity === Number(inbound.phoneModels[index].quantity))) {
            if (decidedHere && decision.action === 'confirmReturnException' && decision.inboundId === id && previous.fingerprint === digest([decision.token, decision.quantities])) handled = true;
            continue;
          }
          const proposal = preview(record, inbound);
          const reasons = new Set(proposal.items.map(i => i.issue).filter(Boolean));
          if (!proposal.items.length) reasons.add('入库记录缺少型号明细');
          if (shared) reasons.add('同一单号关联多笔退货，需确认归属');
          if (Object.values(inbound.afterSaleAllocated || {}).some(n => n > 0)) reasons.add('该入库已有数量被分配');
          candidates.push({ inbound, proposal, reasons });
          for (const item of proposal.items) {
            if (record.lines.some(l => l.key === item.key)) {
              const available = Math.max(0, item.quantity - (inbound.afterSaleAllocated?.[item.index] || 0));
              totals.set(item.key, (totals.get(item.key) || 0) + available);
            }
          }
        }
      }
      const excess = new Set(record.lines.filter(l => (totals.get(l.key) || 0) > l.quantity - l.received).map(l => l.key));
      for (const c of candidates) {
        if (c.proposal.items.some(i => excess.has(i.key))) c.reasons.add('到货总量超出该型号待收数量');
        if (!c.reasons.size) {
          await applyCheck(tx, record, c.inbound, c.proposal, c.proposal.items.map(i => i.maximum), null, '');
        }
      }
      const exceptions = [];
      const needsReview = candidates.filter(c => c.reasons.size);
      if (decidedHere) needsReview.sort((a, b) => Number(b.inbound._id === decision.inboundId) - Number(a.inbound._id === decision.inboundId));
      for (const c of needsReview) {
        const proposal = preview(record, c.inbound);
        const reason = [...c.reasons].join('；');
        proposal.token = digest([proposal.token, reason]);
        if (decidedHere && decision.action === 'confirmReturnException' && c.inbound._id === decision.inboundId) {
          if (proposal.token !== decision.token) throw new Error('异常或数量已变化，请刷新后核对');
          await applyCheck(tx, record, c.inbound, proposal, decision.quantities, actor, reason);
          handled = true;
        } else {
          exceptions.push({ ...proposal, reason });
        }
      }
      record.exceptions = exceptions;
      const outstanding = record.lines.filter(l => l.quantity > l.received);
      const allParcelsSeen = record.trackingNumbers.every(n => record.checks.some(c => c.trackingNumber === n));
      if (!exceptions.length && outstanding.length && allParcelsSeen) {
        const detail = outstanding.map(l => l.model + ' 少 ' + (l.quantity - l.received) + ' 台').join('；');
        const token = digest([detail, record.checks]);
        if (record.shortage?.token !== token) record.shortage = { detail, token };
        if (decidedHere && decision.action === 'acknowledgeShortage' && decision.token === token) {
          if (!record.shortage.confirmedAt) Object.assign(record.shortage, { confirmedBy: actor, confirmedAt: new Date().toISOString() });
          handled = true;
        }
      } else {
        delete record.shortage;
      }
    }
    if (!handled) throw new Error('该异常已更新，请重新查看退货登记');
    if (before !== JSON.stringify(order.afterSaleReturns)) {
      await tx.collection('orders').doc(orderId).update({ data: { afterSaleReturns: order.afterSaleReturns } });
    }
    await tx.commit();
    return view(order);
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  }
}

async function discoverReshipIds(db, orderId) {
  const ids = [];
  for (let offset = 0; offset < 10000; offset += 100) {
    const page = (await db.collection('orders').where({ afterSaleSourceOrderId: orderId }).skip(offset).limit(100).get()).data || [];
    ids.push(...page.map(item => item._id).filter(Boolean));
    if (page.length < 100) break;
  }
  return ids;
}

async function ensureNoActiveLinkedReshipment(tx, order, returnId, discoveredIds) {
  const ids = [...new Set([...(discoveredIds || []), ...(order.afterSaleReshipOrderIds || [])].filter(Boolean))];
  for (const id of ids) {
    let doc = null;
    try { doc = (await tx.collection('orders').doc(id).get()).data || null; } catch { doc = null; }
    if (!doc) continue;
    if (doc.afterSaleSourceOrderId !== order._id) continue;
    if (doc.afterSaleReturnId !== returnId) continue;
    if (doc.cancellationState === 'cancelled' || doc.afterSaleReshipCancellationTaskId) continue;
    throw new Error('这条退货登记已关联有效补发订单，请先撤销或取消对应补发后再取消登记');
  }
}

async function handle(db, action, input, user) {
  const actor = user.id || user.uid || user.userId || user.openid || '';
  if (action === 'getReturns') return view(await readOrder(db, input.orderId));
  if (action === 'reconcileReturns') return reconcile(db, input.orderId);
  if (action === 'confirmReturnException' || action === 'acknowledgeShortage') return reconcile(db, input.orderId, { ...input, action }, actor);
  const discoveredReshipIds = action === 'cancelReturn' ? await discoverReshipIds(db, input.orderId) : [];
  const tx = await db.startTransaction();
  let order;
  try {
    order = await readOrder(tx, input.orderId);
    if (action === 'cancelReturn') {
      await ensureNoActiveLinkedReshipment(tx, order, input.returnId, discoveredReshipIds);
      cancelReturn(order, input.returnId, actor);
    }
    else if (action === 'appendReturnTracking') order.afterSaleReturns = appendTracking(order, input);
    else order.afterSaleReturns = register(order, input, actor);
    await tx.collection('orders').doc(input.orderId).update({ data: { afterSaleReturns: order.afterSaleReturns } });
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  }
  if (action === 'cancelReturn') return view(order);
  // Registration is durable even if the separate warehouse lookup needs a retry.
  try { return await reconcile(db, input.orderId); }
  catch (error) { return { ...view(order), notice: '快递单号已保存，自动核对待重试：' + error.message }; }
}

async function reconcilePending(db) {
  const cursorId = 'sale_return_reconciliation';
  const cursors = db.collection('system_counters');
  const cursor = (await cursors.where({ _id: cursorId }).limit(1).get()).data[0]?.lastOrderId;
  const condition = { 'afterSaleReturns.status': db.command.in(['待核对', '部分入库']) };
  if (cursor) condition._id = db.command.gt(cursor);
  const batch = (await db.collection('orders').where(condition).orderBy('_id', 'asc').limit(20).get()).data;
  let last = '';
  const started = Date.now();
  for (const order of batch) {
    try { await reconcile(db, order._id); }
    catch (error) { console.error('[sale-return-auto]', order._id, error.message); }
    last = order._id;
    if (Date.now() - started > 35000) break;
  }
  if (batch.length < 20 && last === batch.at(-1)?._id) last = '';
  if ((cursor || '') !== last) await cursors.doc(cursorId).set({ data: { lastOrderId: last } });
}
module.exports = { permissions, handle, reconcilePending };
