'use strict';
const { add, check, validDay } = require('./contract');

// Never interpret a missing platform day as a confirmed zero. Only knownNetCents
// can be shown as a provisional amount when coverage or reconciliation is incomplete.
const money = ['onlineRentCents', 'costCents', 'onlineNetCents', 'offlineRentCents', 'knownNetCents'];
const counts = [
  'includedCount',
  'reviewCount',
  'overlapCount',
  'overlapCents',
  'sameOrderCount',
  'unmarkedCount',
];
const sum = (a, b) => (a == null ? (b == null ? null : add(0, b)) : b == null ? a : add(a, b));

function incomeDay(platform, day, online, offline, pendingReview = false, incomplete = false) {
  check(validDay(day), 'RANGE');
  const hasIssues =
    pendingReview ||
    offline?.reviewCount ||
    offline?.overlapCount ||
    offline?.sameOrderCount ||
    offline?.unmarkedCount;
  const missing = !online && !offline?.includedCount;
  const state = hasIssues
    ? 'review'
    : missing
      ? 'missing'
      : !online || !offline || incomplete
        ? 'partial'
        : 'complete';
  const result = {
    platform,
    day,
    state,
    onlineRentCents: online?.rent ?? null,
    costCents: online?.cost ?? null,
    onlineNetCents: online?.net ?? null,
    offlineRentCents: offline?.offlineRentCents ?? null,
    knownNetCents: missing ? null : sum(online?.net, offline?.offlineRentCents),
  };
  if (offline)
    check(Number.isSafeInteger(offline.offlineRentCents) && offline.offlineRentCents >= 0, 'AMOUNT');
  for (const k of counts) result[k] = add(0, offline?.[k] ?? 0);
  result.actualRentCents = state === 'complete' ? result.knownNetCents : null;
  return result;
}

function zanchenDay(day, published) {
  if (!published) return incomeDay('zanchen', day, null, null);
  check(
    published.bizDate === day &&
      published.status === 'published' &&
      published.activeVersion &&
      published.sourceChecks?.hc?.version === published.activeVersion,
    'STALE',
  );
  const s = published.summary,
    totals = published.sourceChecks.hc.totals;
  const rent = add(0, s.platformRentCents);
  if (s.rentReceivedCents != null || s.rentRefundCents != null) {
    check(
      Number.isSafeInteger(s.rentRefundCents) && add(s.rentReceivedCents, -s.rentRefundCents) === rent,
      'AMOUNT',
    );
  }
  const cost = add(s.paymentCostCents, s.bigOrderCostCents);
  const net = add(rent, -cost);
  // actualRentCents already includes HC rent. It is a control total, never another input.
  check(
    s.offlineRentCents === totals.offlineRentCents && add(net, s.offlineRentCents) === s.actualRentCents,
    'AMOUNT',
  );
  return incomeDay(
    'zanchen',
    day,
    { rent, cost, net },
    totals,
    published.pendingReview,
    !published.isComplete,
  );
}

function rrzuDay(day, published, offline, status) {
  let online = null;
  if (published) {
    check(published.day === day && published.version, 'STALE');
    const s = published.summary;
    check(
      Number.isSafeInteger(s.refund) &&
        Number.isSafeInteger(s.returned) &&
        add(s.inflow, -s.refund) === s.settled &&
        add(s.share, -s.returned) === s.netShare,
      'AMOUNT',
    );
    const rent = add(s.settled, s.coupon);
    const cost = add(0, s.netShare);
    check(add(rent, -cost) === s.net, 'AMOUNT');
    online = { rent, cost, net: s.net };
  }
  return incomeDay('rrzu', day, online, offline, status === 'review', status !== 'published');
}

function combine(rows) {
  check(rows.length > 0, 'RANGE');
  const result = {};
  for (const k of [...money, ...counts]) result[k] = rows.reduce((v, row) => sum(v, row[k]), null);
  result.state = rows.some((r) => r.state === 'review')
    ? 'review'
    : rows.every((r) => r.state === 'complete')
      ? 'complete'
      : rows.every((r) => r.state === 'missing')
        ? 'missing'
        : 'partial';
  result.actualRentCents = result.state === 'complete' ? result.knownNetCents : null;
  return result;
}

function mergeDay(zanchen, rrzu) {
  check(zanchen.platform === 'zanchen' && rrzu.platform === 'rrzu', 'PLATFORM');
  check(validDay(zanchen.day) && zanchen.day === rrzu.day, 'RANGE');
  return { platform: 'combined', day: zanchen.day, ...combine([zanchen, rrzu]) };
}

function periodIncome(days) {
  check(
    days.every((d) => d.platform === days[0].platform && validDay(d.day)),
    'PLATFORM',
  );
  check(new Set(days.map((d) => d.day)).size === days.length, 'DUPLICATE_DAY');
  return { ...combine(days), completeDays: days.filter((d) => d.state === 'complete').length };
}
module.exports = { zanchenDay, rrzuDay, mergeDay, periodIncome };
