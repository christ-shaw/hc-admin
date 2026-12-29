'use strict';
const { tables, key, headId, check, validDay } = require('./contract');
const { scopeKey } = require('./reader');
const { readOrders } = require('./offline');
const { reconcilePublished, logs } = require('./overlap');

const siteId = 'hongchenggzj.zlf.xyzulin.top';
const projection = (names) => Object.fromEntries(names.split(' ').map((name) => [name, true]));

// Each scan is scoped in the database. Keep the selector and reconciliation fields
// only. Pending calculations can contain multiple *versions* for the same day.
async function scan(db, table, filter, field, start, end, fields, expectedId, extra = {}) {
  const cmd = db.command;
  const where = { ...filter, ...extra, [field]: cmd.gte(start).and(cmd.lte(end)) };
  const select = projection(['_id', ...Object.keys(filter), field, fields].join(' '));
  const rows = [];
  let last;
  for (;;) {
    const query = last ? { ...where, _id: cmd.gt(last) } : where;
    const r = await db.collection(table).where(query).field(select).orderBy('_id', 'asc').limit(100).get();
    check(!r.code && Array.isArray(r.data), 'READ');
    for (const row of r.data) {
      check(
        Object.entries(filter).every(([k, v]) => row[k] === v),
        'DENIED',
      );
      check(validDay(row[field]) && row[field] >= start && row[field] <= end, 'STALE');
      check(typeof row._id === 'string' && (!last || row._id > last) && row._id === expectedId(row), 'STALE');
      last = row._id;
      rows.push(row);
    }
    if (r.data.length < 100) return rows;
  }
}

function overlapReader(db, companyId) {
  return {
    async get(id, table) {
      check(table === logs, 'DENIED');
      const r = await db.collection(logs).where({ _id: id, companyId, siteId }).limit(1).get();
      check(!r.code && Array.isArray(r.data), 'READ');
      return r.data[0];
    },
    async scan(table, scope, { key: field, ids }) {
      check(scope.companyId === companyId && scope.siteId === siteId, 'DENIED');
      const result = [];
      let last;
      for (;;) {
        const where = { ...scope, [field]: db.command.in(ids) };
        if (last) where._id = db.command.gt(last);
        let q = db.collection(table).where(where);
        if (table === 'zanchen_finance_days')
          q = q.field(projection('_id companyId siteId bizDate status activeVersion'));
        const r = await q.orderBy('_id', 'asc').limit(100).get();
        check(!r.code && Array.isArray(r.data), 'READ');
        for (const { _id, ...row } of r.data) {
          check(_id && (!last || _id > last), 'STALE');
          last = _id;
          result.push(row);
        }
        if (r.data.length < 100) return result;
      }
    },
  };
}

function adapter(db, scope, start, end) {
  const { companyId, merchant } = scope;
  const z = (table, fields, id, raw = false) =>
    scan(
      db,
      table,
      { companyId, siteId, ...(raw ? { scopeVersion: 1 } : {}) },
      'bizDate',
      start,
      end,
      fields,
      id,
    );
  const r = (table, fields, id) => scan(db, table, { merchant }, 'day', start, end, fields, id);
  return {
    async snapshot() {
      const [days, heads, jobs, reports, inbox] = await Promise.all([
        z(
          'zanchen_finance_days',
          'status activeVersion rawVersion sequence isComplete pendingReview summary counts digests sourceChecks.hc.version sourceChecks.hc.totals',
          (row) => key(companyId, siteId, row.bizDate),
        ),
        z('zanchen_raw_days', 'rawVersion', (row) => key(companyId, siteId, row.bizDate, 1), true),
        z(
          'zanchen_calc_pending',
          'rawVersion status calculationId',
          (row) => row.rawVersion?.slice(0, 32),
          true,
        ),
        r(tables.days, 'companyId version summary', (row) => scopeKey(scope, row.day)),
        r(tables.inbox, 'companyId status version', (row) => headId(merchant, row.day)),
      ]);
      const adjusted = await reconcilePublished({ companyId, siteId }, days, overlapReader(db, companyId));
      return { days: adjusted.days, heads, jobs, reports, inbox };
    },
    orders: () => readOrders(db, scope, start, end),
    // An HC channel/date edit can move the same order from a frozen Zanchen
    // snapshot into today's live R企业租 query. Check across the selected dates.
    async checkOrderIds(ids, active) {
      for (let i = 0; i < ids.length; i += 20) {
        const batch = ids.slice(i, i + 20);
        const rows = await scan(
          db,
          'zanchen_finance_hc_snapshots',
          { companyId, siteId, included: true },
          'bizDate',
          start,
          end,
          'version orderId',
          (row) => key(companyId, siteId, row.bizDate, row.version, row.orderId),
          { orderId: db.command.in(batch) },
        );
        for (const row of rows) {
          check(batch.includes(row.orderId) && typeof row.version === 'string', 'STALE');
          check(active.get(row.bizDate) !== row.version, 'HC_CONFLICT');
        }
      }
    },
    async get(name, id) {
      check(name === tables.details, 'DENIED');
      const result = await db.collection(tables.details).where({ _id: id }).limit(1).get();
      check(!result.code && Array.isArray(result.data), 'READ');
      const { _id, ...data } = result.data[0] || {};
      check(_id === id, 'STALE');
      return data;
    },
  };
}
module.exports = { adapter, siteId };
