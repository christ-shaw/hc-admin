const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { parseArgs, liveAdapter } = require('./initialize-customer-schema.cjs');
const index = (Name, fields) => ({ Name, Unique: false, Keys: fields.map(([Name, Direction]) => ({ Name, Direction })) });
const manifest = {
  sf_direct_shipments: [index('direct_created', [['createdAt', '-1'], ['_id', '-1']]), index('direct_status_created', [['status', '1'], ['createdAt', '-1'], ['_id', '-1']])],
  sf_direct_events: [index('direct_event_shipment', [['shipmentId', '1'], ['createdAt', '-1']])],
};
function plan(structure) {
  const operations = [];
  for (const [collection, indexes] of Object.entries(manifest)) {
    if (!Object.hasOwn(structure, collection)) operations.push({ action: 'createCollection', collection });
    for (const index of indexes) {
      const equivalent = value => !value.Unique && !value.Sparse && !value.PartialFilterExpression && JSON.stringify((value.Keys || []).map(k => [k.Name, String(k.Direction)])) === JSON.stringify(index.Keys.map(k => [k.Name, k.Direction]));
      const actual = structure[collection] || [];
      if (actual.some(i => i.Name === index.Name && !equivalent(i))) throw new Error(`索引定义冲突：${collection}/${index.Name}`);
      if (!actual.some(equivalent)) operations.push({ action: 'createIndex', collection, index });
    }
  }
  return operations;
}
function permissionApi(args, action, data) {
  const stdout = execFileSync('cloudbase', ['-e', args.env, '-r', args.region, 'api', 'tcb', action, '--api-version', '2018-06-08', '--body', JSON.stringify({ EnvId: args.env, ResourceType: 'collection', ...data }), '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const start = stdout.search(/^\s*\{/m); if (start < 0) throw new Error('集合权限接口未返回 JSON');
  const result = JSON.parse(stdout.slice(start));
  if (result.error || result.data?.Error || !result.data) throw new Error('集合权限操作失败');
  return result.data;
}
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const adapter = args.env ? liveAdapter(args, undefined, manifest) : null;
  let operations = plan(adapter ? await adapter.read() : JSON.parse(fs.readFileSync(args.input, 'utf8')));
  if (args.apply) {
    for (const op of operations.filter(op => op.action === 'createCollection')) await adapter.create(op.collection);
    // Server-only records: clients must go through the authenticated function.
    for (const collection of Object.keys(manifest)) permissionApi(args, 'ModifyResourcePermission', { Resource: collection, Permission: 'ADMINONLY' });
    const permissions = permissionApi(args, 'DescribeResourcePermission', { Resources: Object.keys(manifest) }).Data?.PermissionList || [];
    if (Object.keys(manifest).some(name => !permissions.some(p => p.Resource === name && p.Permission === 'ADMINONLY'))) throw new Error('集合仅管理员权限未核验成功，请勿部署写入功能');
    for (const op of operations.filter(op => op.action === 'createIndex')) await adapter.index(op.collection, op.index);
    operations = plan(await adapter.read());
    if (operations.length) process.exitCode = 2;
  }
  console.log(JSON.stringify({ dryRun: !args.apply, operations, requiredPermission: 'ADMINONLY', collections: Object.keys(manifest) }, null, 2));
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { manifest, plan };
