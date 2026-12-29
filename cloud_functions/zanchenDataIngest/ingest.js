'use strict';
const { tables, id, pageId, verifyStored } = require('./raw');
const { isHex, check, exact, sources, validateChecks, validateBegin,
  batchSource, validateRecords } = require('./protocol');

function deliveryKey(owner, deliveryId) {
  check(typeof deliveryId === 'string' && /^[A-Za-z0-9_-]{16,96}$/.test(deliveryId));
  return id(owner.companyId, owner.siteId, deliveryId);
}
function authorize(row, owner) {
  check(row && row.clientId === owner.clientId && row.companyId === owner.companyId &&
    row.siteId === owner.siteId, 'NOT_FOUND');
  return row;
}
function status(row) {
  return { uploadId: row.uploadId, deliveryId: row.deliveryId, manifestDigest: row.manifestDigest,
    status: row.receipt ? 'stored' : 'receiving', receipt: row.receipt,
    progress: row.checks.map((c, i) => ({
      source: c.source, confirmedThrough: row.confirmed[i], pages: c.pages,
      missingFrom: row.confirmed[i] < c.pages ? row.confirmed[i] + 1 : null,
    })) };
}

async function begin(store, owner, body, now) {
  validateBegin(body, now);
  const { deliveryId, bizDate, capturedAt, manifestDigest, checks } = body;
  const uploadId = deliveryKey(owner, deliveryId);
  return store.transact(async tx => {
    const old = await tx.get(uploadId, tables.sessions);
    if (old) {
      authorize(old, owner);
      check(old.deliveryId === deliveryId && old.bizDate === bizDate && old.capturedAt === capturedAt &&
        old.manifestDigest === manifestDigest, 'DELIVERY_CONFLICT');
      return status(old);
    }
    const row = { ...owner, deliveryId, uploadId, bizDate, capturedAt, manifestDigest, checks,
      protocolVersion: 2, scopeVersion: 1, createdAt: now, confirmed: [0,0,0,0], receipt: null };
    await tx.put(uploadId, row, tables.sessions);
    return status(row);
  });
}

async function upload(store, owner, body) {
  exact(body, ['action','uploadId','source','scope','page','records','digest']);
  const { uploadId, source, scope, page, digest } = body;
  const key = batchSource(source, scope);
  const i = sources.indexOf(key);
  check(Number.isInteger(page) && page >= 1 && isHex(digest));
  const batchId = pageId(uploadId, key, page);
  return store.transact(async tx => {
    const row = authorize(await tx.get(uploadId, tables.sessions), owner);
    check(page <= row.checks[i].pages && page <= row.confirmed[i] + 1, 'PAGE_OUT_OF_SEQUENCE');
    const { json } = validateRecords(row.bizDate, key, body.records, digest);
    const ack = { uploadId, source, scope, page, digest };
    const prior = await tx.get(batchId, tables.batches);
    if (prior) {
      check(page <= row.confirmed[i] && prior.digest === digest && prior.recordsJson === json, 'BATCH_CONFLICT');
      return ack;
    }
    check(!row.receipt && page === row.confirmed[i] + 1, 'BATCH_CONFLICT');
    await tx.put(batchId, { ...ack, recordsJson: json }, tables.batches);
    row.confirmed[i] = page;
    await tx.put(uploadId, row, tables.sessions);
    return ack;
  });
}

async function complete(store, owner, body, clock) {
  exact(body, ['action','uploadId','manifestDigest','checks']);
  const { uploadId, manifestDigest, checks } = body;
  const session = authorize(await store.get(uploadId, tables.sessions), owner);
  check(session.manifestDigest === manifestDigest, 'MANIFEST_MISMATCH');
  validateChecks(session.bizDate, checks, manifestDigest);
  if (session.receipt) return session.receipt;
  check(checks.every((c, i) => c.pages === session.confirmed[i]), 'MISSING_BATCH');
  const rawVersion = await verifyStored(store, session);
  const { companyId, siteId, bizDate, scopeVersion, capturedAt, deliveryId } = session;
  const dayId = id(companyId, siteId, bizDate, scopeVersion);
  const versionId = rawVersion.slice(0, 32);
  return store.transact(async tx => {
    const row = authorize(await tx.get(uploadId, tables.sessions), owner);
    if (row.receipt) return row.receipt;
    validateChecks(row.bizDate, row.checks, manifestDigest);
    check(row.manifestDigest === manifestDigest && checks.every((c, i) => c.pages === row.confirmed[i]),
      'MANIFEST_MISMATCH');
    const existing = await tx.get(versionId, tables.versions);
    const latest = await tx.get(dayId, tables.days);
    const storedAt = new Date(clock()).toISOString();
    const scope = { companyId, siteId, bizDate, scopeVersion, rawVersion };
    const differs = Boolean(latest && latest.rawVersion !== rawVersion);
    const late = Boolean(latest && capturedAt <= latest.capturedAt);
    if (!existing) {
      const version = { ...scope, uploadId, capturedAt, storedAt, manifestDigest, checks };
      await tx.put(versionId, version, tables.versions);
      await tx.put(versionId, { ...scope, status: 'pending', storedAt }, tables.pending);
    } else {
      check(existing.rawVersion === rawVersion, 'VERSION_CONFLICT');
    }
    // Source freshness only. No changes to a financial publication pointer or prior pending state.
    // A -> B -> A is a fresh head change even though A already has immutable evidence.
    if (!late && differs && existing) {
      await tx.put(versionId, { ...scope, status:'pending', storedAt }, tables.pending);
    }
    if (!late) await tx.put(dayId, { ...scope, capturedAt, uploadId }, tables.days);
    row.receipt = { status: 'stored', uploadId, deliveryId, rawVersion, bizDate, storedAt,
      counts: Object.fromEntries(checks.map(c => [c.source, c.count])),
      reused: Boolean(existing), differs, late };
    await tx.put(uploadId, row, tables.sessions);
    return row.receipt;
  });
}

async function ingest(store, owner, body, clock) {
  check(body && typeof body.action === 'string');
  if (body.action === 'beginUpload') return begin(store, owner, body, clock());
  if (body.action === 'getUploadStatus') {
    const byDelivery = Object.hasOwn(body, 'deliveryId');
    exact(body, ['action', byDelivery ? 'deliveryId' : 'uploadId']);
    const key = byDelivery ? deliveryKey(owner, body.deliveryId) : body.uploadId;
    check(typeof key === 'string' && /^[a-f0-9]{32}$/.test(key));
    return status(authorize(await store.get(key, tables.sessions), owner));
  }
  check(typeof body.uploadId === 'string' && /^[a-f0-9]{32}$/.test(body.uploadId));
  if (body.action === 'uploadBatch') return upload(store, owner, body);
  if (body.action === 'completeUpload') return complete(store, owner, body, clock);
  check(false);
}
module.exports = { ingest, tables, pageId };
