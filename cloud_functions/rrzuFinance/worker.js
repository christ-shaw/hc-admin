'use strict';
const { randomUUID } = require('node:crypto');
const { tables: T, key, headId, check, readBatch, checkHead, digest, validDay } = require('./contract');
const { rule, calculate } = require('./rules');
const pageSize = 20;
const scopeKey = ({ companyId, merchant }, day) => key('rrzu', companyId, merchant, day);
const versionKey = (scope, day, version) => key(scopeKey(scope, day), version);
const detailKey = (scope, day, version, source, page) => key(versionKey(scope, day, version), source, page);
const retryMs = [60000, 300000, 900000];
const leaseMs = 180000;
async function claim(store, scope, day, clock) {
  const id = headId(scope.merchant, day);
  return store.transaction(async (tx) => {
    const row = await tx.get(T.inbox, id);
    const now = clock();
    if (
      !row ||
      row.merchant !== scope.merchant ||
      row.day !== day ||
      !validDay(day) ||
      !['running', 'pending', 'retry'].includes(row.status) ||
      !Number.isSafeInteger(row.nextAt) ||
      row.nextAt > now
    )
      return null;
    const failures = row.failures + (row.status === 'running' ? 1 : 0);
    if (failures > retryMs.length) {
      const { owner, nextAt, ...rest } = row;
      await tx.put(T.inbox, id, { ...rest, status: 'review', reason: 'TIMEOUT', failures, updatedAt: now });
      return null;
    }
    const job = {
      ...row,
      owner: randomUUID(),
      status: 'running',
      failures,
      nextAt: now + leaseMs,
      updatedAt: now,
    };
    await tx.put(T.inbox, id, job);
    return job;
  });
}
async function owned(tx, job, now) {
  const current = await tx.get(T.inbox, headId(job.merchant, job.day));
  check(
    current?.status === 'running' &&
      current.owner === job.owner &&
      current.generation === job.generation &&
      current.digest === job.digest &&
      current.nextAt > now,
    'STALE',
  );
}
async function storeDetails(store, scope, job, result, clock) {
  const { day } = job;
  for (const source of ['ledger', 'bill']) {
    const rows = result[source];
    for (let i = 0; i < rows.length; i += pageSize) {
      check(clock() < job.nextAt, 'STALE');
      const page = 1 + i / pageSize;
      const id = detailKey(scope, day, result.version, source, page);
      const data = {
        merchant: scope.merchant,
        companyId: scope.companyId,
        day,
        version: result.version,
        source,
        page,
        rows: rows.slice(i, i + pageSize),
      };
      const hash = digest(data);
      const existing = await store.get(T.details, id);
      if (!existing) await store.put(T.details, id, { ...data, hash });
      const saved = existing || (await store.get(T.details, id));
      check(saved?.hash === hash && digest(saved) === digest({ ...data, hash }), 'DETAIL_MISMATCH');
    }
  }
}
// Reserve a merchant's ledger ID only for its original day, even across retries.
// Snapshot IDs are deliberately not reserved: another day may reference the same bill.
async function reserve(store, job, rows, clock) {
  for (let i = 0; i < rows.length; i += 10) {
    await store.transaction(async (tx) => {
      await owned(tx, job, clock());
      const pending = [];
      for (const row of rows.slice(i, i + 10)) {
        const id = key('rrzu', job.merchant, row.id);
        const prev = await tx.get(T.ids, id);
        if (prev)
          check(
            prev.day === job.day && prev.merchant === job.merchant && prev.sourceId === row.id,
            'CROSS_DAY',
          );
        else pending.push([id, { merchant: job.merchant, day: job.day, sourceId: row.id }]);
      }
      for (const [id, value] of pending) await tx.put(T.ids, id, value);
    });
  }
}
async function finish(store, scope, job, batch, result, clock) {
  const { merchant, day } = job;
  const id = headId(merchant, day);
  const dayKey = scopeKey(scope, day);
  const versionId = versionKey(scope, day, result.version);
  return store.transaction(async (tx) => {
    await owned(tx, job, clock());
    const current = await tx.get(T.source, id);
    checkHead(current, job, clock());
    check(digest(current) === digest(batch.head), 'CHANGED');
    const old = await tx.get(T.days, dayKey);
    const prior = await tx.get(T.versions, versionId);
    const issues = [...result.issues];
    if (old && old.ledgerHash !== result.ledgerHash) issues.push('CHANGED');
    if (old && old.finishedAt > job.finishedAt) issues.push('STALE_SOURCE');
    const now = clock();
    const record = {
      merchant,
      companyId: scope.companyId,
      day,
      version: result.version,
      rule,
      ledgerHash: result.ledgerHash,
      summary: result.summary,
      issues,
      finishedAt: job.finishedAt,
      sourceDigest: job.digest,
      generation: job.generation,
      verified: job.chunks,
      createdAt: now,
    };
    check(now < job.nextAt, 'STALE');
    if (!prior) await tx.put(T.versions, versionId, record);
    else
      check(
        digest(prior.summary) === digest(record.summary) && prior.ledgerHash === record.ledgerHash,
        'CHANGED',
      );
    if (!issues.length && old?.version !== result.version) await tx.put(T.days, dayKey, record);
    const { owner, nextAt, ...receipt } = job;
    const status = issues.length ? 'review' : 'published';
    await tx.put(T.inbox, id, {
      ...receipt,
      status,
      companyId: scope.companyId,
      version: result.version,
      rule,
      issues,
      reason: issues[0] || null,
      updatedAt: now,
    });
    return status;
  });
}
async function processDay(store, scope, day, clock = Date.now) {
  const job = await claim(store, scope, day, clock);
  if (!job) return 'skipped';
  try {
    const batch = await readBatch(store, job, clock());
    const result = calculate(batch);
    await storeDetails(store, scope, job, result, clock);
    const old = await store.get(T.days, scopeKey(scope, day));
    if (!result.issues.length && (!old || old.ledgerHash === result.ledgerHash)) {
      try {
        await reserve(store, job, result.ledger, clock);
      } catch (e) {
        if (e.reason !== 'CROSS_DAY') throw e;
        result.issues.push(e.reason);
      }
    }
    return await finish(store, scope, job, batch, result, clock);
  } catch (e) {
    if (e.reason === 'STALE') return 'stale';
    return store.transaction(async (tx) => {
      const now = clock();
      try {
        await owned(tx, job, now);
      } catch (err) {
        if (err.reason === 'STALE') return 'stale';
        throw err;
      }
      const { owner, nextAt, version, issues, ...receipt } = job;
      const retry = !e.reason && job.failures < retryMs.length;
      const status = retry ? 'retry' : 'review';
      await tx.put(T.inbox, headId(job.merchant, day), {
        ...receipt,
        status,
        updatedAt: now,
        reason: e.reason || 'STORAGE',
        failures: job.failures + 1,
        ...(retry ? { nextAt: now + retryMs[job.failures] } : {}),
      });
      return status;
    });
  }
}
async function runTimer(store, scopes, clock = Date.now) {
  const start = clock();
  let processed = 0;
  for (const scope of scopes) {
    const rows = await store.due(scope.merchant, start);
    for (const row of rows) {
      if (processed >= 10 || clock() - start >= 65000) return processed;
      await processDay(store, scope, row.day, clock);
      processed++;
    }
  }
  return processed;
}
module.exports = { processDay, runTimer, pageSize, scopeKey, versionKey, detailKey };
