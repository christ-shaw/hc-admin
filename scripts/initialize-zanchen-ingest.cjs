#!/usr/bin/env node
const { main, index } = require('./initialize-zanchen-schema.cjs');
const { tables } = require('../cloud_functions/zanchenDataIngest/ingest');
const daily = ['companyId','siteId','bizDate','scopeVersion'];
const manifest = {
  [tables.sessions]: [index('delivery', ['companyId','siteId','deliveryId'], true)],
  [tables.batches]: [index('upload_batch', ['uploadId','source','scope','page'], true)],
  [tables.versions]: [index('day_versions', [...daily, '-capturedAt'])],
  [tables.pending]: [index('calc_due', ['status','storedAt'])],
  [tables.days]: [index('source_day', daily, true)],
  [tables.nonces]: [],
};
module.exports = { manifest };
if (require.main === module) main(manifest).catch(e => { console.error(e.message); process.exitCode = 1; });
