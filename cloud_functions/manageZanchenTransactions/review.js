'use strict';
const { calc, days, siteId, dayId, rawDayId, slot, validId, random } = require('./financeBinding');
const { logs, decisionId, revisionId } = require('./overlap');

const fail = errMsg => ({success:false,errMsg});
const stale = () => fail('账单或核对结果已更新，请重新查询汇总后再操作');
const fields = ['action','companyId','snapshotId','bizDate','orderId','decision','note','userInfo','tcbContext'];

// The publication counter belongs to the calculation worker. Keep the review
// counter separate so a manual change cannot invalidate a running publication.
async function revision(tx,scope) {
  const publication = await tx.get(slot(scope.companyId),calc.meta);
  const review = await tx.get(revisionId(scope),logs);
  return [publication?.sequence || 0,review?.revision || 0].join('/');
}

async function review(input,user,transact,clock) {
  const {companyId,snapshotId,bizDate,orderId,decision}=input;
  if (!user.reviewCompanies?.includes(companyId) || !user.detailCompanies?.includes(companyId))
    return fail('无重复收款核对权限');
  const note=typeof input.note==='string' ? input.note.trim() : '';
  if (Object.keys(input).some(k=>!fields.includes(k)) || !validId(snapshotId) ||
      typeof bizDate!=='string' || typeof orderId!=='string' || !orderId ||
      !['duplicate','independent','reset'].includes(decision) || !note || note.length>200)
    return fail('请选择有效的核对操作并填写核对依据（最多 200 字）');
  const scope={companyId,siteId};
  return transact(async tx=>{
    const snapshot=await tx.get(snapshotId,logs);
    if (snapshot?.action!=='financeSnapshot' || snapshot.actorId!==user.id ||
        snapshot.companyId!==companyId || snapshot.siteId!==siteId || !(snapshot.expiresAt>clock()) ||
        snapshot.revision!==await revision(tx,scope)) return stale();
    const ref=snapshot.refs.find(r=>r.bizDate===bizDate);
    const item=ref?.reviews?.find(r=>r.orderId===orderId);
    if (!item || item.state==='refunded') return fail('请选择尚需核对的线下订单');
    if (decision==='reset' ? !['duplicate','independent'].includes(item.state) : item.state!=='pending')
      return fail('核对状态不允许此操作，请刷新后重试');
    const day=await tx.get(dayId({...scope,bizDate}),days);
    const head=await tx.get(rawDayId({...scope,bizDate}),calc.heads);
    if (!day?.isComplete || day.pendingReview || day.status!=='published' || day.activeVersion!==ref.version ||
        head?.rawVersion!==day.rawVersion || !head?.rawVersion) return stale();
    const job=await tx.get(head.rawVersion.slice(0,32),calc.pending);
    if (job?.status!=='published' || job.calculationId!==ref.version) return stale();
    const id=decisionId(scope,bizDate,orderId);
    const previous=await tx.get(id,logs);
    if ((previous?.revision || 0)!==item.revision) return stale();
    const createdAt=new Date(clock());
    const row={...scope,bizDate,orderId,version:ref.version,fingerprint:item.fingerprint,
      revision:item.revision+1,actorId:user.id,decision,note,createdAt};
    await tx.put(id,{...row,action:'rentOverlap'},logs);
    await tx.put(random(16),{...row,action:'rentOverlapAudit',previous:item.state},logs);
    const next=Number(snapshot.revision.split('/')[1])+1;
    await tx.put(revisionId(scope),{...scope,action:'rentReviewRevision',revision:next,createdAt},logs);
    return {success:true,data:{decision,revision:row.revision}};
  });
}
module.exports={review,revision};
