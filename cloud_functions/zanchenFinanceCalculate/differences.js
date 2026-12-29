const { tables, days, dayId, validContent, detailDigest, digest } = require('./binding');
const { penalties } = require('./rules');
const idOf = row => row.sourceId ?? row.orderId;
const scope = ({companyId,siteId}) => ({companyId,siteId});

function critical(row, source, moving=false) {
  if (source==='hc') return digest([row.productName,row.amountCents,row.included,row.reason,row.serialNumber,row.salesChannel || '']);
  const {settleStatus,version,cutoff,capturedAt,contentHash,jobId,attemptId,...fields} = row;
  if (moving) {
    delete fields.bizDate;
    delete fields.tradeTime;
    delete fields.generatedAt;
  }
  return digest(fields);
}

const tracked = ['amountCents','serviceFeeCents','channelType','orderNo','tradeNo','description','period',
  'tradeTime','generatedAt','feeRate','productName','salesChannel','included','reason','serialNumber'];
function changedFields(before,after) {
  if (!before || !after) return [];
  return tracked.filter(k=>k==='tradeTime' || k==='generatedAt'
    ? Number(before[k] || 0)!==Number(after[k] || 0) : before[k]!==after[k]);
}

function cancellation(before,after) {
  return before.included && after.cancelled && !after.included && after.reason==='cancelled' &&
    ['serialNumber','salesChannel','amountCents','productName'].every(k=>before[k]===after[k]);
}

// Only the inclusion decision may change when replaying a v2.1 penalty under v2.2.
function penaltyReclassified(candidate, before, after) {
  const { previous, job, ruleVersion } = candidate;
  if (previous.ruleVersion !== 'rent-v2.1' || ruleVersion !== 'rent-v2.2' ||
      !job.rawVersion || job.rawVersion !== previous.rawVersion ||
      !penalties.includes(before.description) || before.included !== false ||
      before.reason !== 'nonRent' || after.included !== true || after.reason !== null) return false;
  return validContent({...before, included:true, reason:null, contentHash:after.contentHash});
}

// Compare within a source's ID namespace. A move must account for exactly one old and one new row.
async function compare(transact, candidates) {
  const dates = new Set(candidates.map(c=>c.job.bizDate));
  const versions = new Map();
  const scopeFields = scope(candidates[0].job);
  let blocked = false;
  for (const c of candidates) {
    c.changes = [];
    c.metadataChanges = 0;
  }
  for (const [source,table] of Object.entries(tables)) {
    const old = new Map(), next = new Map();
    function add(c,reason,before,after,blocking=false) {
      if (blocking) blocked=true;
      c.changes.push({source,reason,id:idOf(before || after),from:before?.bizDate || null,to:after?.bizDate || null,
        before:before?.amountCents ?? null,after:after?.amountCents ?? null,
        fields:changedFields(before,after),
        beforeHash:before?.contentHash || null,afterHash:after?.contentHash || null});
    }
    for (const c of candidates) {
      const {previous,job,groups} = c;
      if (previous) {
        const records = await transact.scan(table,{...scopeFields,bizDate:job.bizDate,version:previous.activeVersion});
        if (!records.every(validContent) || detailDigest(records)!==previous.digests[source])
          throw Error('PREVIOUS_INCOMPLETE');
        for (const row of records) {
          if (old.has(idOf(row))) throw Error('PREVIOUS_INCOMPLETE');
          old.set(idOf(row),{row,c});
        }
      }
      for (const row of groups[source]) {
        const other = next.get(idOf(row));
        if (other) {
          add(c,'duplicate',other.row,row,true);
          add(other.c,'duplicate',other.row,row,true);
        } else next.set(idOf(row),{row,c});
      }
    }
    // Rows belonging to abandoned versions must never become evidence of a move.
    const ids = [...next.keys()], external = new Set();
    for (let i=0;i<ids.length;i+=50) {
      const rows = await transact.scan(table,scopeFields,{key:source==='hc'?'orderId':'sourceId',ids:ids.slice(i,i+50)});
      for (const row of rows) {
        if (dates.has(row.bizDate)) continue;
        if (!versions.has(row.bizDate)) {
          const day = await transact(tx=>tx.get(dayId(row),days));
          versions.set(row.bizDate,day?.activeVersion);
        }
        if (versions.get(row.bizDate)!==row.version) continue;
        const target = next.get(idOf(row));
        external.add(idOf(row));
        add(target.c,'moved',row,target.row,true);
      }
    }
    for (const [id,{row:before,c}] of old) {
      const target = next.get(id), after = target?.row;
      if (!after) add(c,'missing',before,null,true);
      else if (target.c!==c) {
        const changed = critical(before,source,true)!==critical(after,source,true);
        for (const member of [c,target.c]) {
          add(member,'moved',before,after);
          if (changed) add(member,'changed',before,after,true);
        }
      } else if (before.contentHash!==after.contentHash) {
        const newlyCovered = source==='hc' && before.reason==='late' && +c.job.cutoff>+c.previous.coveredUntil &&
          ['amountCents','productName','serialNumber','salesChannel'].every(k=>before[k]===after[k]);
        if (newlyCovered || critical(before,source)===critical(after,source)) c.metadataChanges++;
        else if (source==='trade' && penaltyReclassified(c,before,after)) add(c,'changed',before,after);
        else if (source==='hc' && cancellation(before,after)) add(c,'cancelled',before,after,!c.job.correction);
        else add(c,'changed',before,after,true);
      }
    }
    for (const [id,{row,c}] of next) {
      if (c.previous && !old.has(id) && !external.has(id)) add(c,'added',null,row);
    }
  }
  return blocked;
}

function describe(changes) {
  const counts = {};
  changes.sort((a,b)=>a.source.localeCompare(b.source) || a.id.localeCompare(b.id) || a.reason.localeCompare(b.reason));
  for (const {source,reason} of changes) {
    const row = counts[source] ||= {};
    row[reason] = (row[reason] || 0)+1;
  }
  const movedDates=[...new Set(changes.filter(r=>r.reason==='moved').flatMap(r=>[r.from,r.to]))].sort();
  return {count:changes.length,counts,movedDates,digest:digest(changes),sample:changes.slice(0,100)};
}
module.exports = {compare,describe};
