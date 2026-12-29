'use strict';
const { createHash } = require('node:crypto');
const tables = Object.freeze({
  inbox: 'rrzu_finance_inbox',
  days: 'rrzu_finance_days',
  details: 'rrzu_finance_details',
});
// Same canonical ordering as cloud/rrzu/jobs.js. Database field order is not stable.
function digest(value) {
  const body = JSON.stringify(value, (_, v) =>
    !v || typeof v !== 'object' || Array.isArray(v)
      ? v
      : Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        ),
  );
  return createHash('sha256').update(body).digest('hex');
}
const key = (...v) => digest(v).slice(0, 32);
const headId = (merchant, day) => key(merchant, day, 'day');
const validDay = (d) =>
  typeof d === 'string' &&
  /^20\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
function check(ok, reason = 'INVALID_SOURCE') {
  if (!ok) throw Object.assign(new Error(reason), { reason });
}
function add(x, y) {
  check(Number.isSafeInteger(x) && Number.isSafeInteger(y) && Number.isSafeInteger(x + y), 'AMOUNT');
  return x + y;
}
module.exports = { tables, digest, key, headId, validDay, check, add };
