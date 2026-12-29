#!/usr/bin/env node
// Finance projections only. The production entry adds the collector, ingest and calculation tables.
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { liveAdapter, parseArgs } = require('./initialize-customer-schema.cjs');

const site = ['companyId', 'siteId'];
const daily = [...site, 'bizDate'];
const version = [...daily, 'version'];
const index = (Name, fields, Unique = false) => ({
  Name, Unique, Keys: fields.map(field => ({
    Name: field.replace(/^-/, ''), Direction: field.startsWith('-') ? '-1' : '1',
  })),
});
const manifest = {
  zanchen_finance_transactions: [
    index('trade_version_id', [...version, 'sourceId'], true),
    index('trade_time', [...version, '-tradeTime', '-sourceId']),
    index('trade_channel', [...version, 'channelType', 'sourceId']),
    index('trade_order_no', [...site, 'orderNo', '-bizDate']),
    index('trade_no', [...site, 'tradeNo', '-bizDate']),
  ],
  zanchen_finance_bills: [
    index('bill_version_id', [...version, 'sourceId'], true),
    index('bill_time', [...version, '-generatedAt', '-sourceId']),
  ],
  zanchen_finance_hc_snapshots: [
    index('rent_version_order', [...version, 'orderId'], true),
    index('rent_order_history', [...site, 'orderId', '-bizDate']),
  ],
  zanchen_finance_days: [
    index('day_site_date', daily, true),
    index('day_status', [...site, 'status', '-bizDate']),
  ],
  zanchen_finance_logs: [
    index('log_site_time', [...site, '-createdAt']),
  ],
};

const permission = 'ADMINONLY';
const signature = keys => JSON.stringify(keys.map(k => [k.Name, String(k.Direction)]));

function plan(structure, definitions = manifest) {
  const operations = [];
  for (const [collection, indexes] of Object.entries(definitions)) {
    const exists = Object.hasOwn(structure, collection);
    const existing = exists ? structure[collection] : [];
    if (!Array.isArray(existing)) throw new Error('集合索引结构无效 ' + collection);
    if (!exists) operations.push({ action: 'createCollection', collection });
    for (const index of indexes) {
      const matches = existing.filter(i => i.Name === index.Name || signature(i.Keys) === signature(index.Keys));
      if (matches.some(i => signature(i.Keys) !== signature(index.Keys) ||
        i.Unique !== index.Unique || i.Sparse || i.PartialFilterExpression)) {
        throw new Error('现有索引冲突 ' + collection + '/' + index.Name);
      }
      if (!matches.length) operations.push({ action: 'createIndex', collection, index });
    }
  }
  return operations;
}

// Do not change permissions on pre-existing collections without separate review.
async function initialize(adapter, apply = false, definitions = manifest) {
  const names = Object.keys(definitions);
  const before = await adapter.read();
  const operations = plan(before, definitions);
  const existing = names.filter(n => Object.hasOwn(before, n));
  if (existing.length) await adapter.verifyPermissions(existing);
  if (!apply) return operations;
  for (const op of operations.filter(o => o.action === 'createCollection')) {
    await adapter.create(op.collection);
    await adapter.lock(op.collection);
  }
  await adapter.verifyPermissions(names);
  for (const op of operations.filter(o => o.action === 'createIndex')) {
    await adapter.index(op.collection, op.index);
  }
  await adapter.verifyPermissions(names);
  return plan(await adapter.read(), definitions);
}

function permissions(args) {
  function call(action, body) {
    const data = { EnvId: args.env, ResourceType: 'collection', ...body };
    const out = execFileSync('cloudbase', ['-e', args.env, '-r', args.region, 'api', 'tcb', action,
      '--api-version', '2018-06-08', '--body', JSON.stringify(data), '--json'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const start = out.search(/^\s*\{/m);
    if (start < 0) throw new Error('集合权限接口未返回 JSON');
    const result = JSON.parse(out.slice(start));
    if (result.error || result.data?.Error || !result.data) throw new Error('集合权限操作失败');
    return result.data;
  }
  return {
    lock: Resource => call('ModifyResourcePermission', { Resource, Permission: permission }),
    verifyPermissions(Resources) {
      const list = call('DescribeResourcePermission', { Resources }).Data?.PermissionList || [];
      for (const name of Resources) {
        if (!list.some(p => p.Resource === name && p.Permission === permission))
          throw new Error('集合权限未核实为 ADMINONLY，停止操作 ' + name);
      }
    },
  };
}

async function main(definitions = manifest) {
  const names = Object.keys(definitions);
  const args = parseArgs(process.argv.slice(2));
  const operations = args.env
    ? await initialize({ ...liveAdapter(args, undefined, definitions), ...permissions(args) }, args.apply, definitions)
    : plan(JSON.parse(readFileSync(args.input, 'utf8')), definitions);
  console.log(JSON.stringify({ dryRun: !args.apply, requiredPermission: permission,
    permissionsChecked: Boolean(args.env), collections: names, operations }, null, 2));
  if (args.apply && operations.length) process.exitCode = 2;
}
module.exports = { manifest, plan, initialize, main, index };
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
