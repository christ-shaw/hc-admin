'use strict';
const { createHash } = require('node:crypto');
const hash = data => createHash('sha256').update(data).digest('hex');
const sources = ['34', '1', '26', 'bill'];
const isHex = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const integer = Number.isSafeInteger;
class Rejection extends Error {}
function check(ok, code = 'BAD_REQUEST') {
  if (!ok) throw new Rejection(code);
}
function exact(obj, keys) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k)));
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  }
  return value;
}
const manifestDigest = (bizDate, checks) =>
  hash(JSON.stringify(canonical({ protocolVersion: 2, scopeVersion: 1, bizDate, checks })));

function validateChecks(bizDate, checks, digest) {
  check(Array.isArray(checks) && checks.length === 4, 'INVALID_PROOF');
  checks.forEach((c, i) => {
    exact(c, ['source','sourceCount','sourceNetCents','pageCount','emptyConfirmed','excludedCount',
      'excludedNetCents','count','netCents','pages','digest']);
    const { sourceCount: total, sourceNetCents: sum, pageCount, emptyConfirmed, excludedCount: out,
      excludedNetCents: excluded, count, netCents: net, pages } = c;
    check(c.source === sources[i] && [total,sum,pageCount,out,excluded,count,net,pages].every(integer) &&
      count >= 0 && out >= 0 && total <= 10000 && total === count + out && sum === net + excluded &&
      (out > 0 || excluded === 0) && (count > 0 || net === 0) &&
      emptyConfirmed === (total === 0) && pageCount >= Math.ceil(total / 100) &&
      pageCount <= Math.min(100, total) && pages >= Math.ceil(count / 50) &&
      pages <= Math.min(1000, count) && (pages ? isHex(c.digest) : c.digest === ''), 'INVALID_PROOF');
  });
  check(manifestDigest(bizDate, checks) === digest, 'MANIFEST_MISMATCH');
}

function validateBegin(body, now) {
  exact(body, ['action','protocolVersion','scopeVersion','deliveryId','bizDate','capturedAt','manifestDigest','checks']);
  check(body.protocolVersion === 2 && body.scopeVersion === 1, 'UNSUPPORTED_VERSION');
  const { bizDate, capturedAt } = body;
  check(typeof bizDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(bizDate) &&
    Number.isFinite(Date.parse(bizDate)) && new Date(bizDate).toISOString().slice(0, 10) === bizDate, 'INVALID_DATE');
  const end = Date.parse(bizDate) + 16 * 3600000; // Midnight of the next day in UTC+8.
  check(typeof capturedAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(capturedAt) &&
    Date.parse(capturedAt) >= end && Date.parse(capturedAt) <= now + 300000 && end <= now &&
    new Date(capturedAt).toISOString() === capturedAt, 'INVALID_DATE');
  validateChecks(bizDate, body.checks, body.manifestDigest);
}

const common = ['sourceId','time','amountCents','orderNo','description'];
const fields = {
  bill: [...common,'accountType'],
  trade: [...common,'tradeNo','period','serviceFeeCents','feeRate','settleStatus','channelType'],
};
const text = (v, limit) => typeof v === 'string' && v.length <= limit && !/[\uD800-\uDFFF]/u.test(v);
const descending = (prev, id) => !prev || id.length < prev.length || (id.length === prev.length && id < prev);
function batchSource(source, scope) {
  if (source === 'bill' && scope === 'platform') return 'bill';
  check(source === 'trade' && sources.slice(0, 3).includes(scope), 'INVALID_SCOPE');
  return scope;
}
function validateRecords(bizDate, key, records, digest) {
  const bill = key === 'bill';
  const keys = fields[bill ? 'bill' : 'trade'];
  check(Array.isArray(records) && records.length >= 1 && records.length <= 50, 'BATCH_SIZE');
  let previous;
  const rows = records.map(r => {
    exact(r, keys);
    check(text(r.sourceId, 24) && /^[1-9][0-9]*$/.test(r.sourceId) && integer(r.amountCents) &&
      text(r.description, 80) && r.description.trim() && text(r.orderNo, 180), 'INVALID_RECORD');
    check(text(r.time, 19) && r.time.startsWith(bizDate + ' ') &&
      /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(r.time.slice(11)), 'INVALID_DATE');
    if (bill) {
      check(r.accountType === '平台账户' && r.description.includes('技术服务费'), 'INVALID_SCOPE');
    } else {
      check(r.channelType === key, 'INVALID_SCOPE');
      check(text(r.tradeNo,120) && text(r.period,40) && integer(r.serviceFeeCents) &&
        text(r.feeRate,32) && text(r.settleStatus,40), 'INVALID_RECORD');
    }
    check(descending(previous, r.sourceId), 'DUPLICATE_OR_ORDER');
    previous = r.sourceId;
    // Keep field order identical to the collector even after storage or JSON key reordering.
    return Object.fromEntries(keys.map(k => [k, r[k]]));
  });
  const json = JSON.stringify(rows);
  check(Buffer.byteLength(json) <= 80000, 'BATCH_SIZE');
  check(hash(json) === digest, 'DIGEST_MISMATCH');
  return { rows, json };
}

module.exports = { hash, isHex, check, exact, Rejection, sources, descending, manifestDigest,
  validateChecks, validateBegin, batchSource, validateRecords };
