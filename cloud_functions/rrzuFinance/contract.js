'use strict';
const { createHash } = require('node:crypto');
const tables = Object.freeze({
  source: 'rrzu_collector_jobs',
  inbox: 'rrzu_finance_inbox',
  days: 'rrzu_finance_days',
  versions: 'rrzu_finance_versions',
  details: 'rrzu_finance_details',
  ids: 'rrzu_finance_ids',
});
// Same canonical ordering as cloud/rrzu/jobs.js. Database field order is not stable.
function digest(value) {
  const body = JSON.stringify(value, (_, v) =>
    !v || typeof v !== 'object' || Array.isArray(v)
      ? v
      : Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        ),
  );
  return createHash('sha256').update(body).digest('hex');
}
const key = (...v) => digest(v).slice(0, 32);
const headId = (merchant, day) => key(merchant, day, 'day');
const validDay = (d) =>
  typeof d === 'string' &&
  /^20\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
const ident = (v) => typeof v === 'string' && /^[A-Za-z0-9_:-]{1,96}$/.test(v) && !['0', '-'].includes(v);
function check(ok, reason = 'INVALID_SOURCE') {
  if (!ok) throw Object.assign(new Error(reason), { reason });
}
function add(x, y) {
  check(Number.isSafeInteger(x) && Number.isSafeInteger(y) && Number.isSafeInteger(x + y), 'AMOUNT');
  return x + y;
}
function cents(v) {
  check(
    (typeof v === 'string' || Number.isSafeInteger(v)) &&
      /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(String(v)),
    'AMOUNT',
  );
  const [n, f = ''] = String(v)
    .replace(/^[+-]|,/g, '')
    .split('.');
  const amount = Number(n + f.padEnd(2, '0'));
  check(Number.isSafeInteger(amount), 'AMOUNT');
  return String(v).startsWith('-') ? -amount : amount;
}

function checkHead(h, offer, now) {
  check(
    offer.source === 'rrzu' &&
      offer.format === 1 &&
      validDay(offer.day) &&
      offer.day < new Date(now + 28800000).toISOString().slice(0, 10),
  );
  check(
    h &&
      h.version === 1 &&
      ['complete', 'review'].includes(h.phase) &&
      !h.issue &&
      !h.restart &&
      h.day === offer.day &&
      h.merchant === offer.merchant &&
      h.generation === offer.generation &&
      /^[0-9a-f]{32}$/.test(h.generation) &&
      h.finishedAt === offer.finishedAt &&
      Number.isSafeInteger(h.finishedAt) &&
      h.chunks === offer.chunks &&
      Number.isSafeInteger(h.chunks) &&
      h.chunks > 0 &&
      h.chunks <= 2000 &&
      h.verified === h.chunks &&
      h.digest === h.verifyDigest &&
      h.digest === offer.digest &&
      /^[0-9a-f]{64}$/.test(h.digest) &&
      Array.isArray(h.orders) &&
      h.orders.length === h.completedOrders,
    'INCOMPLETE',
  );
}

