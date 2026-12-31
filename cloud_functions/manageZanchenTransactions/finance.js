const { statuses } = require('./calculations');
const { days, tables, siteId, digest, random, validId, validContent, detailDigest, byId } = require('./financeBinding');
const { reconcilePublished, logs } = require('./overlap');
const { revision } = require('./review');
const amounts = ['platformRentCents','offlineRentCents','paymentCostCents','bigOrderCostCents','actualRentCents'];
const split = ['rentReceivedCents','rentRefundCents','rentReceivedCount','rentRefundCount'];
const metrics = { rentReceivedCents:['trade','received'], rentRefundCents:['trade','refund'], platformRentCents:['trade','rent'], paymentCostCents:['trade','rent'],
  bigOrderCostCents:['bill','bill'], offlineRentCents:['hc','offline'] };
const ok = data => ({success:true,data});
const fail = errMsg => ({success:false,errMsg});
const stale = () => fail('明细快照已失效，请重新查询汇总');
const dayMs = 86400000;

function dayNumber(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day)) return NaN;
  const date = Date.parse(day);
  return Number.isFinite(date) && new Date(date).toISOString().slice(0,10) === day ? date : NaN;
}
function plus(a,b) {
  if (!Number.isSafeInteger(b) || !Number.isSafeInteger(a+b)) throw Error('INVALID_SUMMARY');
  return a+b;
}
function period(label) {
  return { period:label, ...Object.fromEntries(amounts.map(k=>[k,null])),
    ...Object.fromEntries(split.map(k=>[k,null])), coveredDays:0, missingDates:[], partialDates:[], reviewDates:[], coveredUntil:null,
    overlapCount:0, overlapCents:0, unmarkedCount:0, dateOnlyCount:0, unsettledCount:0 };
}
function include(group, date, day) {
  if (!day) { group.missingDates.push(date); return; }
  if (day.pendingReview) group.reviewDates.push(date);
  if (!day.isComplete) group.partialDates.push({date,coveredUntil:day.coveredUntil});
  for (const key of split) {
    // Never present the known portion of a mixed legacy range as the complete breakdown.
    if (!Number.isSafeInteger(day.summary[key])) group[key]=null;
    else if (!group.coveredDays || group[key]!==null) group[key]=plus(group[key] ?? 0,day.summary[key]);
  }
  group.coveredDays++;
  group.coveredUntil = day.coveredUntil;
  for (const key of amounts) group[key] = plus(group[key] ?? 0,day.summary[key]);
  for (const key of ['overlapCount','overlapCents','unmarkedCount','dateOnlyCount'])
    group[key] = plus(group[key],day.sourceChecks.hc.totals[key]);
  group.unsettledCount = plus(group.unsettledCount,day.unsettledCount);
}

