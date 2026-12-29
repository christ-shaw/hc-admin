const { hash } = require('./binding');
const { names } = require('./rentOrders');

function scopeFor(job, envId, config) {
  if (typeof envId !== 'string' || !envId || !Array.isArray(config)) return null;
  const local = config.filter(x => x?.envId === envId);
  const matches = local.filter(x => x.companyId === job.companyId && x.siteId === job.siteId);
  if (matches.length !== 1) return null;
  const rule = matches[0];
  if (rule.mode === 'exclusive') return local.length === 1 ? {} : null;
  if (rule.mode === 'merchants') {
    // Bind each approved HC merchant code to exactly one company/site in this environment.
    const seen = new Set();
    for (const entry of local) {
      if (entry.mode !== 'merchants' || !Array.isArray(entry.salesChannels) || !entry.salesChannels.length) return null;
      for (const code of entry.salesChannels) {
        if (typeof code !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(code) || seen.has(code)) return null;
        seen.add(code);
      }
    }
    return { salesChannel:[...rule.salesChannels].sort() };
  }
  if (!['companyId','tenantId'].includes(rule.field) || typeof rule.value !== 'string' || !rule.value.trim() ||
      local.some(x => x.mode !== 'field' || x.field !== rule.field || (x !== rule && x.value === rule.value))) return null;
  return { [rule.field]:rule.value };
}

function reader(db, job, filter) {
  if (!filter) throw Error('HC_SCOPE');
  const cmd = db.command;
  const condition = filter.salesChannel ? {salesChannel:cmd.in(filter.salesChannel)} : filter;
  const match = cmd.and([{ date:job.bizDate, ...condition }, cmd.or([
    { productName:cmd.in(names) }, { 'products.productName':cmd.in(names) },
  ])]);
  const fields = ['_id','date','serialNumber','salesChannel','onlineOrderNumber','createTime','cancellationState','status',
    'productName','amount','paymentAccount','paymentSplits','products.productName','products.amount','discounts.amount',
    'products.paymentAccount','products.paymentSplits', ...Object.keys(filter)];
  const projection = Object.fromEntries(fields.map(k => [k,true]));
  const orders = db.collection('orders');
  return {
    async confirmScope() {
      if (!Object.keys(filter).length) return;
      if (filter.salesChannel) {
        const result = await db.collection('dict_items').where({
          groupCode:'sales_channel',enabled:true,value:cmd.in(filter.salesChannel),
        }).field({value:true}).limit(filter.salesChannel.length+1).get();
        if (!Array.isArray(result.data) || result.data.length !== filter.salesChannel.length ||
            !filter.salesChannel.every(code=>result.data.some(item=>item.value===code))) throw Error('HC_WRONG_SCOPE');
        return;
      }
      // A tenant filter that matches no documents anywhere cannot establish that legacy orders carry it.
      const { data } = await orders.where(filter).field({ _id:true }).limit(1).get();
      if (!Array.isArray(data) || !data[0]?._id) throw Error('HC_WRONG_SCOPE');
    },
    async count() { return (await orders.where(match).count()).total; },
    async page(after, size) {
      const condition = after ? cmd.and([match,{ _id:cmd.gt(after) }]) : match;
      const result = await orders.where(condition).field(projection).orderBy('_id','asc').limit(size).get();
      return result.data;
    },
  };
}

// Compare only projected values. An off-page edit can change an amount without changing the count.
function canonical(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map(key => [key,canonical(value[key])]));
  return value;
}
async function scan(source, job, filter) {
  const total = await source.count();
  if (!Number.isSafeInteger(total) || total < 0) throw Error('HC_INVALID_COUNT');
  let cursor = '', pageCount = 0;
  const rows = [];
  while (rows.length < total) {
    const size = Math.min(100,total-rows.length);
    const page = await source.page(cursor,size);
    if (!Array.isArray(page) || page.length !== size) return null;
    for (const row of page) {
      if (!row || typeof row._id !== 'string' || row._id <= cursor) return null;
      if (row.date !== job.bizDate || !Object.entries(filter).every(([k,v]) => k === 'salesChannel' ? v.includes(row[k]) : row[k] === v) ||
          !(names.includes(row.productName) || (Array.isArray(row.products) &&
            row.products.some(p => names.includes(p?.productName))))) throw Error('HC_WRONG_SCOPE');
      cursor = row._id;
      rows.push(row);
    }
    pageCount++;
  }
  if (await source.count() !== total) return null;
  return { rows, pageCount, sourceDigest:hash(JSON.stringify(canonical(rows))) };
}

async function stableRead(source, job, filter) {
  await source.confirmScope?.();
  let previous;
  for (let pass = 1; pass <= 3; pass++) {
    const result = await scan(source, job, filter);
    if (result && result.sourceDigest === previous) return { ...result, passes:pass };
    previous = result?.sourceDigest;
  }
  throw Error('HC_UNSTABLE');
}
module.exports = { reader, stableRead, scopeFor };
