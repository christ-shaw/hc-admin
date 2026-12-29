'use strict';
const { calc, siteId, dayId, rawDayId, slot, days, tables, digest, random, validContent, detailDigest } = require('./binding');
const { tables: rawTables, verifyStored } = require('./raw');
const { validateChecks, Rejection, isHex } = require('./protocol');
const { reader, stableRead, scopeFor } = require('./orderReader');
const { compare, describe } = require('./differences');
const { calculate, RULE_VERSION } = require('./rules');
const merchants = ['huizuji','yuntu','zhuoshi','zujile'];
const knownErrors = new Set(['HC_SCOPE','HC_WRONG_SCOPE','HC_UNSTABLE','HC_INVALID_COUNT','HC_OVERFLOW',
  'RAW_INVALID','PREVIOUS_INCOMPLETE','DETAIL_INVALID','STALE_PUBLICATION']);
const retryable = new Set(['HC_UNSTABLE','READ_FAILED','STALE_PUBLICATION']);
const keyOf = row => row.rawVersion.slice(0,32);
const owns = (head, row) => head && head.companyId === row.companyId && head.siteId === siteId &&
  head.bizDate === row.bizDate && head.scopeVersion === 1 && head.rawVersion === row.rawVersion;
const sequence = async (tx,companyId) => (await tx.get(slot(companyId),calc.meta))?.sequence || 0;

async function claim(options, id) {
  const {transact,clock,companies} = options;
  return transact(async tx=>{
    const row = await tx.get(id,calc.pending);
    const now = clock();
    if (!row || !companies.includes(row.companyId) || row.siteId !== siteId || row.scopeVersion !== 1 ||
        !isHex(row.rawVersion) || keyOf(row)!==id || !['pending','retry','running'].includes(row.status) ||
        (row.status !== 'pending' && row.nextAt > now)) return null;
    const head = await tx.get(rawDayId(row),calc.heads);
    if (!owns(head,row)) {
      await tx.put(id,{...row,status:'superseded',updatedAt:new Date(now)},calc.pending);
      return null;
    }
    const previous = await tx.get(dayId(row),days);
    const base = await sequence(tx,row.companyId);
    const work = {...row,status:'running',token:random(16),tries:(row.tries || 0)+1,
      nextAt:now+180000,updatedAt:new Date(now)};
    await tx.put(id,work,calc.pending);
    return {work,previous,base};
  });
}

async function readOnline(options,job) {
  const raw = await options.transact(tx=>tx.get(keyOf(job),rawTables.versions));
  if (!owns(raw,job)) throw Error('RAW_INVALID');
  validateChecks(job.bizDate,raw.checks,raw.manifestDigest);
  const online = {trade:[],bill:[]};
  const hash = await verifyStored(options,raw,(source,row)=>online[source].push(row));
  if (hash !== job.rawVersion) throw Error('RAW_INVALID');
  return online;
}

async function stage(transact, result, groups) {
  const {companyId,siteId,bizDate,calculationId:version}=result;
  for (const [source,rows] of Object.entries(groups)) {
    const table=tables[source];
    for (let i=0;i<rows.length;i+=10) {
      await transact(async tx=>{
        for (const row of rows.slice(i,i+10)) {
          const id=digest([companyId,siteId,bizDate,version,row.sourceId ?? row.orderId]).slice(0,32);
          const old=await tx.get(id,table);
          if (!old) await tx.put(id,row,table);
          else if (!validContent(old) || old.contentHash!==row.contentHash || old.version!==version)
            throw Error('DETAIL_INVALID');
        }
      });
    }
    const saved=await transact.scan(table,{companyId,siteId,bizDate,version});
    if (saved.length!==rows.length || !saved.every(validContent) || detailDigest(saved)!==result.digests[source])
      throw Error('DETAIL_INVALID');
  }
}

