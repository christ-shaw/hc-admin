const test = require('node:test');
const assert = require('node:assert/strict');
const { manifest, plan, initialize } = require('./initialize-zanchen-schema.cjs');
const names = Object.keys(manifest);
const copy = value => JSON.parse(JSON.stringify(value));

function memory(initial = {}) {
  const schema = copy(initial), writes = [], locked = new Set();
  return {
    schema, writes, locked,
    async read() { return copy(schema); },
    async create(name) {
      assert.ok(names.includes(name));
      assert.equal(Object.hasOwn(schema, name), false);
      schema[name] = [];
      writes.push(['create', name]);
    },
    async lock(name) {
      assert.deepEqual(writes.at(-1), ['create', name]);
      locked.add(name);
      writes.push(['lock', name]);
    },
    async verifyPermissions(resources) {
      for (const name of resources) assert.ok(locked.has(name), 'not locked ' + name);
    },
    async index(name, index) {
      assert.equal(locked.size, Object.keys(manifest).length);
      schema[name].push(copy(index));
      writes.push(['index', name]);
    },
  };
}

test('仅初始化五个报表集合，默认只读，先核对权限，重复执行无写入', async () => {
  const a = memory({ orders: [{ Name: '_id_', Keys: [{ Name: '_id', Direction: 1 }], Unique: true }] });
  const before = copy(a.schema.orders);
  const pending = await initialize(a);
  assert.equal(pending.filter(op => op.action === 'createCollection').length, 5);
  assert.equal(pending.filter(op => op.action === 'createIndex').length, 12);
  assert.equal(a.writes.length, 0);
  assert.deepEqual(await initialize(a, true), []);
  const count = a.writes.length;
  assert.equal(count, 5 + 5 + 12);
  assert.deepEqual(await initialize(a, true), []);
  assert.equal(a.writes.length, count);
  assert.deepEqual(a.schema.orders, before);
});

test('四个唯一约束区分版本和每日生效记录，交易号和订单号可重复', () => {
  const actual = Object.values(manifest).flat().filter(i => i.Unique).map(i => i.Keys.map(k => k.Name));
  assert.deepEqual(actual, [
    ['companyId','siteId','bizDate','version','sourceId'],
    ['companyId','siteId','bizDate','version','sourceId'],
    ['companyId','siteId','bizDate','version','orderId'],
    ['companyId','siteId','bizDate'],
  ]);
});

test('识别同定义异名索引，拒绝同名异序、唯一性、稀疏或部分过滤冲突', async () => {
  const equal = copy(manifest);
  equal.zanchen_finance_transactions[0].Name = 'existing';
  equal.zanchen_finance_transactions[0].Keys.forEach(k => k.Direction = Number(k.Direction));
  assert.deepEqual(plan(equal), []);
  for (const change of [i => i.Keys.reverse(), i => i.Unique = false,
    i => i.Sparse = true, i => i.PartialFilterExpression = 'filter']) {
    const a = memory({ zanchen_finance_days: manifest.zanchen_finance_days });
    change(a.schema.zanchen_finance_days[0]);
    await assert.rejects(initialize(a,true), /冲突/);
    assert.deepEqual(a.writes, []);
  }
});

test('既有集合权限异常时不覆盖，新增集合权限核验失败时不建索引', async () => {
  const a = memory({ zanchen_finance_logs: [] });
  await assert.rejects(initialize(a,true), /not locked/);
  assert.deepEqual(a.writes, []);
  const b = memory();
  b.lock = async () => {};
  await assert.rejects(initialize(b,true), /not locked/);
  assert.ok(!b.writes.some(([type]) => type === 'index'));
});

test('异步构建未就绪时保留待办，不误报成功', async () => {
  const a = memory();
  a.index = async () => {};
  const result = await initialize(a,true);
  assert.equal(result.length,12);
  assert.ok(result.every(item => item.action === 'createIndex'));
});
