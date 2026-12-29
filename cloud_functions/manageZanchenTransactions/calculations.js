'use strict';
const {siteId,calc,rawDayId,dayId,days,random,validId}=require('./financeBinding');

async function statuses(transact,companyId,start,end,active) {
  const scope={companyId,siteId,scopeVersion:1};
  const [heads,pending]=await Promise.all([calc.heads,calc.pending].map(table=>
    transact.scan(table,scope,{start,end})));
  const work=new Map(pending.map(row=>[row.rawVersion,row]));
  return heads.sort((a,b)=>a.bizDate.localeCompare(b.bizDate)).map(head=>{
    const row=work.get(head.rawVersion);
    const day=active.get(head.bizDate);
    if (row && row.bizDate!==head.bizDate) throw Error('INVALID_CALCULATION');
    return {bizDate:head.bizDate,rawVersion:head.rawVersion,status:row?.status || 'missing',
      reason:row?.reason || null,ruleVersion:row?.ruleVersion,calculationId:row?.calculationId,
      activeVersion:day?.activeVersion,updatedAt:row?.updatedAt,issueCount:row?.issueCount || 0,
      differenceCount:row?.differenceCount || 0};
  });
}

const fail=errMsg=>({success:false,errMsg});
const ok=data=>({success:true,data});
async function calculations(input,user,transact,clock) {
  const {action,companyId,bizDate,rawVersion}=input;
  const date=typeof bizDate==='string' ? Date.parse(bizDate) : NaN;
  if (!user.financeCompanies?.includes(companyId) || !user.financeV2Companies?.includes(companyId) ||
      !Number.isFinite(date) || new Date(date).toISOString().slice(0,10)!==bizDate ||
      date+16*3600000>clock()) return fail('无公司权限或账日未结束');
  const scope={companyId,siteId,bizDate};
  if (action==='recalculate') {
    if (!user.calculateCompanies?.includes(companyId)) return fail('无租金重算权限');
    if (typeof rawVersion!=='string' || !/^[0-9a-f]{64}$/.test(rawVersion) ||
        Object.keys(input).some(k=>!['action','companyId','bizDate','rawVersion','userInfo','tcbContext'].includes(k)))
      return fail('请使用当前原始版本发起重算');
    return transact(async tx=>{
      const head=await tx.get(rawDayId(scope),calc.heads);
      if (head?.rawVersion!==rawVersion || head.companyId!==companyId || head.siteId!==siteId ||
          head.scopeVersion!==1 || head.bizDate!==bizDate) return fail('原始版本已变化，请刷新报表');
      const key=rawVersion.slice(0,32);
      const current=await tx.get(key,calc.pending);
      if (current && (current.rawVersion!==rawVersion || current.companyId!==companyId ||
        current.siteId!==siteId || current.bizDate!==bizDate)) return fail('核算版本异常');
      if (current && ['pending','running'].includes(current.status)) return ok({queued:false});
      const version=await tx.get(key,'zanchen_raw_versions');
      if (version?.rawVersion!==rawVersion || version.bizDate!==bizDate || version.companyId!==companyId ||
          version.siteId!==siteId || version.scopeVersion!==1) return fail('原始版本缺失，无法重算');
      const updatedAt=new Date(clock());
      await tx.put(key,{...scope,scopeVersion:1,rawVersion,storedAt:version.storedAt,
        requestedBy:user.id,updatedAt,status:'pending'},calc.pending);
      await tx.put(random(16),{...scope,action:'requestRecalculation',actorId:user.id,rawVersion,
        createdAt:updatedAt},'zanchen_finance_logs');
      return ok({queued:true});
    });
  }
  if (!user.detailCompanies?.includes(companyId)) return fail('无核算明细权限');
  const history=await transact.scan(calc.versions,scope);
  const active=await transact(tx=>tx.get(dayId(scope),days));
  const versions=history.sort((a,b)=>+b.createdAt-+a.createdAt).map(row=>({
    calculationId:row.calculationId,rawVersion:row.rawVersion,hcSnapshotVersion:row.hcSnapshotVersion,
    ruleVersion:row.ruleVersion,createdAt:row.createdAt,reason:row.reason,
    active:row.calculationId===active?.activeVersion,issueCount:row.issueCount,
    actualRentCents:row.issueCount ? null : row.summary.actualRentCents,
  }));
  const selected=input.calculationId || versions[0]?.calculationId;
  if (!selected) return ok({versions});
  if (!validId(selected) || !versions.some(v=>v.calculationId===selected)) return fail('核算版本不存在');
  const row=await transact(tx=>tx.get(selected,calc.versions));
  if (row?.companyId!==companyId || row.siteId!==siteId || row.bizDate!==bizDate)
    return fail('无核算明细权限');
  // An identical input may later be compared with a different published baseline.
  const current=await transact(tx=>tx.get(row.rawVersion.slice(0,32),calc.pending));
  const last=current?.calculationId===selected && validId(current.runId)
    ? await transact(tx=>tx.get(current.runId,'zanchen_finance_logs')) : null;
  const latest=last?.action==='financeCalculation' && last.companyId===companyId &&
    last.siteId===siteId && last.bizDate===bizDate && last.calculationId===selected;
  const issues=row.issues;
  const differences=latest ? last.differences : row.differences;
  const baseVersion=latest ? last.previousVersion : row.baseVersion;
  if (latest) versions.find(v=>v.calculationId===selected).reason=last.reason;
  return ok({versions,selected,baseVersion,issues,differences:{count:differences.count,
    sample:differences.sample.map(({source,id,reason,fields,before,after})=>({source,id,reason,fields,before,after}))}});
}
module.exports={statuses,calculations};
