'use strict';
const { digest, detailDigest } = require('./binding');
const { reconcile } = require('./rentOrders');

// Change this version whenever classification, merchant or rounding rules change.
const RULE_VERSION = 'rent-v2.2';
const fee = /^(支付宝大订单技术服务费(?:扣费|退费)|平台：支付宝技术服务费(?:扣除|退回))(?:\s*-\s*租赁订单(?:续租)?)?$/;
const penalties = ['违约金支付','违约金退款'];
const rent = ['账单租金','账单租金退款',...penalties];
const other = ['补充押金支付','补充押金退款'];
function plus(a,b) {
  if (!Number.isSafeInteger(b) || !Number.isSafeInteger(a+b)) throw Error('HC_OVERFLOW');
  return a+b;
}

function classify(source, input) {
  const {time, ...row} = input;
  const {description,amountCents} = row;
  const at = new Date(time.replace(' ','T')+'+08:00');
  let reason = null;
  if (source === 'trade') {
    row.tradeTime = at;
    row.direction = amountCents < 0 ? 'refund' : 'receipt';
    if (!rent.includes(description) && !other.includes(description)) reason = 'unknownTrade';
    else if (!amountCents || (amountCents < 0) !== description.endsWith('退款')) reason = 'tradeDirection';
    else if (!rent.includes(description)) reason = 'nonRent';
    else if (row.serviceFeeCents && Math.sign(row.serviceFeeCents) === Math.sign(amountCents))
      reason = 'feeDirection';
  } else {
    row.generatedAt = at;
    row.category = fee.exec(description)?.[1] || null;
    if (!row.category) reason = 'unknownBill';
    else if (!amountCents || (amountCents > 0) !== /退费$|退回$/.test(row.category)) reason = 'billDirection';
  }
  return { ...row, included:!reason, reason };
}

function calculate(job, online, snapshot, ruleVersion = RULE_VERSION) {
  const { companyId, siteId, bizDate, rawVersion } = job;
  const hcSnapshotVersion = snapshot.sourceDigest;
  const version = digest([companyId,siteId,bizDate,rawVersion,hcSnapshotVersion,ruleVersion]).slice(0,32);
  const scope = {companyId,siteId,bizDate,version};
  const offline = reconcile(job,snapshot.rows,online.trade);
  const summary = { rentReceivedCents:0, rentRefundCents:0, rentReceivedCount:0, rentRefundCount:0,
    platformRentCents:0, offlineRentCents:offline.totals.offlineRentCents,
    paymentCostCents:0, bigOrderCostCents:0, actualRentCents:0 };
  const issues = [];
  function materialize(source, row) {
    if (row.state === 'review' || (source !== 'hc' && row.reason && row.reason !== 'nonRent')) {
      issues.push({source, id:row.sourceId || row.orderId, reason:row.reason,
        description:row.description || row.productName || '', amountCents:row.amountCents});
    }
    return {...scope, ...row, contentHash:digest(row)};
  }
  const groups = {
    trade:online.trade.map(row=>materialize('trade',classify('trade',row))),
    bill:online.bill.map(row=>materialize('bill',classify('bill',row))),
    hc:offline.rows.map(row=>materialize('hc',row)),
  };
  for (const row of groups.trade) {
    if (!row.included) continue;
    if (row.amountCents > 0) {
      summary.rentReceivedCents=plus(summary.rentReceivedCents,row.amountCents);
      summary.rentReceivedCount++;
    } else {
      summary.rentRefundCents=plus(summary.rentRefundCents,-row.amountCents);
      summary.rentRefundCount++;
    }
    summary.paymentCostCents=plus(summary.paymentCostCents,-row.serviceFeeCents);
  }
  for (const row of groups.bill)
    if (row.included) summary.bigOrderCostCents=plus(summary.bigOrderCostCents,-row.amountCents);
  summary.platformRentCents=plus(summary.rentReceivedCents,-summary.rentRefundCents);
  summary.actualRentCents=plus(plus(plus(summary.platformRentCents,summary.offlineRentCents),
    -summary.paymentCostCents),-summary.bigOrderCostCents);
  const counts = {trade:groups.trade.length, bill:groups.bill.length, hc:groups.hc.length,
    rent:summary.rentReceivedCount+summary.rentRefundCount, received:summary.rentReceivedCount,
    refund:summary.rentRefundCount, offline:offline.totals.includedCount};
  const digests=Object.fromEntries(Object.entries(groups).map(([name,rows])=>[name,detailDigest(rows)]));
  const result = {companyId,siteId,bizDate,rawVersion,hcSnapshotVersion,ruleVersion,calculationId:version,
    counts,digests,summary,unsettledCount:groups.trade.filter(t=>t.settleStatus==='未结算').length,
    sourceChecks:{hc:{version,totals:offline.totals,passes:snapshot.passes,pageCount:snapshot.pageCount}},
    issueCount:issues.length,issues:issues.slice(0,100)};
  return {result,groups};
}
module.exports = { classify, calculate, RULE_VERSION, penalties };