async function summary(input,user,transact,clock) {
  const {companyId,start,end,granularity='month'} = input;
  const from = dayNumber(start), to = dayNumber(end);
  if (!(from <= to) || to-from >= 366*dayMs || !['day','month','range'].includes(granularity))
    return fail('请选择有效日期范围，单次最多 366 天');
  // A multi-page scan could otherwise straddle an atomic two-day switch.
  const scope={companyId,siteId};
  const sequence = () => transact(tx=>revision(tx,scope));
  const before = await sequence();
  const rows = await transact.scan(days,{ companyId,siteId },{ start,end });
  const map = new Map();
  for (const day of rows) {
    if (day.status !== 'published' || !validId(day.activeVersion) || map.has(day.bizDate))
      return fail('日汇总版本异常，请复核');
    map.set(day.bizDate,day);
  }
  const resolved=await reconcilePublished(scope,rows,{scan:transact.scan,get:(id,table)=>transact(tx=>tx.get(id,table))});
  for (const day of resolved.days) map.set(day.bizDate,day);
  const calculations=await statuses(transact,companyId,start,end,map);
  if (before!==await sequence()) return fail('查询期间日报版本已更新，请重新查询');
  const review=new Set(calculations.filter(r=>['review','missing'].includes(r.status)).map(r=>r.bizDate));
  const refs = [], groups = new Map(), total = period('合计');
  for (let date=from; date<=to; date+=dayMs) {
    const key = new Date(date).toISOString().slice(0,10);
    const label = granularity === 'day' ? key : granularity === 'month' ? key.slice(0,7) : '合计';
    if (!groups.has(label)) groups.set(label,period(label));
    const day = map.get(key);
    include(groups.get(label),key,day);
    include(total,key,day);
    if (review.has(key) && !day?.pendingReview) {
      groups.get(label).reviewDates.push(key);
      total.reviewDates.push(key);
    }
    if (day) refs.push({bizDate:key,version:day.activeVersion,digests:day.digests,counts:day.counts,
      reviews:resolved.items.filter(r=>r.bizDate===key).map(({orderId,state,fingerprint,revision})=>
        ({orderId,state,fingerprint,revision}))});
  }
  const data = {start,end,granularity,rows:[...groups.values()],total,calculations};
  if (user.exportCompanies?.includes(companyId)) {
    // Check the displayed amount, day coverage and revisions even for summary-only users.
    data.exportKey = digest([
      user.id, siteId, companyId, start, end, granularity, before,
      refs.map(r=>[r.bizDate,r.version]),data.rows,total,
    ]);
  }
  if (input.action==='exportStart' || input.action==='exportFinish') {
    if (!data.exportKey || data.exportKey!==input.exportKey) return stale();
    if (input.withDetails) {
      if (!validId(input.snapshotId)) return stale();
      const snap=await transact(tx=>tx.get(input.snapshotId,logs));
      if (snap?.action!=='financeSnapshot' || snap.actorId!==user.id || snap.companyId!==companyId ||
          snap.siteId!==siteId || snap.start!==start || snap.end!==end || !(snap.expiresAt>clock()) ||
          snap.revision!==before || snap.exportKey!==data.exportKey) return stale();
    }
    return ok({exportKey:data.exportKey});
  }
  if (user.detailCompanies?.includes(companyId)) {
    // Only version references are retained. No amounts or raw records are written to the audit collection.
    const snapshotId = random(16), now = clock(), expiresAt = new Date(now+1800000);
    await transact(tx=>tx.put(snapshotId,{action:'financeSnapshot',actorId:user.id,companyId,siteId,
      start,end,refs,revision:before,...(data.exportKey ? {exportKey:data.exportKey} : {}),createdAt:new Date(now),expiresAt},logs));
    const overlaps=resolved.items.map(({fingerprint,revision,note,...item})=>user.reviewCompanies?.includes(companyId)
      ? {...item,note} : item);
    Object.assign(data,{snapshotId,expiresAt,overlaps});
  }
  return ok(data);
}

function detail(row,source) {
  const {bizDate,amountCents,included,reason} = row;
  if (source === 'hc') {
    const { serialNumber,salesChannel,productName,paymentState,flags,matchIds,orderId } = row;
    return { bizDate,orderId,serialNumber,salesChannel,productName,paymentState,amountCents,included,reason,flags,matchIds };
  }
  const { sourceId,description,orderNo } = row;
  const base = {bizDate,sourceId,description,orderNo,amountCents,included,reason};
  if (source === 'bill') return { ...base, generatedAt:row.generatedAt, category:row.category };
  const { tradeTime,channelType,tradeNo,period,serviceFeeCents,settleStatus } = row;
  return { ...base,tradeTime,channelType,tradeNo,period,serviceFeeCents,settleStatus };
}

