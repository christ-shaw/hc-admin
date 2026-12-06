import { cents, statementAmount } from './reconcile.js';

const PURCHASE = '二手物品买入';
const ADJUSTMENTS = '其他调整';

export function summarizeBill(bill) {
  const totals = {};
  let income = 0, expense = 0;
  for (const [category,rows] of Object.entries(bill.bills)) {
    totals[category] = 0;
    for (const row of rows) {
      const amount = statementAmount(category,row);
      totals[category] += amount;
      if (amount > 0) income += amount;
      else expense += amount;
    }
  }
  return {totals,income,expense};
}

// Each bill row settles once. Product fees and adjustments below explain that amount.
export function buildMovement(days, before, balance) {
  const orders = new Map();
  const summaries = days.map(({day, billError, bill}) => {
    const summary = {day, billError, totals:null, income:null, expense:null,
      recharge:0, rechargeFee:0, shipping:0, unmatchedShipping:0};
    if (!bill) return summary;
    return {...summary,...summarizeBill(bill)};
  });
  for (const {day, bill} of days) {
    for (const row of bill?.bills[PURCHASE] ?? []) {
      const id = row.订单号 || row.订单编号;
      if (!id) throw Error('买入明细缺少订单号');
      if (!orders.has(id)) orders.set(id, {id, items:[], shipping:[], net:0});
      const order = orders.get(id);
      const net = cents(row.合计);
      order.net += net;
      order.items.push({day, time:row['付款/退款时间'], purchaseDate:row.下单时间 || row.创建时间 || row.成交时间 || '',
        type:row.交易类型, name:row.物品名称, product:row.物品编号, imei:row.IMEI,
        price:cents(row.物品金额 || '0'), service:cents(row.交易服务费 || '0'), net});
    }
  }
  const unmatched = [];
  for (const [i,{bill}] of days.entries()) {
    const summary = summaries[i];
    for (const row of bill?.bills[ADJUSTMENTS] ?? []) {
      const amount = cents(row['实收/实扣金额'] || '0');
      if (row.费用类型 === '充值') summary.recharge += amount;
      if (row.费用类型 === '充值手续费' || row.费用类型 === '充值服务费') summary.rechargeFee += amount;
      if (row.费用类型 !== '买家订单发货服务费') continue;
      summary.shipping += amount;
      const id = row.订单号 || row.订单编号 || row.费用说明?.match(/订单(?:编号|号)\s*[:：]\s*([\w-]+)/u)?.[1] || '';
      const fee = {id, time:row.账户调整时间, amount};
      const order = orders.get(id);
      if (order) { order.shipping.push(fee); order.net += amount; }
      else { unmatched.push(fee); summary.unmatchedShipping += amount; }
    }
  }
  const yesterday = days[0].day;
  const todayKey = days[1]?.day;
  const purchased = [...orders.values()].map(order => {
    const items = order.items.filter(item => item.type === '交易' && (item.day===yesterday || item.day===todayKey) && item.purchaseDate.startsWith(yesterday));
    return {order,items};
  }).filter(entry => entry.items.length);
  const yesterdayPurchases = {
    orders:purchased.length,
    units:purchased.reduce((sum,{items}) => sum + new Set(items.map(r=>r.product || r.imei).filter(Boolean)).size,0),
    lateDebits:purchased.reduce((sum,{items,order}) => sum +
      items.filter(r=>r.day===todayKey && r.net<0).reduce((n,r)=>n+r.net,0) +
      order.shipping.filter(s=>s.time.startsWith(todayKey) && s.amount<0).reduce((n,s)=>n+s.amount,0),0),
    unknown:[...orders.values()].filter(o=>o.items.some(i=>i.type==='交易' && !i.purchaseDate)).length,
  };
  const stable = Boolean(before && balance && ['买家资金','卖家资金','总资金'].every(k=>before.amounts[k]===balance.amounts[k]));
  const today = summaries[1];
  return {source:'transactionBill',days:summaries,orders:[...orders.values()],unmatched,stable,yesterdayPurchases,
    totalClose:stable && today?.totals ? cents(balance.amounts.总资金) - today.income - today.expense : null};
}