async function build(options,run) {
  const {transact,envId,scopes,db,open=reader,ruleVersion=RULE_VERSION}=options;
  const {work,previous}=run;
  const end=Date.parse(work.bizDate+'T00:00:00+08:00')+86400000;
  if (!Number.isFinite(end) || end>options.clock()) throw Error('RAW_INVALID');
  const job={...work,cutoff:new Date(end)};
  const filter=scopeFor(job,envId,scopes);
  if (!filter?.salesChannel || digest(filter.salesChannel)!==digest(merchants)) throw Error('HC_SCOPE');
  const online=await readOnline(options,job);
  const snapshot=await stableRead(open(db,job,filter),job,filter);
  const {result,groups}=calculate(job,online,snapshot,ruleVersion);
  const candidate={job,previous,groups,ruleVersion};
  const blocked=await compare(transact,[candidate]);
  const differences=describe(candidate.changes);
  await stage(transact,result,groups);
  return {result,differences,reason:result.issueCount ? 'CLASSIFICATION' : blocked ? 'SOURCE_CHANGED' : null};
}

async function finish(options,run,outcome) {
  const {transact,clock}=options;
  const {work,previous,base}=run;
  const id=keyOf(work), dayKey=dayId(work);
  return transact(async tx=>{
    const live=await tx.get(id,calc.pending);
    if (live?.status!=='running' || live.token!==work.token) return 'stale';
    const head=await tx.get(rawDayId(work),calc.heads);
    const now=clock(), updatedAt=new Date(now);
    if (!owns(head,work)) {
      await tx.put(id,{...live,status:'superseded',updatedAt},calc.pending);
      return 'superseded';
    }
    const active=await tx.get(dayKey,days);
    const cursor=await sequence(tx,work.companyId);
    const stale=cursor!==base || (active?.sequence || 0)!==(previous?.sequence || 0) ||
      active?.activeVersion!==previous?.activeVersion || live.nextAt<=now;
    const {result,differences,reason}=stale ? {reason:'STALE_PUBLICATION'} : outcome;
    const retry=retryable.has(reason) && (stale || work.tries<4);
    const status=retry ? 'retry' : reason ? 'review' : 'published';
    const {companyId,bizDate,rawVersion,scopeVersion,storedAt,tries}=work;
    const record={companyId,siteId,bizDate,rawVersion,scopeVersion,storedAt,tries,updatedAt,status,runId:work.token,
      reason:reason || null,requestedBy:work.requestedBy || null,ruleVersion:options.ruleVersion || RULE_VERSION,
      nextAt:retry ? now+(stale ? 10000 : [60000,300000,900000][tries-1]) : null,
      calculationId:result?.calculationId || null,issueCount:result?.issueCount || 0,
      differenceCount:differences?.count || 0};
    if (result) {
      const version=result.calculationId;
      const existing=await tx.get(version,calc.versions);
      if (existing && (existing.rawVersion!==rawVersion || existing.hcSnapshotVersion!==result.hcSnapshotVersion ||
        existing.ruleVersion!==result.ruleVersion || digest(existing.digests)!==digest(result.digests) ||
        digest(existing.summary)!==digest(result.summary))) throw Error('DETAIL_INVALID');
      if (!existing) await tx.put(version,{...result,createdAt:updatedAt,baseVersion:active?.activeVersion || null,
        reason,differences,requestedBy:record.requestedBy},calc.versions);
      if (!reason && active?.activeVersion !== version) {
        const {issues, ...published}=result;
        await tx.put(dayKey,{...published,activeVersion:version,status:'published',isComplete:true,
          coveredUntil:new Date(Date.parse(bizDate+'T00:00:00+08:00')+86400000),
          sequence:(active?.sequence || 0)+1,lastSuccessAt:updatedAt},days);
        await tx.put(slot(companyId),{companyId,siteId,sequence:cursor+1},calc.meta);
      }
    }
    await tx.put(id,record,calc.pending);
    await tx.put(work.token,{...record,action:'financeCalculation',createdAt:updatedAt,
      previousVersion:active?.activeVersion || null,differences:differences || null},'zanchen_finance_logs');
    return status;
  });
}

async function processOne(options, id) {
  const config={clock:Date.now,...options};
  const run=await claim(config,id);
  if (!run) return 'skipped';
  try {
    return await finish(config,run,await build(config,run));
  } catch (e) {
    const reason=e instanceof Rejection ? 'RAW_INVALID' : knownErrors.has(e.message) ? e.message : 'READ_FAILED';
    return finish(config,run,{reason});
  }
}

module.exports={ processOne, merchants };
