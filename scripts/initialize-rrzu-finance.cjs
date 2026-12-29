#!/usr/bin/env node
const { main, index } = require('./initialize-zanchen-schema.cjs');
const { tables: T } = require('../cloud_functions/rrzuFinance/contract');
const manifest = {
  [T.inbox]: [index('rr_due', ['merchant', 'nextAt']), index('rr_offer', ['merchant', 'day'], true)],
  [T.days]: [index('rr_day', ['merchant', 'day'], true)],
  [T.versions]: [index('rr_version', ['merchant', 'day', 'version'], true)],
  [T.ids]: [index('rr_ledger_id', ['merchant', 'sourceId'], true)],
  [T.details]: [index('rr_page', ['merchant', 'day', 'version', 'source', 'page'], true)],
};
module.exports = { manifest };
if (require.main === module)
  main(manifest).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
