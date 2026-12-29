const { generateKeyPairSync, sign, randomBytes } = require('node:crypto');
const { memory } = require('./zanchenTestStore.cjs');
const { tables } = require('../cloud_functions/zanchenDataIngest/ingest');
const { hash } = require('../cloud_functions/zanchenDataIngest/protocol');
const { clients, path, handle } = require('../cloud_functions/zanchenDataIngest/http');
const now = Date.parse('2026-12-23T00:00:00.000Z');
function fixture() {
  const { transact } = memory();
  const store = {
    transact, get: (id, table) => transact(tx => tx.get(id, table)),
    readBatches: ids => transact(tx => Promise.all(ids.map(id => tx.get(id, tables.batches)))),
  };
  const keys = ['demo','other','sibling','disabled'].map(() =>
    generateKeyPairSync('ec', { namedCurve: 'P-256' }));
  const config = keys.map(({ publicKey }, i) => ({
    clientId: 'test-' + i, siteId: 'hongchenggzj.zlf.xyzulin.top', companyId: i === 1 ? 'other' : 'demo',
    enabled: i !== 3, scopeVersion: 1, publicKey: publicKey.export({ type:'spki', format:'der' }).toString('base64'),
  }));
  const allowed = clients(JSON.stringify(config));
  function signed(body, i = 0, timestamp = now) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    const client = config[i].clientId;
    const nonce = randomBytes(16).toString('hex');
    const message = Buffer.from(['POST',path,client,timestamp,nonce,hash(raw)].join('\n'));
    const signature = sign('sha256', message, { key: keys[i].privateKey, dsaEncoding: 'ieee-p1363' });
    return { httpMethod:'POST', path, body:raw, headers: { 'x-client-id': client,
      'x-timestamp': String(timestamp), 'x-nonce': nonce, 'x-signature': signature.toString('base64') } };
  }
  const request = async event => JSON.parse((await handle(event, store, allowed, () => now)).body);
  const send = (...args) => request(signed(...args));
  const rows = table => transact.scan(table, {});
  return { send, request, signed, store, rows, config };
}
module.exports = { fixture, now };
