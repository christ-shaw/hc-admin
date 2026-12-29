'use strict';
const { createPublicKey, verify } = require('node:crypto');
const { hash, check, Rejection } = require('./protocol');
const { tables, ingest } = require('./ingest');

const path = '/api/integrations/zanchen/ingest';
const skew = 300000;
function clients(config) {
  const list = JSON.parse(config || '[]');
  const allowed = new Map();
  const keys = new Set();
  if (!Array.isArray(list)) throw Error('Invalid configuration');
  for (const item of list) {
    const { clientId, companyId, siteId, scopeVersion, publicKey, enabled } = item;
    if (enabled !== true) continue;
    if (typeof clientId !== 'string' || !/^[\w-]{1,64}$/.test(clientId) ||
        typeof companyId !== 'string' || !/^[\w.-]{1,96}$/.test(companyId) ||
        siteId !== 'hongchenggzj.zlf.xyzulin.top' || scopeVersion !== 1 ||
        allowed.has(clientId) || keys.has(publicKey)) throw Error('Invalid authorization');
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1' ||
        key.export({ format: 'der', type: 'spki' }).toString('base64') !== publicKey) throw Error('Invalid public key');
    keys.add(publicKey);
    allowed.set(clientId, { key, owner: { clientId, companyId, siteId } });
  }
  return allowed;
}

async function authenticate(event, store, allowed, clock) {
  check(event?.httpMethod === 'POST' && event.path === path &&
    !Object.keys(event.queryStringParameters || {}).length && typeof event.body === 'string');
  check(Buffer.byteLength(event.body) <= (event.isBase64Encoded ? 131072 : 98304), 'REQUEST_SIZE');
  const raw = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
  check(raw.length <= 98304, 'REQUEST_SIZE');
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([k,v]) => [k.toLowerCase(),v]));
  const { 'x-client-id': client, 'x-timestamp': stamp, 'x-nonce': nonce, 'x-signature': signature } = headers;
  const auth = allowed.get(client);
  check(auth && [stamp,nonce,signature].every(v => typeof v === 'string') &&
    /^\d{13}$/.test(stamp) && Math.abs(clock() - Number(stamp)) <= skew &&
    /^[a-f0-9]{32}$/.test(nonce) && /^[A-Za-z0-9+/]{86}==$/.test(signature), 'UNAUTHORIZED');
  const signed = ['POST', path, client, stamp, nonce, hash(raw)].join('\n');
  check(verify('sha256', Buffer.from(signed), { key: auth.key, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64')), 'UNAUTHORIZED');
  const key = hash(client + ':' + nonce.slice(0, 1)).slice(0, 32);
  await store.transact(async tx => {
    const slot = await tx.get(key, tables.nonces);
    const now = clock();
    check(Math.abs(now - Number(stamp)) <= skew, 'UNAUTHORIZED');
    const entries = (slot?.entries || []).filter(e => e.until >= now);
    check(!entries.some(e => e.nonce === nonce), 'REPLAY');
    check(entries.length < 512, 'RATE_LIMIT');
    entries.push({ nonce, until: Number(stamp) + skew });
    await tx.put(key, { entries }, tables.nonces);
  });
  let body;
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); }
  catch { check(false); }
  return { owner: auth.owner, body };
}

const codes = { UNAVAILABLE: 503, UNAUTHORIZED: 403, REPLAY: 403, NOT_FOUND: 404,
  RATE_LIMIT: 429, DELIVERY_CONFLICT: 409, BATCH_CONFLICT: 409, MISSING_BATCH: 409,
  PAGE_OUT_OF_SEQUENCE: 409, VERSION_CONFLICT: 409, REQUEST_SIZE: 413 };
function response(payload) {
  return { statusCode: payload.success ? 200 : codes[payload.code] || 400,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    isBase64Encoded: false, body: JSON.stringify(payload) };
}
async function handle(event, store, allowed, clock = Date.now) {
  try {
    const { owner, body } = await authenticate(event, store, allowed, clock);
    return response({ success: true, data: await ingest(store, owner, body, clock) });
  } catch (e) {
    return response({ success: false, code: e instanceof Rejection ? e.message : 'UNAVAILABLE' });
  }
}
module.exports = { path, clients, handle };
