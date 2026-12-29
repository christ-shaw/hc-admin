'use strict';
// Shared read model. Never change the immutable source rows or the cash flow on the refund date.
const { digest } = require('./financeBinding');
const logs = 'zanchen_finance_logs';
const hc = 'zanchen_finance_hc_snapshots', trades = 'zanchen_finance_transactions';
const days = 'zanchen_finance_days';
const decisionId = (scope, date, order) =>
  digest(['rentOverlap', scope.companyId, scope.siteId, date, order]).slice(0,32);
const revisionId = scope => digest(['rentReviewRevision',scope.companyId,scope.siteId]).slice(0,32);

function verify(ok) {
  if (!ok) throw Object.assign(Error('STALE'), {reason:'STALE'});
}
function valid(row) {
  const { companyId, siteId, bizDate, version, jobId, attemptId, readAt, capturedAt, cutoff, contentHash, ...body } = row;
  return digest(body) === contentHash;
}
function verifiedGroup(day, rows, source) {
  const key = source === 'hc' ? 'orderId' : 'sourceId';
  const pairs = rows.map(r => [r[key],r.contentHash]).sort(([a],[b])=>a<b?-1:a>b?1:0);
  verify(rows.length === day.counts[source] && new Set(pairs.map(p=>p[0])).size === rows.length &&
    rows.every(r=>r.bizDate===day.bizDate && r.version===day.activeVersion && valid(r)) &&
    digest(pairs)===day.digests[source]);
}
async function lookup(reader, scope, table, key, values) {
  const ids = [...new Set(values)], rows = [];
  for (let n=0; n<ids.length; n+=20) {
    const batch = ids.slice(n,n+20);
    const found = await reader.scan(table,scope,{key,ids:batch});
    verify(found.every(r=>r.companyId===scope.companyId && r.siteId===scope.siteId && batch.includes(r[key])));
    rows.push(...found);
  }
  return rows;
}
const usable = s => typeof s==='string' && !!s.trim() && !/^[-—]+$/.test(s.trim());
const samePayment = (a,b) => a.tradeNo===b.tradeNo && a.orderNo===b.orderNo &&
  a.channelType===b.channelType && a.period===b.period;

// A payment reference can be reused for several instalments. Only a unique receipt
// with the exact order, channel and period may consume a refund.
function evidence(receipt, history) {
  const {sourceId,orderNo,tradeNo,channelType,period,amountCents,bizDate} = receipt;
  const related = history.filter(t=>samePayment(t,receipt));
  const credits = related.filter(t=>t.description==='账单租金' && t.amountCents>0);
  const refunds = related.filter(t=>t.description==='账单租金退款' && t.amountCents<0)
    .sort((a,b)=>a.sourceId.localeCompare(b.sourceId));
  const refunded = refunds.reduce((sum,r)=>sum-r.amountCents,0);
  const ambiguous = !usable(tradeNo) || !usable(orderNo) || !usable(period) || !usable(channelType) ||
    credits.length!==1 || credits[0].sourceId!==sourceId || credits[0].bizDate!==bizDate ||
    !Number.isSafeInteger(refunded) || refunded>amountCents ||
    !Number.isFinite(+receipt.tradeTime) ||
    refunds.some(r=>r.bizDate<bizDate || !Number.isFinite(+r.tradeTime) || +r.tradeTime < +receipt.tradeTime) ||
    new Set(refunds.map(r=>r.sourceId)).size!==refunds.length;
  return {sourceId,orderNo,tradeNo,channelType,period,amountCents,tradeTime:receipt.tradeTime,
    refunds:refunds.map(r=>({sourceId:r.sourceId,bizDate:r.bizDate,amountCents:-r.amountCents})),
    remainingCents:ambiguous ? null : amountCents-refunded};
}

