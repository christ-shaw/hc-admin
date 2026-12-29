'use strict';
const { check, validDay, digest } = require('./contract');
const { groupOrders, offlineDay } = require('./offline');
const { readLedger } = require('./reader');
const { zanchenDay, rrzuDay, mergeDay, periodIncome } = require('./income');

const dayMs = 86400000;
const version = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
function index(rows, field) {
  const map = new Map(rows.map((row) => [row[field], row]));
  check(map.size === rows.length, 'DUPLICATE_DAY');
  return map;
}

function status(job, published) {
  if (!job) return published ? 'review' : 'missing';
  check(['published', 'review', 'pending', 'retry', 'running'].includes(job.status), 'STALE');
  return job.status;
}

function select(snapshot, scope, start, end) {
  const z = index(snapshot.days, 'bizDate'),
    heads = index(snapshot.heads, 'bizDate');
  const jobs = index(snapshot.jobs, 'rawVersion');
  const r = index(snapshot.reports, 'day'),
    inbox = index(snapshot.inbox, 'day');
  const dates = [];
  for (let t = Date.parse(start); t <= Date.parse(end); t += dayMs) {
    const day = new Date(t).toISOString().slice(0, 10);
    const zanchen = z.get(day),
      head = heads.get(day),
      calc = jobs.get(head?.rawVersion);
    if (zanchen)
      check(
        zanchen.status === 'published' &&
          typeof zanchen.activeVersion === 'string' &&
          /^[0-9a-f]{32}$/.test(zanchen.activeVersion) &&
          version(zanchen.rawVersion),
        'STALE',
      );
    if (head) check(version(head.rawVersion) && (!calc || calc.bizDate === day), 'STALE');
    // An earlier publication remains provisional while the current head is being checked.
    const zStatus = status(calc, head || zanchen);
    if (zStatus === 'published')
      check(
        zanchen && zanchen.rawVersion === head.rawVersion && zanchen.activeVersion === calc.calculationId,
        'STALE',
      );

    const rrzu = r.get(day),
      receipt = inbox.get(day);
    check(
      (!rrzu || rrzu.companyId === scope.companyId) &&
        (receipt?.companyId == null || receipt.companyId === scope.companyId),
      'DENIED',
    );
    if (rrzu) check(version(rrzu.version), 'STALE');
    const rStatus = status(receipt, rrzu);
    if (rStatus === 'published')
      check(rrzu && receipt.version === rrzu.version && receipt.companyId === scope.companyId, 'STALE');
    dates.push({ day, zanchen, rrzu, zStatus, rStatus });
  }
  return dates;
}

function qualify(income, status) {
  if (income.state !== 'review' && status !== 'published' && status !== 'missing') {
    income.state = status === 'review' ? 'review' : 'partial';
    income.actualRentCents = null;
  }
  return income;
}
function period(period, days) {
  function summarize(platform) {
    const values = days.map((d) => d[platform]);
    const count = (state) => values.filter((v) => v.state === state).length;
    return {
      ...periodIncome(values),
      partialDays: count('partial'),
      missingDays: count('missing'),
      reviewDays: count('review'),
    };
  }
  return {
    period,
    start: days[0].day,
    end: days.at(-1).day,
    days: days.length,
    zanchen: summarize('zanchen'),
    rrzu: summarize('rrzu'),
    combined: summarize('combined'),
  };
}

async function read(store, scope, { start, end, granularity }, now) {
  const before = await store.snapshot();
  const dates = select(before, scope, start, end);
  const orders = groupOrders(await store.orders());
  const daily = [],
    includedIds = [],
    groups = new Map();
  for (const { day, zanchen, rrzu, zStatus, rStatus } of dates) {
    const candidates = orders.get(day) || [];
    const ledger = candidates.length && rrzu ? await readLedger(store, scope, rrzu) : [];
    const hc = offlineDay(day, candidates, ledger, now);
    for (const row of hc.rows) if (row.included) includedIds.push(row.orderId);
    const z = qualify(zanchenDay(day, zanchen), zStatus);
    const r = qualify(rrzuDay(day, rrzu, hc.totals, rStatus), rStatus);
    const entry = { day, zanchen: z, rrzu: r, combined: mergeDay(z, r), zStatus, rStatus };
    daily.push(entry);
    const label = granularity === 'month' ? day.slice(0, 7) : day;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(entry);
  }
  if (includedIds.length && before.days.length) {
    await store.checkOrderIds(includedIds, new Map(before.days.map((d) => [d.bizDate, d.activeVersion])));
  }
  // Include the Zanchen publication sequence as well as both current job states.
  // An edit during the HC/ledger reads invalidates the entire result, including prior months.
  check(digest(before) === digest(await store.snapshot()), 'STALE');
  const coverage = (value, status) => ({
    status,
    state: value.state,
    published: value.onlineNetCents !== null,
  });
  return {
    companyId: scope.companyId,
    start,
    end,
    granularity,
    rows: Array.from(groups, ([label, days]) => period(label, days)),
    total: period('合计', daily),
    dates: daily.map((d) => ({
      day: d.day,
      state: d.combined.state,
      zanchen: coverage(d.zanchen, d.zStatus),
      rrzu: coverage(d.rrzu, d.rStatus),
    })),
  };
}

async function summary(store, scope, input, now = Date.now()) {
  const { start, end, granularity } = input;
  check(
    validDay(start) &&
      validDay(end) &&
      start <= end &&
      Date.parse(end) - Date.parse(start) < 366 * dayMs &&
      ['day', 'month'].includes(granularity),
    'RANGE',
  );
  try {
    return await read(store, scope, input, now);
  } catch (error) {
    if (error.reason !== 'STALE') throw error;
    return read(store, scope, input, now);
  }
}
module.exports = { summary };
