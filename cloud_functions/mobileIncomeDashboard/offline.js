'use strict';
const { check, digest, validDay } = require('./contract');
const { names, reconcile, summarize } = require('./hcRentOrders');

// The HC channel is global. Only the bound server-side scope may read it.
const channel = 'qiyezu';
const bound = (scope) => scope.companyId === 'hongchenggzj' && scope.id === 'hongchenggzj';
const projection = Object.fromEntries(
  [
    '_id',
    'serialNumber',
    'date',
    'salesChannel',
    'onlineOrderNumber',
    'createTime',
    'cancellationState',
    'status',
    'productName',
    'amount',
    'paymentAccount',
    'paymentSplits',
    'discounts.amount',
    'products.productName',
    'products.amount',
    'products.paymentAccount',
    'products.paymentSplits',
  ].map((k) => [k, true]),
);
const isRent = (r) =>
  names.includes(r.productName) ||
  (Array.isArray(r.products) && r.products.some((p) => names.includes(p?.productName)));

async function readOrders(db, scope, start, end) {
  check(bound(scope), 'DENIED');
  check(
    validDay(start) && validDay(end) && start <= end && Date.parse(end) - Date.parse(start) < 366 * 86400000,
    'RANGE',
  );
  const dict = await db
    .collection('dict_items')
    .where({ groupCode: 'sales_channel', enabled: true, value: channel })
    .field({ value: true })
    .limit(2)
    .get();
  check(!dict.code && dict.data?.length === 1 && dict.data[0].value === channel, 'HC_SCOPE');
  const cmd = db.command;
  const orders = db.collection('orders');
  const where = cmd.and([
    { salesChannel: channel, date: cmd.gte(start).and(cmd.lte(end)) },
    cmd.or([{ productName: cmd.in(names) }, { 'products.productName': cmd.in(names) }]),
  ]);
  async function count() {
    const r = await orders.where(where).count();
    check(!r.code && Number.isSafeInteger(r.total) && r.total >= 0, 'HC_READ');
    return r.total;
  }
  // Cursor pagination and two identical reads prevent mixing versions during edits.
  let previous;
  for (let attempt = 0; attempt < 3; attempt++) {
    const total = await count();
    const rows = [];
    let after = '';
    while (rows.length < total) {
      const filter = after ? cmd.and([where, { _id: cmd.gt(after) }]) : where;
      const size = Math.min(100, total - rows.length);
      const result = await orders.where(filter).field(projection).orderBy('_id', 'asc').limit(size).get();
      check(!result.code && Array.isArray(result.data), 'HC_READ');
      if (result.data.length !== size) break;
      for (const row of result.data) {
        check(
          typeof row._id === 'string' &&
            row._id > after &&
            row.salesChannel === channel &&
            validDay(row.date) &&
            row.date >= start &&
            row.date <= end &&
            isRent(row),
          'HC_SCOPE',
        );
        after = row._id;
        rows.push(row);
      }
    }
    if (rows.length !== total || total !== (await count())) {
      previous = undefined;
      continue;
    }
    const hash = digest(rows);
    if (previous === hash) return rows;
    previous = hash;
  }
  check(false, 'HC_UNSTABLE');
}

function groupOrders(orders) {
  const days = new Map(),
    ids = new Set();
  for (const order of orders) {
    check(
      order._id &&
        !ids.has(order._id) &&
        order.salesChannel === channel &&
        validDay(order.date) &&
        isRent(order),
      'HC_SCOPE',
    );
    ids.add(order._id);
    if (!days.has(order.date)) days.set(order.date, []);
    days.get(order.date).push(order);
  }
  return days;
}

function offlineDay(day, orders, ledger, now) {
  check(
    orders.every((o) => o.date === day && o.salesChannel === channel),
    'HC_SCOPE',
  );
  const { rows } = reconcile({ bizDate: day, cutoff: now }, orders, []);
  const online = new Map(),
    peers = new Map();
  const key = (order, cents) => JSON.stringify([order, cents]);
  // Compare positive settlement events only. Bill snapshots and platform share are not receipts.
  for (const r of ledger) {
    if (r.kind !== 'inflow' || r.amount <= 0 || !r.order) continue;
    const k = key(r.order, r.amount);
    if (!online.has(k)) online.set(k, []);
    online.get(k).push(r.id);
  }
  rows.forEach((r, i) => {
    if (!r.included) return;
    const refs = new Set(
      String(orders[i].onlineOrderNumber ?? '')
        .split(/[\s,，、;；|/]+/)
        .filter((ref) => ref && !/^[-—]+$/.test(ref)),
    );
    const matches = new Set();
    for (const ref of refs) {
      const k = key(ref, r.amountCents);
      for (const id of online.get(k) || []) matches.add(id);
      if (!peers.has(k)) peers.set(k, []);
      peers.get(k).push(r);
    }
    r.matchIds = [...matches].sort();
    if (matches.size) r.flags.push('overlap');
  });
  // Same amount and order number is a warning, not proof of a duplicate payment.
  for (const group of peers.values()) {
    if (group.length > 1)
      for (const row of group) {
        if (!row.flags.includes('sameOrder')) row.flags.push('sameOrder');
      }
  }
  const totals = summarize(rows);
  totals.sameOrderCount = rows.filter((r) => r.flags.includes('sameOrder')).length;
  return { totals, rows };
}
module.exports = { bound, channel, readOrders, groupOrders, offlineDay };