async function resolve(scope,day,row,receipts,history,reader) {
  const {bizDate,orderId,serialNumber,amountCents}=row;
  const matches=row.matchIds.map(id=>{
    const t=receipts.get(id);
    verify(t?.included && t.description==='账单租金' && t.amountCents===amountCents && amountCents>0);
    return evidence(t,history);
  });
  verify(matches.length>0);
  const open=matches.filter(m=>m.remainingCents!==0);
  // Count each offline order once. Ambiguous links retain the original warning.
  const riskCents=open.length===1 ? open[0].remainingCents ?? amountCents : open.length ? amountCents : 0;
  const fingerprint=digest([day.activeVersion,row.contentHash,matches]);
  const id=decisionId(scope,bizDate,orderId);
  const saved=await reader.get(id,logs);
  if (saved) verify(saved.action==='rentOverlap' && saved.companyId===scope.companyId &&
    saved.siteId===scope.siteId && saved.bizDate===bizDate && saved.orderId===orderId &&
    ['duplicate','independent','reset'].includes(saved.decision) && Number.isSafeInteger(saved.revision));
  const applied=riskCents>0 && saved?.fingerprint===fingerprint && saved.decision!=='reset';
  const state=!riskCents?'refunded':applied?saved.decision:'pending';
  return {bizDate,orderId,serialNumber,amountCents,matches,riskCents,fingerprint,state,
    revision:saved?.revision || 0,note:applied?saved.note:null};
}

function apply(day, items, rows) {
  const original=day.sourceChecks.hc.totals;
  const totals={...original,products:{...original.products},reasons:{...original.reasons}};
  verify(items.length===totals.overlapCount &&
    items.reduce((sum,item)=>sum+item.amountCents,0)===totals.overlapCents &&
    day.summary.offlineRentCents===totals.offlineRentCents);
  totals.overlapCount=0;
  totals.overlapCents=0;
  let excluded=0;
  for (const [index,item] of items.entries()) {
    if (item.state==='pending') {
      totals.overlapCount++;
      totals.overlapCents+=item.riskCents;
    }
    if (item.state==='duplicate') {
      const row=rows[index];
      const product=totals.products[row.productName];
      if (product) totals.products[row.productName]={
        count:product.count-1,amountCents:product.amountCents-item.amountCents
      };
      if (row.flags.includes('unmarked')) totals.unmarkedCount--;
      totals.reasons.duplicate=(totals.reasons.duplicate || 0)+1;
      excluded+=item.amountCents;
      totals.includedCount--;
      totals.excludedCount++;
    }
  }
  verify(totals.includedCount>=0 && totals.offlineRentCents>=excluded);
  totals.offlineRentCents-=excluded;
  const summary={...day.summary,offlineRentCents:totals.offlineRentCents,
    actualRentCents:day.summary.actualRentCents-excluded};
  return {...day, summary, counts:{...day.counts,offline:totals.includedCount},
    sourceChecks:{...day.sourceChecks,hc:{...day.sourceChecks.hc,totals}}};
}

async function reconcilePublished(scope, published, reader) {
  const targets=published.filter(d=>d.sourceChecks?.hc?.totals?.overlapCount>0);
  if (!targets.length) return {days:published,items:[]};
  const versions=targets.map(d=>d.activeVersion);
  const [offline,online]=await Promise.all([hc,trades].map(table=>lookup(reader,scope,table,'version',versions)));
  const candidates=[],numbers=[];
  for (const day of targets) {
    verify(day.status==='published' && day.sourceChecks.hc.version===day.activeVersion);
    const local=offline.filter(r=>r.version===day.activeVersion);
    const payments=online.filter(r=>r.version===day.activeVersion);
    verifiedGroup(day,local,'hc');
    verifiedGroup(day,payments,'trade');
    const receipts=new Map(payments.map(t=>[t.sourceId,t]));
    const rows=local.filter(r=>r.included && r.flags.includes('overlap'));
    for (const r of rows) for (const id of r.matchIds) {
      const no=receipts.get(id)?.tradeNo;
      if (usable(no)) numbers.push(no);
    }
    candidates.push({day,rows,receipts});
  }
  // No report date filter here: tomorrow's or next month's refund can clear today's alert.
  const history=await lookup(reader,scope,trades,'tradeNo',numbers);
  const heads=await lookup(reader,scope,days,'bizDate',history.map(t=>t.bizDate));
  const active=new Map(heads.filter(d=>d.status==='published').map(d=>[d.bizDate,d.activeVersion]));
  verify(active.size===heads.length);
  const current=history.filter(t=>active.get(t.bizDate)===t.version && t.included);
  verify(current.every(valid));
  const items=[],updated=new Map();
  for (const {day,rows,receipts} of candidates) {
    const resolved=await Promise.all(rows.map(row=>resolve(scope,day,row,receipts,current,reader)));
    items.push(...resolved);
    updated.set(day.bizDate,apply(day,resolved,rows));
  }
  return {days:published.map(d=>updated.get(d.bizDate) || d),items};
}
module.exports={reconcilePublished,decisionId,revisionId,logs,evidence};