async function list(input,user,transact,clock) {
  const { snapshotId, companyId, page=1, pageSize=50, metric } = input;
  if (!user.detailCompanies?.includes(companyId)) return fail('无租金明细权限');
  if (!validId(snapshotId)) return stale();
  if (!Number.isSafeInteger(page) || page<1 || !Number.isSafeInteger(pageSize) || pageSize<1 || pageSize>100 ||
      !Number.isSafeInteger(page*pageSize)) return fail('分页参数无效');
  if ((metric !== undefined && (input.source !== undefined || typeof metric !== 'string' || !Object.hasOwn(metrics,metric))) ||
      (metric === undefined && (typeof input.source !== 'string' || !Object.hasOwn(tables,input.source))))
    return fail('请选择一种明细来源或指标');
  const [source,countKey] = metric ? metrics[metric] : [input.source,input.source];
  const snapshot = await transact(tx=>tx.get(snapshotId,logs));
  if (snapshot?.action !== 'financeSnapshot' || snapshot.actorId !== user.id || snapshot.companyId !== companyId ||
      snapshot.siteId !== siteId || !(snapshot.expiresAt > clock())) return stale();
  if (input.action==='exportPage' && (!snapshot.exportKey || input.exportKey!==snapshot.exportKey)) return stale();
  if (input.period !== undefined && (!['received','refund'].includes(countKey) ||
      typeof input.period !== 'string' || !/^\d{4}-\d{2}(-\d{2})?$/.test(input.period))) return fail('定位期间无效');
  const refs=input.period ? snapshot.refs.filter(r=>r.bizDate.startsWith(input.period)) : snapshot.refs;
  if (refs.some(r=>!Number.isSafeInteger(r.counts[countKey]))) {
    if (!['received','refund'].includes(countKey)) return stale();
    // Old snapshots have no direction counts. Restrict the query to the clicked period first.
    return fail('历史日报未拆分收款和退款，请查看交易流水');
  }
  const total = refs.reduce((n,r)=>plus(n,r.counts[countKey]),0);
  const rows = [];
  let skip = (page-1)*pageSize;
  for (const ref of refs) {
    if (rows.length === pageSize) break;
    const size = ref.counts[countKey];
    if (skip >= size) { skip -= size; continue; }
    const all = await transact.scan(tables[source],{companyId,siteId,bizDate:ref.bizDate,version:ref.version});
    if (all.length !== ref.counts[source] || all.some(row=>!validContent(row)) ||
        detailDigest(all) !== ref.digests[source]) return stale();
    if (source==='hc') for (const row of all) {
      const decision=ref.reviews?.find(item=>item.orderId===row.orderId)?.state;
      if (!decision || decision==='pending') continue;
      row.flags=row.flags.filter(flag=>flag!=='overlap').concat(decision);
      if (decision==='duplicate') {
        row.included=false;
        row.reason='duplicate';
      }
    }
    const selected = (metric ? all.filter(row=>row.included &&
      (countKey!=='received' || row.amountCents>0) && (countKey!=='refund' || row.amountCents<0)) : all).sort(byId);
    if (selected.length !== size) return stale();
    rows.push(...selected.slice(skip,skip+pageSize-rows.length).map(row=>detail(row,source)));
    skip = 0;
  }
  return ok({snapshotId,source,start:snapshot.start,end:snapshot.end,total,page,pageSize,rows});
}

async function finance(input,user,transact,clock) {
  if (!user.financeCompanies?.includes(input.companyId)) return fail('无租金查询权限');
  const exporting = ['exportStart','exportPage','exportFinish'].includes(input.action);
  if (exporting && (!user.exportCompanies?.includes(input.companyId) || typeof input.withDetails!=='boolean' ||
      (input.withDetails && !user.detailCompanies?.includes(input.companyId)) ||
      (input.action==='exportPage' && !input.withDetails))) return fail('无租金导出权限');
  const isList = input.action==='list' || input.action==='exportPage';
  const allowed = isList ? ['snapshotId','source','page','pageSize'] : ['start','end','granularity'];
  if (exporting) allowed.push('exportKey','withDetails','snapshotId');
  else if (isList) allowed.push('metric','period');
  // CloudBase 会附带 userInfo 和 tcbContext。两者都不参与授权或业务筛选。
  const accepted = ['action','companyId','userInfo','tcbContext',...allowed];
  if (Object.keys(input).some(k=>!accepted.includes(k))) return fail('查询条件不支持，三渠道统一合并');
  return isList ? list(input,user,transact,clock) : summary(input,user,transact,clock);
}
module.exports = { finance, dayNumber };
