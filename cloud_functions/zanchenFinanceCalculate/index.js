'use strict';
const cloud = require('wx-server-sdk');
const { storage: transactions, siteId, calc } = require('./binding');
const { storage } = require('./storage');
const { processOne } = require('./worker');

cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const db = cloud.database();
const transact = transactions(db);
const {readBatches} = storage(db);

// The timer is a bounded consumer of persisted HC work only. Ignore all caller-supplied arguments.
exports.main = async () => {
  if (process.env.TRIGGER_SRC !== 'timer') return {success:false};
  try {
    const envId=process.env.TCB_ENV || process.env.SCF_NAMESPACE || process.env.CLOUDBASE_ENV_ID;
    const companies=JSON.parse(process.env.ZANCHEN_FINANCE_V2_COMPANIES || '[]');
    const scopes=JSON.parse(process.env.ZANCHEN_ORDER_SCOPES || '[]');
    if (!Array.isArray(companies) || !companies.every(x=>typeof x==='string' && /^[\w-]{1,80}$/.test(x)))
      return {success:false};
    const start=Date.now();
    let processed=0;
    for (const companyId of companies) {
      for (const status of ['running','retry','pending']) {
        const where={companyId,siteId,scopeVersion:1,status};
        const order=status==='pending' ? 'storedAt' : 'nextAt';
        if (status!=='pending') where.nextAt=db.command.lte(start);
        const {data}=await db.collection(calc.pending).where(where).orderBy(order,'asc').field({_id:true}).limit(5).get();
        for (const row of data) {
          if (Date.now()-start>60000 || processed>=10) return {success:true,processed};
          await processOne({db,transact,readBatches,companies,scopes,envId},row._id);
          processed++;
        }
      }
    }
    return {success:true,processed};
  } catch {
    console.error('ZANCHEN_CALCULATION_UNAVAILABLE');
    return {success:false};
  }
};
