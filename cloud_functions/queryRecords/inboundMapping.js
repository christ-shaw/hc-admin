const { createHash, randomUUID } = require('node:crypto');
const { quantities, readAll } = require('./customerReconciliation');

function present(record, normalizeDate) {
  const assignment = record.reconciliationAssignment || {};
  const items = quantities(record.phoneModels);
  const models = items ? [...items.values()] : [];
  const row = {
    id: record._id, date: normalizeDate(record.inboundDate), originalName: record.customerName || '',
    trackingNumber: record.trackingNumber || '', models, owner: assignment.customerName || '',
    operator: assignment.operator || '', time: assignment.time || '',
  };
  return { ...row, version: createHash('sha256').update(JSON.stringify([row, assignment.revision])).digest('hex') };
}

async function list(db, input, name, normalizeDate, escape) {
  let where;
  if (input.mappingAction === 'assigned') {
    where = { 'reconciliationAssignment.customerName': name };
  } else {
    const keyword = String(input.keyword || '').trim();
    if (!keyword) throw new Error('请输入入库姓名或快递单号');
    const match = db.RegExp({ regexp: escape(keyword), options: 'i' });
    where = db.command.or([{ customerName: match }, { trackingNumber: match }]);
  }
  // 旧入库单的日期格式不统一，按同一业务日期格式排序后再分页。
  const candidates = await readAll(db, 'inbound_records', where, { _id: true, inboundDate: true });
  const compare = (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id);
  const cursor = input.cursor ? JSON.parse(input.cursor) : null;
  const ordered = candidates.map(r => ({ id: r._id, date: normalizeDate(r.inboundDate) }))
    .filter(row => !cursor || compare(row, cursor) > 0).sort(compare);
  const page = ordered.slice(0, 25);
  if (!page.length) return { success: true, records: [], next: '' };
  const result = await db.collection('inbound_records').where(db.command.and([where, { _id: db.command.in(page.map(r => r.id)) }])).field({
    _id: true, inboundDate: true, customerName: true, trackingNumber: true, phoneModels: true, reconciliationAssignment: true,
  }).limit(25).get();
  const records = result.data.map(r => present(r, normalizeDate)).sort(compare);
  return { success: true, records, next: ordered.length > page.length ? JSON.stringify(page[page.length - 1]) : '' };
}

async function manageMapping(db, input, operator, normalizeDate, escape) {
  const name = typeof input.customerName === 'string' && input.customerName.trim();
  if (!name) throw new Error('请填写下单人姓名');
  if (['search', 'assigned'].includes(input.mappingAction)) return list(db, input, name, normalizeDate, escape);
  const assign = input.mappingAction === 'assign';
  if (!assign && input.mappingAction !== 'revoke') throw new Error('未知归属操作');
  if (!operator) throw new Error('无法识别操作人');
  const items = input.items;
  if (!Array.isArray(items) || !items.length || items.length > 25 ||
      items.some(i => typeof i?.id !== 'string' || !i.id || typeof i.version !== 'string') ||
      new Set(items.map(i => i.id)).size !== items.length) throw new Error('每次请选择 1 至 25 张不同的入库单');
  if (assign && !(await db.collection('orders').where({ customerName: name }).limit(1).get()).data.length) {
    throw new Error('没有找到该姓名的订单，请核实下单人姓名');
  }
  const tx = await db.startTransaction();
  try {
    for (const item of items) {
      const doc = tx.collection('inbound_records').doc(item.id);
      const record = (await doc.get()).data;
      if (!record) throw new Error('入库单不存在，请重新查询');
      const row = present(record, normalizeDate);
      if (row.version !== item.version) throw new Error('入库单已变化，请重新查询后勾选');
      if (assign && (row.owner || row.originalName === name || !row.models.length)) throw new Error('单据已归属、已自动计入或缺少有效型号，请重新核对');
      if (!assign && row.owner !== name) throw new Error('只能撤销该客户已确认的归属');
      const assignment = { customerName: assign ? name : '', operator, time: new Date().toISOString(), revision: randomUUID() };
      await doc.update({ data: { reconciliationAssignment: assignment } });
      await tx.collection('record_history').add({ data: {
        recordId: item.id, recordType: 'inbound', modifiedBy: operator, modifiedAt: db.serverDate(),
        changes: [{ field: '核对归属', oldValue: row.owner || '按入库姓名', newValue: assign ? name : '按入库姓名' }],
      } });
    }
    await tx.commit();
  } catch (e) {
    await tx.rollback().catch(() => {});
    throw e;
  }
  return { success: true };
}

module.exports = { manageMapping };
