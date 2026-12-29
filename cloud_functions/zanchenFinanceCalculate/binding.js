'use strict';
// This file is also packaged in manageZanchenTransactions as financeBinding.js.
const { createHash, randomBytes } = require('node:crypto');
const siteId = 'hongchenggzj.zlf.xyzulin.top';
const hash = value => createHash('sha256').update(value).digest('hex');
const random = bytes => randomBytes(bytes).toString('hex');
const slot = companyId => hash(JSON.stringify([companyId, siteId])).slice(0, 24);
const validId = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
function storage(db) {
  const transact = async run => {
    for (let attempt = 0; ; attempt++) {
      const tx = await db.startTransaction();
      const doc = (id, collection) => {
        if (!collection) throw Error('MISSING_COLLECTION');
        return tx.collection(collection).doc(id);
      };
      try {
        const result = await run({
          async get(id, collection) {
            try {
              const { data } = await doc(id, collection).get();
              if (!data) return null;
              const { _id, ...row } = data;
              return row;
            } catch (e) {
              if (/document.*(not exist|not found)|DATABASE_DOCUMENT_NOT_EXIST/i.test(e.message)) return null;
              throw e;
            }
          },
          put: (id, data, collection) => doc(id, collection).set({ data }),
        });
        await tx.commit();
        return result;
      } catch (e) {
        await tx.rollback().catch(() => {});
        if (attempt >= 2 || !/conflict|write conflict|duplicate key/i.test(e.message)) throw e;
      }
    }
  };
  transact.scan = async (collection, fields, options = {}) => {
    if (![days,calc.heads,calc.pending,calc.versions,...Object.values(tables)].includes(collection) || !fields.companyId || !fields.siteId)
      throw Error('INVALID_SCOPE');
    const where = { ...fields };
    if (options.start) where.bizDate = db.command.gte(options.start).and(db.command.lte(options.end));
    if (options.ids) where[options.key] = db.command.in(options.ids);
    const rows = [];
    let after;
    for (;;) {
      const condition = after ? { ...where, _id:db.command.gt(after) } : where;
      let query = db.collection(collection).where(condition);
      if (collection === calc.versions) query=query.field({_id:true,companyId:true,siteId:true,bizDate:true,
        calculationId:true,rawVersion:true,hcSnapshotVersion:true,ruleVersion:true,createdAt:true,reason:true,
        issueCount:true,'summary.actualRentCents':true});
      if (collection === calc.pending) query = query.field({ _id:true,companyId:true,siteId:true,bizDate:true,
        rawVersion:true,status:true,reason:true,calculationId:true,ruleVersion:true,issueCount:true,
        differenceCount:true,updatedAt:true,scopeVersion:true });
      const { data } = await query.orderBy('_id','asc').limit(100).get();
      if (!Array.isArray(data)) throw Error('READ_FAILED');
      for (const { _id, ...row } of data) {
        if (!_id || (after && _id <= after)) throw Error('INVALID_PAGE');
        after = _id;
        rows.push(row);
      }
      if (data.length < 100) return rows;
    }
  };
  return transact;
}
const calc = { heads:'zanchen_raw_days', pending:'zanchen_calc_pending',
  versions:'zanchen_finance_versions', meta:'zanchen_finance_meta' };
const rawDayId = ({companyId,siteId,bizDate}) => hash(JSON.stringify([companyId,siteId,bizDate,1])).slice(0,32);
const days = 'zanchen_finance_days';
const dayId = ({companyId, siteId, bizDate}) => hash(JSON.stringify([companyId,siteId,bizDate])).slice(0,32);
const tables = { trade:'zanchen_finance_transactions', bill:'zanchen_finance_bills', hc:'zanchen_finance_hc_snapshots' };
function canonical(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
const digest = value => hash(JSON.stringify(canonical(value)));
function validContent(row) {
  const { companyId,siteId,bizDate,version,jobId,attemptId,readAt,capturedAt,cutoff,contentHash,...value } = row;
  return digest(value) === contentHash;
}

const byId = (a,b) => {
  const x = a.sourceId ?? a.orderId, y = b.sourceId ?? b.orderId;
  return x === y ? 0 : x < y ? -1 : 1;
};
const detailDigest = rows => digest([...rows].sort(byId).map(r => [r.sourceId ?? r.orderId, r.contentHash]));
module.exports = { validId, calc, rawDayId, days, dayId, tables, digest, validContent, byId, detailDigest, storage, siteId, hash, random, slot };
