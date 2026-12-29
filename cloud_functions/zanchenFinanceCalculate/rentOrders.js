// HC stores yuan. Never use floating point arithmetic to compute the amount of an order.
const { digest } = require('./binding');
const names = ['平台租金','续期租金'];
const text = x => typeof x === 'string' || typeof x === 'number' ? String(x).trim() : '';
function cents(value) {
  const m = /^(-?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2})0*)?$/.exec(text(value));
  if (!m) return null;
  const amount = Number(m[2].replaceAll(',','') + (m[3] || '').padEnd(2,'0'));
  return Number.isSafeInteger(amount) ? (m[1] ? -amount : amount) : null;
}
function add(a,b) {
  if (!Number.isSafeInteger(a + b)) throw Error('HC_OVERFLOW');
  return a + b;
}
function created(value) {
  const raw = value?.$date ?? value;
  if (raw == null || raw === '') return { precision:'day' };
  if (raw instanceof Date || typeof raw === 'number') {
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? { precision:'instant', ms } : null;
  }
  if (typeof raw !== 'string') return null;
  const match = /^(\d{4}-\d\d-\d\d)(?:[T ]([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?$/.exec(raw);
  if (!match) return null;
  const date = Date.parse(match[1]);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0,10) !== match[1]) return null;
  if (!match[2]) return { precision:'day', date:match[1] };
  const ms = Date.parse(raw.replace(' ', 'T') + (match[3] ? '' : '+08:00'));
  return Number.isFinite(ms) ? { precision:'instant', ms } : null;
}

function payments(order, lines, amounts, total) {
  let invalid = false, paid = false, unpaid = false, missing = false;
  function inspect(item, expected) {
    const account = text(item.paymentAccount);
    let parts = item.paymentSplits;
    if (typeof parts === 'string' && parts.trim()) {
      try { parts = JSON.parse(parts); } catch { invalid = true; }
    }
    if (parts != null && parts !== '' && !Array.isArray(parts)) invalid = true;
    if (account === '未收款') unpaid = true;
    if (!Array.isArray(parts) || !parts.length) {
      if (account && account !== '未收款') paid = true;
      return !!account;
    }
    let sum = 0;
    for (const part of parts) {
      const amount = cents(part?.amount);
      if (amount == null || amount < 0) invalid = true;
      else sum = add(sum, amount);
      const label = text(part?.account);
      if (!label) missing = true;
      else if (label === '未收款') unpaid = true;
      else if (amount > 0) paid = true;
    }
    if (sum !== expected) invalid = true;
    return true;
  }
  const marked = inspect(order, total);
  if (lines[0] !== order) {
    lines.forEach((line,i) => { if (!inspect(line, amounts[i]) && !marked) missing = true; });
  } else if (!marked) missing = true;
  return { invalid, paid, unpaid, missing };
}

function classify(order, job) {
  const detail = Array.isArray(order.products) && order.products.length > 0;
  const lines = detail ? order.products : [order];
  const target = lines.filter(line => names.includes(line?.productName));
  const productName = target[0]?.productName || null;
  const amounts = lines.map(line => cents(line?.amount));
  const discounts = (order.discounts || []).map(row => cents(row?.amount));
  const gross = amounts.reduce(add,0);
  const discount = discounts.reduce(add,0);
  const validAmounts = amounts.every(n => n !== null && n >= 0)
    && discounts.every(n => n !== null && n > 0) && (!discount || discount < gross);
  const total = validAmounts ? gross - discount : null;
  const sourceTime = created(order.createTime);
  const cancelled = ['cancelled','cancelling'].includes(order.cancellationState) ||
    ['cancelled','已作废','已撤销'].includes(order.status);
  const result = { orderId:order._id, serialNumber:text(order.serialNumber), salesChannel:text(order.salesChannel), productName,
    amountCents:total, cancelled, paymentState:'unknown', timePrecision:sourceTime?.precision || 'invalid',
    included:false, flags:[], matchIds:[] };
  const out = (state,reason) => ({ ...result, state, reason });
  if (cancelled) return out('excluded','cancelled');
  if (!sourceTime) return out('review','invalidTime');
  if (sourceTime.precision === 'day') result.flags.push('dateOnly');
  const cutoffDay = new Date(+job.cutoff + 28800000).toISOString().slice(0,10);
  // A closed historical day includes later corrections. The creation cutoff applies only to a partial day.
  if (job.bizDate === cutoffDay && (sourceTime.ms > +job.cutoff || sourceTime.date > cutoffDay))
    return out('excluded','late');
  if (order.products != null && !Array.isArray(order.products)) return out('review','invalidProducts');
  if (!target.length) return out('excluded','unrelated');
  if (target.length !== lines.length || target.some(line => line.productName !== productName))
    return out('review','mixedProducts');
  if (!validAmounts) return out('review','invalidAmount');
  const payment = payments(order, lines, amounts, total);
  result.paymentState = payment.unpaid ? (payment.paid ? 'partial' : 'unpaid') : payment.missing ? 'unmarked' : 'paid';
  if (payment.invalid) return out('review','splitMismatch');
  if (payment.unpaid) return payment.paid ? out('review','partialUnpaid') : out('excluded','unpaid');
  if (payment.missing) result.flags.push('unmarked');
  if (!result.serialNumber) return out('review','missingSerial');
  result.included = true;
  return out('included',null);
}

function onlineIndex(trades, day) {
  const index = new Map();
  for (const item of trades) {
    const number = text(item.orderNo);
    if (!number || /^[-—]+$/.test(number) || !item.time.startsWith(day+' ') ||
        item.description !== '账单租金' || item.amountCents <= 0) continue;
    const key = JSON.stringify([number,item.amountCents]);
    if (!index.has(key)) index.set(key,[]);
    index.get(key).push(item.sourceId);
  }
  return index;
}

function reconcile(job, orders, trades) {
  const index = onlineIndex(trades,job.bizDate);
  const serials = new Map();
  const rows = orders.map(order => {
    const result = classify(order, job);
    if (result.included) {
      const serial = result.serialNumber;
      if (serials.has(serial)) {
        for (const row of [serials.get(serial),result])
          Object.assign(row,{ included:false, state:'review', reason:'serialConflict' });
      } else serials.set(serial,result);
    }
    return result;
  });
  rows.forEach((row,i) => {
    if (!row.included) return;
    const refs = text(orders[i].onlineOrderNumber).split(/[\s,，、;；|/]+/).filter(Boolean);
    row.matchIds = [...new Set(refs.flatMap(n => index.get(JSON.stringify([n,row.amountCents])) || []))].sort();
    if (row.matchIds.length) row.flags.push('overlap');
  });
  return { rows, totals:summarize(rows), digest:digest(rows) };
}

function summarize(rows) {
  const totals = { candidateCount:rows.length, includedCount:0, excludedCount:0, reviewCount:0,
    offlineRentCents:0, overlapCount:0, overlapCents:0, unmarkedCount:0, dateOnlyCount:0,
    reasons:{}, products:Object.fromEntries(names.map(name => [name,{count:0,amountCents:0}])) };
  rows.forEach(row => {
    if (row.flags.includes('dateOnly')) totals.dateOnlyCount++;
    if (!row.included) {
      totals[row.state === 'excluded' ? 'excludedCount' : 'reviewCount']++;
      totals.reasons[row.reason] = (totals.reasons[row.reason] || 0) + 1;
      return;
    }
    if (row.matchIds.length) {
      totals.overlapCount++;
      totals.overlapCents = add(totals.overlapCents,row.amountCents);
    }
    if (row.flags.includes('unmarked')) totals.unmarkedCount++;
    const product = totals.products[row.productName];
    product.count++;
    product.amountCents = add(product.amountCents,row.amountCents);
    totals.includedCount++;
    totals.offlineRentCents = add(totals.offlineRentCents,row.amountCents);
  });
  return totals;
}

module.exports = { names, cents, classify, reconcile, summarize };
