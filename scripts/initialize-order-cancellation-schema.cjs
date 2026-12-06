const fs = require('node:fs');
const { parseArgs, liveAdapter } = require('./initialize-customer-schema.cjs');
const name = 'order_cancellation_tasks';
const indexes = ['orderId', 'stage'].map(field => ({ Name: 'cancel_' + field, Unique: false,
  Keys: [field, 'createdAt'].map(Name => ({ Name, Direction: '1' })) }));
function plan(schema) {
  const operations = [];
  if (!Object.hasOwn(schema, name)) operations.push({ action: 'createCollection', collection: name });
  for (const index of indexes) {
    const match = i => !i.Unique && !i.Sparse && !i.PartialFilterExpression &&
      JSON.stringify(i.Keys.map(k => [k.Name, String(k.Direction)])) === JSON.stringify(index.Keys.map(k => [k.Name, k.Direction]));
    const existing = schema[name] || [];
    if (existing.some(i => i.Name === index.Name && !match(i))) throw new Error('同名索引定义冲突：' + index.Name);
    if (!existing.some(match)) operations.push({ action: 'createIndex', collection: name, index });
  }
  return operations;
}
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const adapter = args.env && liveAdapter(args, undefined, { [name]: indexes });
  let operations = plan(adapter ? await adapter.read() : JSON.parse(fs.readFileSync(args.input, 'utf8')));
  if (args.apply) {
    for (const op of operations) {
      if (op.action === 'createCollection') await adapter.create(name);
      else await adapter.index(name, op.index);
    }
    operations = plan(await adapter.read());
    if (operations.length) process.exitCode = 2;
  }
  console.log(JSON.stringify({ dryRun: !args.apply, operations }, null, 2));
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
