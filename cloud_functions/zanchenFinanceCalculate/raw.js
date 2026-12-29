'use strict';
const { createHash } = require('node:crypto');
const { hash, check, descending, batchSource, validateRecords } = require('./protocol');
const tables = {
  sessions: 'zanchen_ingest_sessions', batches: 'zanchen_ingest_batches',
  versions: 'zanchen_raw_versions', pending: 'zanchen_calc_pending',
  days: 'zanchen_raw_days', nonces: 'zanchen_ingest_nonces',
};
const id = (...parts) => hash(JSON.stringify(parts)).slice(0, 32);
const pageId = (uploadId, source, page) => id(uploadId, source, page);
// Batches are write-once. Re-read outside the short commit transaction with bounded memory.
async function verifyStored(store, session, collect) {
  const { uploadId, companyId, siteId, bizDate, scopeVersion } = session;
  const fingerprint = createHash('sha256').update(JSON.stringify([companyId,siteId,bizDate,scopeVersion]));
  const tradeIds = new Set();
  for (const c of session.checks) {
    let chain = '', count = 0, net = 0, prev;
    fingerprint.update('\n' + c.source);
    for (let start = 1; start <= c.pages; start += 10) {
      const size = Math.min(10, c.pages - start + 1);
      const keys = Array.from({ length: size }, (_, i) => pageId(uploadId, c.source, start + i));
      const pages = await store.readBatches(keys);
      for (let i = 0; i < size; i++) {
        const b = pages[i];
        check(b && b.uploadId === uploadId && b.page === start + i &&
          batchSource(b.source, b.scope) === c.source, 'MISSING_BATCH');
        const { rows } = validateRecords(bizDate, c.source, JSON.parse(b.recordsJson), b.digest);
        chain = hash(chain + b.digest);
        for (const row of rows) {
          check(descending(prev, row.sourceId), 'DUPLICATE_OR_ORDER');
          prev = row.sourceId;
          if (c.source !== 'bill') {
            check(!tradeIds.has(prev), 'DUPLICATE_OR_ORDER');
            tradeIds.add(prev);
          }
          count++;
          net += row.amountCents;
          check(Number.isSafeInteger(net), 'INVALID_RECORD');
          if (collect) collect(b.source, row);
          fingerprint.update('\n' + JSON.stringify(row));
        }
      }
    }
    check(chain === c.digest && count === c.count && net === c.netCents, 'PROOF_MISMATCH');
  }
  return fingerprint.digest('hex');
}

module.exports = { tables, id, pageId, verifyStored };
