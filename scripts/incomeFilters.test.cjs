const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

const [bundle] = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from './src/lib/incomeFilters';
    export * from './src/lib/financeDates';
  ` },
  bundle: true, platform: 'node', format: 'cjs', write: false,
}).outputFiles;
function load(storage) {
  const mod = {};
  new Function('module', 'localStorage', bundle.text)(mod, storage);
  return mod.exports;
}
const jan = Date.parse('2026-12-31T16:00:00Z');

test('月趋势按北京昨日所在月份回溯，跨年、月中和闰年均不超过 366 天', () => {
  const { beijingRange, validRange, presets } = load();
  assert.deepEqual(beijingRange('近12个月',jan), { start:'2026-01-01',end:'2026-12-31' });
  assert.deepEqual(beijingRange('近6个月',jan), { start:'2026-07-01',end:'2026-12-31' });
  assert.deepEqual(beijingRange('近12个月',Date.parse('2027-01-15')), { start:'2026-02-01',end:'2027-01-14' });
  const leap = beijingRange('近12个月',Date.parse('2025-01-01'));
  assert.deepEqual(leap, { start:'2024-01-01',end:'2024-12-31' });
  assert.ok(validRange(leap));
  assert.ok(!validRange({ ...leap, end:'2025-01-01' }));
  assert.deepEqual(presets, ['昨日','近7天','近30天','本月','上月','近3个月']);
});

test('保存快捷名称，自定义日期只清除当前账号、公司和模式的偏好', () => {
  const saved = new Map();
  const { incomeFilterKey, initialIncomeFilter, saveIncomePreset } = load({
    getItem: k => saved.get(k), setItem: (k,v) => saved.set(k,v), removeItem: k => saved.delete(k),
  });
  const key = incomeFilterKey('a','c','day');
  const month = incomeFilterKey('a','c','month');
  saveIncomePreset(key, '近7天');
  saveIncomePreset(month, '近6个月');
  assert.deepEqual([...saved.values()], ['近7天','近6个月']);
  assert.equal(initialIncomeFilter(key,'day',jan).range.start,'2026-12-25');
  assert.equal(initialIncomeFilter(key,'day',jan+86400000).range.start,'2026-12-26');
  for (const other of [incomeFilterKey('b','c','day'),incomeFilterKey('a','d','day')]) {
    assert.equal(initialIncomeFilter(other,'day',jan).preset,'近30天');
  }
  saveIncomePreset(key,null);
  assert.equal(initialIncomeFilter(key,'day',jan).preset,'近30天');
  assert.equal(initialIncomeFilter(month,'month',jan).preset,'近6个月');
  saved.set(month,'昨日');
  assert.equal(initialIncomeFilter(month,'month',jan).preset,'近12个月');
  saveIncomePreset(incomeFilterKey('','c','day'),'昨日');
  assert.equal(saved.size,1);
});

test('月初临时回退不覆盖本月偏好，存储不可用时仍有可用范围', () => {
  const { initialIncomeFilter } = load({ getItem: () => '本月' });
  const fallback = initialIncomeFilter('key','overview',jan);
  assert.ok(fallback.fallback);
  assert.equal(fallback.preset,'近7天');
  assert.equal(initialIncomeFilter('key','overview',jan+86400000).preset,'本月');
  const denied = load(new Proxy({}, { get() { throw Error('storage denied'); } }));
  assert.equal(denied.initialIncomeFilter('key','month',jan).preset,'近12个月');
  assert.doesNotThrow(() => denied.saveIncomePreset('key','近3个月'));
});
