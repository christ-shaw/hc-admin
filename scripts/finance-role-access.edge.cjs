// VITE_RRZU_FINANCE_ENABLED=1 npm run dev:local
// node --test scripts/finance-role-access.edge.cjs (same LOCAL_APP_PORT for both commands)
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { screen, role, button } = require('./local-screen.cjs');

const reports = [
  ['manageZanchenTransactions', '/finance/zanchen-transactions', 'zanchen:read', '租金汇总'],
  ['rrzuFinance', '/finance/rrzu-transactions', 'rrzu:read', '净入账汇总'],
  ['mobileIncomeDashboard', '/finance/mobile-income', 'mobileIncome:read', '收入总览'],
];
const desktop = { width: 1920, height: 1080 };

// Run the cloud function entry points locally. Only the identity, database and SCF environment are fixtures.
function handler(name, permissions) {
  const companyId = 'hongchenggzj';
  const env = {
    SCF_FUNCTIONNAME: name, SCF_NAMESPACE: 'local',
    MOBILE_INCOME_ENV: 'local', MOBILE_INCOME_ENABLED: '1',
    RRZU_FINANCE_ENV: 'local', RRZU_FINANCE_ENABLED: '1',
    RRZU_FINANCE_SCOPES: JSON.stringify([{ id: companyId, companyId, merchant: '42', label: '测试商户', roleIds: [] }]),
    ZANCHEN_FINANCE_V2_COMPANIES: JSON.stringify([companyId]),
    ZANCHEN_REPORT_SCOPES: JSON.stringify([{ companyId, roleIds: ['obsolete'] }]),
  };
  const docs = {
    system_config: [{ _id: 'permission_system', initialized: true }],
    user_roles: [{ userId: 'staff', roleId: 'local' }],
    roles: [{ _id: 'local', ...permissions }],
    dict_items: [{ groupCode: 'sales_channel', enabled: true, value: 'qiyezu' }],
  };
  const db = {
    command: { gte: () => ({ and: () => true }), lte: () => true, or: x => x, and: x => x, in: x => x },
    collection(table) {
      const rows = docs[table] || [];
      return {
        doc: id => ({ get: async () => ({ data: rows.find(r => r._id === id) }) }),
        where: filter => ({
          field() { return this; }, orderBy() { return this; }, limit() { return this; },
          get: async () => ({ data: rows.filter(r => Object.entries(filter).every(([k,v]) => r[k] === v)) }),
          count: async () => ({ total: rows.length }),
        }),
      };
    },
    startTransaction: async () => ({ collection: db.collection, async commit() {}, async rollback() {} }),
  };
  const app = { database: () => db, auth: () => ({ getUserInfo: () => ({ uid: 'staff', isAnonymous: false }) }) };
  const mocks = { '@cloudbase/node-sdk': { init: () => app }, 'wx-server-sdk': { init() {}, database: app.database } };
  function load(file) {
    const path = require.resolve('../cloud_functions/' + name + '/' + file);
    const local = createRequire(path);
    const mod = { exports: {} };
    const run = new Function('require', 'exports', 'module', 'process', readFileSync(path, 'utf8'));
    run(id => mocks[id] || local(id), mod.exports, mod, { env });
    return mod.exports;
  }
  if (name === 'manageZanchenTransactions') mocks['./management'] = load('management.js');
  return load('index.js').main;
}

for (const [name, path, read, label] of reports) {
  test(label + '只需本模块页面和查看权限，撤销后禁止访问', async t => {
    const permissions = role(['/', path], [read]);
    const main = handler(name, permissions.data);
    const calls = [];
    const p = await screen(t, path.slice(1), async (fn, data) => {
      if (fn === 'getUserRole') return permissions;
      if (fn !== name) return;
      const result = await main(data);
      calls.push({ action: data.action, success: result.success, error: result.errMsg });
      return result;
    }, '', desktop);
    assert.ok(calls.some(c => c.action === 'scopes') && calls.some(c => c.action === 'summary') &&
      calls.every(c => c.success), JSON.stringify(calls));
    for (const [width, height] of [[1920,1080], [1536,864], [2560,1440], [3840,2160]]) {
      await p.setViewportSize({ width, height });
      await p.locator('[aria-label="' + label + '"]:visible').first().waitFor();
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      if (process.env.CAPTURE_UI) await p.screenshot({ path: 'tmp/finance-' + name + '-' + width + '.png', animations: 'disabled' });
    }
    // A tab opened before revocation still has its old menu. The next query must fail on the server.
    const url = p.url();
    permissions.data.actionPermissions.pop();
    await button(p, name === 'manageZanchenTransactions' ? '查询' : '刷新').click();
    await p.getByText(/未授权/).first().waitFor();
    await p.locator('[aria-label="' + label + '"]:visible').waitFor({ state: 'hidden' });
    assert.equal(calls.at(-1).action, 'summary');
    assert.equal(calls.at(-1).success, false);
    assert.match(calls.at(-1).error, /未授权/);
    permissions.data.actionPermissions.push(read);

    for (const missing of [permissions.data.actionPermissions, permissions.data.pagePermissions]) {
      const saved = missing.pop();
      assert.equal((await main({ action: 'scopes' })).success, false);
      calls.length = 0;
      await p.goto('about:blank');
      await p.goto(url, { waitUntil: 'networkidle' });
      await p.getByRole('heading', { name: '访问被拒绝' }).waitFor();
      assert.deepEqual(calls, []);
      missing.push(saved);
    }
  });
}
