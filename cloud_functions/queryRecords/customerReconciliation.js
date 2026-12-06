const { createHash } = require('node:crypto');

const orderFields = {
  _id: true, customerName: true, onlineOrderNumber: true, serialNumber: true,
  outboundRecordId: true, linkedOutboundId: true, linkedOutboundNumber: true,
};
const movementFields = { _id: true, trackingNumber: true, phoneModels: true };
const outboundFields = {
  ...movementFields, outboundStatus: true, outboundNumber: true, outboundDate: true,
  orderIds: true, orderId: true, linkedOrderId: true, orderLines: true,
};

const clean = value => String(value ?? '').trim();
const unique = values => [...new Set(values.map(clean).filter(Boolean))];
const modelKey = value => clean(value).normalize('NFKC').toLowerCase()
  .replace(/\s*\/\s*/g, '/').replace(/\/默认$/, '').replace(/\s+/g, ' ');

async function readAll(db, collection, condition, fields) {
  const rows = [];
  let cursor = '';
  for (;;) {
    const where = cursor ? db.command.and([condition, { _id: db.command.gt(cursor) }]) : condition;
    const { data } = await db.collection(collection).where(where).field(fields).orderBy('_id', 'asc').limit(100).get();
    rows.push(...data);
    if (data.length < 100) return rows;
    cursor = data[data.length - 1]._id;
  }
}

// 按关联键分批查询，同一单据可同时命中新旧字段。
async function related(db, collection, selectors, fields) {
  const rows = new Map();
  const queries = [];
  for (const [keys, values] of selectors) {
    const ids = unique(values);
    for (let i = 0; i < ids.length; i += 20) {
      const batch = ids.slice(i, i + 20);
      const conditions = keys.map(key => ({ [key]: db.command.in(batch) }));
      queries.push(conditions.length === 1 ? conditions[0] : db.command.or(conditions));
    }
  }
  for (let i = 0; i < queries.length; i += 4) {
    const batches = await Promise.all(queries.slice(i, i + 4).map(where => readAll(db, collection, where, fields)));
    for (const batch of batches) for (const row of batch) rows.set(row._id, row);
  }
  return [...rows.values()];
}

const outboundIds = order => unique([order.outboundRecordId, order.linkedOutboundId]);
const ownerIds = record => unique([...(record.orderIds || []), record.orderId, record.linkedOrderId,
  ...(record.orderLines || []).map(line => line.orderId)]);

async function loadRecords(db, customerName) {
  const [orders, inbound] = await Promise.all([
    readAll(db, 'orders', { customerName }, orderFields),
    readAll(db, 'inbound_records', db.command.or([{ customerName }, { 'reconciliationAssignment.customerName': customerName }]),
      { ...movementFields, inboundDate: true, customerName: true, reconciliationAssignment: true }),
  ]);
  const outbounds = (await related(db, 'outbound_records', [
    [['_id'], orders.flatMap(outboundIds)],
    [['outboundNumber'], orders.map(o => o.linkedOutboundNumber)],
    [['orderIds', 'linkedOrderId', 'orderId', 'orderLines.orderId'], orders.map(o => o._id)],
  ], outboundFields)).filter(o => !o.outboundStatus || o.outboundStatus === 'completed');

  const byId = new Map(orders.map(o => [o._id, o]));
  const others = await related(db, 'orders', [
    [['_id'], outbounds.flatMap(ownerIds).filter(id => !byId.has(id))],
    [['outboundRecordId', 'linkedOutboundId'], outbounds.map(o => o._id)],
    [['linkedOutboundNumber'], outbounds.map(o => o.outboundNumber)],
  ], orderFields);
  for (const order of others) byId.set(order._id, order);

  const links = new Map();
  const addLink = (key, id) => {
    if (!links.has(key)) links.set(key, new Set());
    links.get(key).add(id);
  };
  for (const order of byId.values()) {
    for (const id of outboundIds(order)) addLink('id:' + id, order._id);
    if (order.linkedOutboundNumber) addLink('number:' + order.linkedOutboundNumber, order._id);
  }
  return { inbound: inbound.filter(r => (r.reconciliationAssignment?.customerName || r.customerName) === customerName), outbounds, byId, links };
}

function quantities(items) {
  if (!Array.isArray(items) || !items.length) return null;
  const totals = new Map();
  for (const item of items) {
    const model = clean(item?.model || item?.name);
    const quantity = Number(item?.quantity);
    if (!model || !Number.isSafeInteger(quantity) || quantity <= 0) return null;
    const key = modelKey(model);
    const prev = totals.get(key);
    totals.set(key, { model: prev?.model || model, quantity: (prev?.quantity || 0) + quantity });
  }
  return totals;
}