// Rebuild every stream from its own page 1. A partial or stale generation cannot produce a zero day.
async function readBatch(store, offer, now) {
  const { merchant, day, generation } = offer;
  const h = await store.get(tables.source, headId(merchant, day));
  checkHead(h, offer, now);
  let seq = 0,
    chain = '',
    overlaps = 0;
  const ledger = [],
    bills = [],
    orders = new Map(),
    ids = { ledger: new Set(), bill: new Set() };
  async function stream(source, order) {
    let total,
      seen = 0,
      page = 0;
    const limit = source === 'ledger' ? 10 : 50;
    do {
      check(seq < h.chunks, 'GAP');
      const doc = await store.get(tables.source, key(merchant, day, 'page', generation, seq));
      check(doc, 'GAP');
      const { hash, ...body } = doc;
      check(digest(body) === hash && doc.seq === seq && doc.generation === generation, 'DIGEST');
      check(digest(doc.query) === digest({ merchant, day, source, order, page: ++page }), 'SCOPE');
      total ??= doc.total;
      check(
        Number.isSafeInteger(total) &&
          total >= 0 &&
          doc.total === total &&
          Array.isArray(doc.rows) &&
          Number.isSafeInteger(doc.count) &&
          doc.count >= doc.rows.length &&
          doc.count <= limit &&
          (total ? doc.rows.length > 0 : !doc.count && page === 1),
        'GAP',
      );
      check(
        /^[0-9a-f]{64}$/.test(doc.pageHash) &&
          (doc.rows.length !== doc.count || doc.pageHash === digest(doc.rows)),
        'DIGEST',
      );
      overlaps += doc.count - doc.rows.length;
      for (const r of doc.rows) {
        check(ident(r?.id) && !ids[source].has(r.id), 'DUPLICATE');
        ids[source].add(r.id);
        if (source === 'ledger') {
          check(
            typeof r.created_at === 'string' &&
              r.created_at.slice(0, 10) === day &&
              /^[0-9-]{10}[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(r.created_at),
            'DAY',
          );
          check(r.order_no === null || ident(r.order_no), 'ORDER');
          if (r.order_no) {
            check(
              !r.order_id || r.order_id === '-' || r.order_id === '0' || r.order_id === r.order_no,
              'ORDER',
            );
            if (!orders.has(r.order_no)) orders.set(r.order_no, new Set());
            if (r.periodKey !== null) orders.get(r.order_no).add(r.periodKey);
          }
          const m = /^第\s*([1-9]\d*)\s*期$/.exec(String(r.period ?? '').trim());
          check(
            m ? m[1] === r.periodKey : r.periodKey === null && /^-{0,2}$/.test(String(r.period ?? '').trim()),
            'PERIOD',
          );
          check(cents(r.money) === r.moneyCents, 'AMOUNT');
          ledger.push(r);
        } else {
          check(
            r.order_id === order &&
              r.bill_id === r.id &&
              typeof r.p_num === 'string' &&
              /^[1-9]\d*$/.test(r.p_num),
            'ORDER',
          );
          bills.push(r);
        }
      }
      chain = digest([chain, hash]);
      seq++;
      seen += doc.rows.length;
    } while (seen < total);
    check(seen === total, 'GAP');
  }
  await stream('ledger', null);
  check(orders.size === h.orders.length && ledger.length === h.ledgerCount, 'GAP');
  let i = 0,
    missingPeriods = 0,
    ambiguousPeriods = 0,
    emptyOrders = 0;
  for (const [order, periods] of orders) {
    const group = h.orders[i++];
    check(group?.order === order && digest(group.periods) === digest([...periods]), 'ORDER');
    const offset = bills.length;
    await stream('bill', order);
    const snapshots = bills.slice(offset);
    if (!snapshots.length) emptyOrders++;
    const links = [...periods].map((period) => {
      const billIds = snapshots.filter((b) => b.p_num === period).map((b) => b.id);
      if (!billIds.length) missingPeriods++;
      if (billIds.length > 1) ambiguousPeriods++;
      return { period, billIds };
    });
    check(Array.isArray(group.links) && digest(links) === digest(group.links), 'ORDER');
  }
  const missingOrder = ledger.filter((r) => !r.order_no).length;
  const noPeriod = ledger.filter((r) => r.order_no && !r.periodKey).length;
  check(
    h.missingOrder === missingOrder &&
      h.noPeriod === noPeriod &&
      h.emptyOrders === emptyOrders &&
      h.missingPeriods === missingPeriods &&
      h.ambiguousPeriods === ambiguousPeriods &&
      Array.isArray(h.billIds) &&
      digest(h.billIds) === digest(bills.map((r) => r.id)) &&
      h.phase === (missingOrder || emptyOrders || missingPeriods || ambiguousPeriods ? 'review' : 'complete'),
    'ORDER',
  );
  check(
    seq === h.chunks && chain === h.digest && bills.length === h.billCount && overlaps === h.duplicates,
    'DIGEST',
  );
  return { ledger, bills, head: h };
}
module.exports = { tables, digest, key, headId, validDay, check, add, cents, readBatch, checkHead };
