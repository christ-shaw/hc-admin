#!/usr/bin/env node
const {main,index}=require('./initialize-zanchen-schema.cjs');
const {calc}=require('../cloud_functions/manageZanchenTransactions/financeBinding');
const scope=['companyId','siteId','scopeVersion'];
const manifest={
  [calc.versions]:[index('finance_history',['companyId','siteId','bizDate','-createdAt'])],
  [calc.meta]:[index('finance_company',['companyId','siteId'],true)],
  [calc.pending]:[
    index('finance_queue',[...scope,'status','storedAt']),
    index('finance_recovery',[...scope,'status','nextAt']),
    index('finance_range',[...scope,'bizDate']),
  ],
};
module.exports={manifest};
if (require.main===module) main(manifest).catch(e=>{console.error(e.message);process.exitCode=1;});