// 跨客户合单仅采用单内保存的逐单快照，且全单各型号必须与实出一致。
function allocate(record, ids, mine, actual) {
  const lines = record.orderLines || [];
  if (lines.length !== ids.length || new Set(lines.map(l => l.orderId)).size !== ids.length) return null;
  const all = [], selected = [];
  for (const line of lines) {
    if (!ids.includes(line.orderId) || !Array.isArray(line.products) || !line.products.length) return null;
    for (const p of line.products) {
      const base = [p.brand, p.productName].map(clean).filter(Boolean).join(' / ');
      const spec = clean(p.specification);
      const item = { model: base && spec && spec !== '默认' ? base + ' / ' + spec : base, quantity: p.quantity };
      all.push(item);
      if (mine.has(line.orderId)) selected.push(item);
    }
  }
  const expected = quantities(all);
  if (!expected || expected.size !== actual.size) return null;
  for (const [key, item] of actual) if (expected.get(key)?.quantity !== item.quantity) return null;
  return quantities(selected);
}

function buildReport({ inbound, outbounds, byId, links }, name, startDate, endDate, normalizeDate) {
  const rows = new Map(), issues = [];
  const inRange = date => (!startDate || date >= startDate) && (!endDate || (!!date && date <= endDate));
  function add(detail, items) {
    if (!items) {
      issues.push({ ...detail, reason: '型号或数量缺失或无效' });
      return;
    }
    for (const [key, item] of items) {
      if (!rows.has(key)) rows.set(key, { key, model: item.model, inbound: 0, outbound: 0, details: [] });
      const row = rows.get(key);
      row[detail.direction] += item.quantity;
      row.details.push({ ...detail, quantity: item.quantity });
    }
  }
  for (const rec of inbound) {
    const date = normalizeDate(rec.inboundDate);
    if (inRange(date)) add({ id: rec._id, direction: 'inbound', date, number: rec._id,
      customerName: rec.customerName, trackingNumber: rec.trackingNumber || '' }, quantities(rec.phoneModels));
  }
  for (const rec of outbounds) {
    const date = normalizeDate(rec.outboundDate);
    if (!inRange(date)) continue;
    const ids = unique([...ownerIds(rec), ...(links.get('id:' + rec._id) || []),
      ...(links.get('number:' + rec.outboundNumber) || [])]);
    const mine = ids.map(id => byId.get(id)).filter(o => o?.customerName === name);
    if (!mine.length) continue;
    const detail = { id: rec._id, direction: 'outbound', date, number: rec.outboundNumber || rec._id,
      orderNumbers: mine.map(o => o.onlineOrderNumber || (o.serialNumber != null ? '序号 ' + o.serialNumber : '未填写订单号')),
      trackingNumber: rec.trackingNumber || '' };
    const actual = quantities(rec.phoneModels);
    if (!actual || mine.length === ids.length) {
      add(detail, actual);
      continue;
    }
    const known = ids.every(id => clean(byId.get(id)?.customerName));
    const part = known && allocate(rec, ids, new Set(mine.map(o => o._id)), actual);
    if (part) add(detail, part);
    else issues.push({ ...detail, reason: '合并单的逐单归属或实出数量无法确认' });
  }
  return { rows: [...rows.values()].sort((a, b) => Math.abs(b.outbound - b.inbound) - Math.abs(a.outbound - a.inbound)
    || a.key.localeCompare(b.key)), issues };
}

async function reconcile(db, input, normalizeDate) {
  const name = typeof input.customerName === 'string' && input.customerName.trim();
  if (!name) throw new Error('请输入完整的下单人姓名');
  const start = clean(input.startDate), end = clean(input.endDate);
  if ([start, end].some(d => d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) || (start && end && start > end)) throw new Error('业务日期范围无效');
  const report = buildReport(await loadRecords(db, name), name, start, end, normalizeDate);
  const version = createHash('sha256').update(JSON.stringify(report)).digest('hex');
  if (!input.view) {
    return { success: true, version, issues: report.issues.length,
      rows: report.rows.map(({ key, model, inbound, outbound }) => ({ key, model, inbound, outbound, difference: outbound - inbound })) };
  }
  if (input.version !== version) throw new Error('单据已变化，请重新生成核对表');
  const row = report.rows.find(r => r.key === input.modelKey);
  const details = input.view === 'issues' ? report.issues : (row?.details || [])
    .filter(d => input.view === 'all' || input.view === d.direction);
  details.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  const offset = Number.isSafeInteger(input.offset) && input.offset >= 0 ? input.offset : 0;
  return { success: true, details: details.slice(offset, offset + 50), total: details.length };
}

module.exports = { reconcile, quantities, readAll };
