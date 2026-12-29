'use strict';
const { check, add, cents, digest } = require('./contract');
const rule = 'rrzu-ledger-v2';
const fields = [
  'inflow',
  'refund',
  'settled',
  'share',
  'returned',
  'netShare',
  'beforeCoupon',
  'coupon',
  'net',
  'ledgerCount',
  'billCount',
  'orderCount',
  'excludedCount',
  'noPeriod',
];
const blank = () => Object.fromEntries(fields.map((k) => [k, 0]));
const accounts = new Set(['直付通租金', '网商银行账户', '租金账户']);
const types = new Map([
  ['账单租金结算', ['inflow', 1]],
  ['订单退款,扣回租金', ['refund', -1]],
  ['平台分账', ['share', -1]],
  ['订单退款,退回分账', ['returned', 1]],
  ['租金券结算', ['coupon', 1]],
]);
const other = new Set(['押金', '押金支付', '押金退款', '提现', '充值', '转账', '账户划转']);
function classify(row) {
  const text = String(row.body ?? '')
    .replace(/\s+/g, '')
    .replace(/，/g, ',')
    .replace(/(?:[,;；]?(?:网商流水号[:：]?(?:无|[A-Za-z0-9_-]+)|网商订单号[:：]?[A-Za-z0-9_-]+))+$/, '');
  if (other.has(text)) return 'excluded';
  if (!accounts.has(row.type)) return 'account';
  const pair = types.get(text);
  if (!pair) return 'unknown';
  return Math.sign(row.moneyCents) === pair[1] ? pair[0] : 'direction';
}
function summarize(s) {
  s.settled = add(s.inflow, -s.refund);
  s.netShare = add(s.share, -s.returned);
  s.beforeCoupon = add(s.settled, -s.netShare);
  s.net = add(s.beforeCoupon, s.coupon);
  return s;
}
function billView(r) {
  const unsigned = (v) => {
    const n = cents(v);
    check(n >= 0, 'AMOUNT');
    return n;
  };
  return {
    id: r.id,
    order: r.order_id,
    period: r.p_num,
    billed: unsigned(r.bill_money),
    paid: unsigned(r.pay_money),
    remaining: unsigned(r.remain_money),
    refunded: unsigned(r.has_refund),
    settlement: /\d/.test(String(r.acc_rental ?? '')) ? unsigned(r.acc_rental) : null,
    payStatus: String(r.pay_status ?? ''),
    refundStatus: String(r.refund_status_text ?? r.refund_status ?? ''),
    paidAt: String(r.pay_at ?? ''),
    settledAt: String(r.acc_rental_at ?? ''),
  };
}
const sorted = (rows) => [...rows].sort((a, b) => (a.id === b.id ? 0 : a.id < b.id ? -1 : 1));
function calculate({ ledger, bills, head }) {
  const summary = blank(),
    issues = new Set(),
    links = new Map(),
    groups = new Map();
  const bill = sorted(bills.map(billView));
  const billOrders = new Set(bill.map((b) => b.order));
  for (const b of bill) {
    const k = JSON.stringify([b.order, b.period]);
    if (!links.has(k)) links.set(k, []);
    links.get(k).push(b.id);
  }
  summary.orderCount = head.orders.length;
  summary.ledgerCount = ledger.length;
  summary.billCount = bill.length;
  if (head.phase === 'review') issues.add('association');
  let signed = 0;
  const rows = sorted(
    ledger.map((r) => {
      const kind = classify(r),
        problem = [];
      const matched = r.periodKey ? links.get(JSON.stringify([r.order_no, r.periodKey])) || [] : [];
      const row = {
        id: r.id,
        order: r.order_no,
        period: r.periodKey,
        createdAt: r.created_at,
        actualAt: r.actual_account_at ?? null,
        account: r.type,
        description: r.body,
        tradeNo: r.trade_no ?? null,
        amount: r.moneyCents,
        kind,
        billId: matched.length === 1 ? matched[0] : null,
        problem,
      };
      check(
        typeof r.type === 'string' && typeof r.body === 'string' && r.body.length <= 2048,
        'INVALID_SOURCE',
      );
      if (!r.periodKey) summary.noPeriod++;
      if (kind === 'excluded') {
        summary.excludedCount++;
        return row;
      }
      if (['unknown', 'account', 'direction'].includes(kind)) problem.push(kind);
      else {
        summary[kind] = add(summary[kind], Math.abs(row.amount));
        signed = add(signed, row.amount);
      }
      if (!r.order_no || !billOrders.has(r.order_no) || (r.periodKey && matched.length !== 1))
        problem.push('association');
      if (['share', 'inflow', 'refund', 'returned'].includes(kind)) {
        const group = JSON.stringify([
          r.order_no,
          r.periodKey,
          kind === 'refund' || kind === 'returned',
          r.from_log_id || r.trade_no || null,
        ]);
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(row);
      }
      return row;
    }),
  );
  for (const group of groups.values()) {
    const n = (kind) => group.filter((r) => r.kind === kind).length;
    // Multiple events without a unique source key must not be matched just by amount.
    const adjustments = n('refund') || n('returned');
    const ambiguous = adjustments
      ? n('refund') !== 1 || n('returned') !== 1
      : n('inflow') !== 1 || n('share') > 1 || (!group[0].period && n('share') !== 1);
    if (ambiguous) for (const r of group) r.problem.push('pair');
  }
  for (const row of rows) for (const issue of row.problem) issues.add(issue);
  check(summarize(summary).net === signed, 'AMOUNT');
  const ledgerHash = digest(sorted(ledger));
  const version = digest([rule, head.merchant, head.day, ledgerHash, digest(sorted(bills))]);
  return { summary, ledger: rows, bill, version, ledgerHash, issues: [...issues] };
}
module.exports = { rule, blank, fields, calculate, classify };
