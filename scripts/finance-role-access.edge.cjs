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
  test(label + '没有唯一的数据范围时阻止查询，重试后按后台绑定读取', async t => {
    const permissions = role(['/', path], [read]);
    const main = handler(name, permissions.data);
    const calls = [];
    let ids = [];
    const p = await screen(t, path.slice(1), (fn, data) => {
      if (fn === 'getUserRole') return permissions;
      if (fn !== name) return;
      calls.push(data.action);
      if (data.action !== 'scopes' || ids === null) return main(data);
      const scopes = name === 'rrzuFinance' ? ids.map(id => ({ id, label: id })) :
        name === 'mobileIncomeDashboard' ? { companies: ids } : { financeCompanies: ids };
      return { success: true, data: scopes };
    }, '', desktop);
    // Keep the response stable during StrictMode's repeated mount requests.
    for (const [message, next] of [[/暂无此报表的查看权限/, ['first', 'other']], [/报表数据范围配置异常/, null]]) {
      await p.getByRole('alert').filter({ hasText: message }).waitFor();
      assert.ok(calls.every(action => action === 'scopes'));
      assert.equal(await button(p, '导出 Excel').count(), 0);
      ids = next;
      await button(p, '重试').click();
    }
    await p.locator('[aria-label="' + label + '"]:visible').first().waitFor();
    assert.equal(calls.at(-1), 'summary');
  });

  test(label + '只需本模块页面和查看权限，撤销后禁止访问', async t => {
    const permissions = role(['/', path], [read]);
    const main = handler(name, permissions.data);
    const calls = [];
    const p = await screen(t, path.slice(1), async (fn, data) => {
      if (fn === 'getUserRole') return permissions;
      if (fn !== name) return;
      const result = await main(data);
      if (data.action === 'summary') assert.equal(data.scope ?? data.companyId, 'hongchenggzj');
      calls.push({ action: data.action, success: result.success, error: result.errMsg });
      return result;
    }, '', desktop);
    assert.ok(calls.some(c => c.action === 'scopes') && calls.some(c => c.action === 'summary') &&
      calls.every(c => c.success), JSON.stringify(calls));
    for (const [width, height] of [[1920,1080], [1536,864], [2560,1440], [3840,2160]]) {
      await p.setViewportSize({ width, height });
      await p.locator('[aria-label="' + label + '"]:visible').first().waitFor();
      assert.equal(await p.locator('h1:visible').count(), 1);
      assert.doesNotMatch(await p.locator('body').innerText(), /授权公司|授权商户|hongchenggzj|测试商户/);
      assert.equal(await p.getByLabel(/授权公司|授权商户/).count(), 0);
      if (name === 'mobileIncomeDashboard') {
        const header = p.locator('.mi-dashboard header');
        assert.equal(await header.locator('svg,select').count(), 0);
        assert.match(await header.innerText(), /北京时间 · 人民币（元）/);
      }
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      if (process.env.CAPTURE_UI) {
        await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        await p.screenshot({ path: 'tmp/finance-' + name + '-' + width + '.png', animations: 'disabled' });
      }
    }
    // A tab opened before revocation still has its old menu. The next query must fail on the server.
    const url = p.url();
    permissions.data.actionPermissions.pop();
    const dashboard = name === 'mobileIncomeDashboard';
    await button(dashboard ? p.getByRole('region', { name: label }) : p, '刷新').click();
    await p.getByText(/未授权/).first().waitFor();
    await p.locator('[aria-label="' + label + '"]:visible').waitFor({ state: 'hidden' });
    if (dashboard) assert.equal(await p.getByRole('region', { name:'收入趋势' }).count(), 0);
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

test('角色编辑器保存两个独立的财务导出权限，保留原有查看权限', async t => {
  const original = ['rrzu:read','zanchen:read','zanchen:detail'];
  let current = { _id:'staff', name:'财务人员', actionPermissions:original, pagePermissions:reports.slice(0,2).map(r=>r[1]) };
  const page = await screen(t, 'settings', (name, data) => {
    if (name !== 'manageRoles') return;
    if (data.action === 'list') return {success:true,data:[current]};
    assert.equal(data.action,'update');
    current = {...current,...data};
    return {success:true,data:current};
  }, '', desktop);
  const dialog = page.locator('.role-editor-panel:visible');
  const rrzu = dialog.getByRole('checkbox',{name:'人人租收支 · 导出 Excel'});
  const zanchen = dialog.getByRole('checkbox',{name:'赞晨租金收支 · 导出 Excel'});
  for (const granted of ['rrzu:export','zanchen:export']) {
    await page.getByText('角色管理',{exact:true}).first().click();
    await button(page,'编辑').click();
    assert.equal(await rrzu.isChecked(),granted==='zanchen:export');
    assert.equal(await zanchen.isChecked(),false);
    await rrzu.click();
    if (granted==='zanchen:export') await zanchen.click();
    await button(dialog,'保存').click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(current.actionPermissions,[...original,granted]);
  }
});

for (const [name, path, read] of reports.slice(0,2)) {
  test(name+' 仅汇总导出经过云函数授权，页面仍打开时撤权也不能下载', async t => {
    const grant=read.replace(':read',':export');
    const permissions=role(['/',path],[read,grant]);
    const main=handler(name,permissions.data);
    const page=await screen(t,path.slice(1),(fn,data)=>{
      if (fn==='getUserRole') return permissions;
      if (fn===name) return main(data);
    },'',desktop);
    const dialog=page.getByRole('dialog',{name:'导出 Excel'});
    await button(page,'导出 Excel').click();
    assert.equal(await dialog.getByRole('radio').count(),1);
    assert.doesNotMatch(await dialog.innerText(), /hongchenggzj|测试商户/);
    const file=page.waitForEvent('download');
    await button(dialog,'继续导出').click();
    assert.match((await file).suggestedFilename(),/仅汇总\.xlsx$/);
    await button(page,'导出 Excel').click();
    permissions.data.actionPermissions.pop();
    await button(dialog,'继续导出').click();
    await dialog.getByRole('alert').filter({hasText:/未授权|无租金导出权限/}).waitFor();
  });
}

for (const [name,path,read,label] of reports.filter(([name]) => name !== 'mobileIncomeDashboard')) {
  test(label + '快捷日期独立于汇总方式，切换汇总保留待查询日期', async t => {
    const permissions = role(['/', path], [read]);
    const main = handler(name, permissions.data);
    const queries = [];
    const p = await screen(t, path.slice(1), async (fn, data) => {
      if (fn === 'getUserRole') return permissions;
      if (fn !== name) return;
      const result = await main(data);
      if (data.action === 'summary') queries.push([data.start, data.end, data.grain ?? data.granularity]);
      return result;
    }, '', desktop);
    const report = p.locator('[aria-label="' + label + '"]:visible').first();
    const shortcuts = p.getByRole('group', { name:'快捷日期' });
    const grouping = p.getByRole('group', { name:'汇总方式' });
    const pressed = group => group.locator('[aria-pressed=true]').allInnerTexts();
    await report.waitFor();
    assert.equal(await p.locator('.mi-filter .mi-grain').count(), 0);
    assert.deepEqual(await pressed(shortcuts), ['近7天']);
    assert.deepEqual(await pressed(grouping), ['按日']);
    await p.clock.setFixedTime(new Date('2026-12-31T02:00:00Z'));
    await button(grouping, '按月').click();
    await report.waitFor();
    assert.deepEqual(queries.at(-1), [...queries[0].slice(0,2), 'month']);
    for (const [preset,start,end = '2026-12-30'] of [
      ['昨日','2026-12-30'], ['近7天','2026-12-24'], ['近30天','2026-12-01'],
      ['本月','2026-12-01'], ['上月','2026-11-01','2026-11-30'], ['近3个月','2026-10-01'],
    ]) {
      await button(shortcuts, preset).click();
      await report.waitFor();
      assert.deepEqual(queries.at(-1), [start,end,'month']);
      assert.deepEqual(await pressed(shortcuts), [preset]);
      assert.deepEqual(await pressed(grouping), ['按月']);
    }
    const start = p.getByLabel('开始日期', {exact:true});
    await start.fill('2026-11-09');
    await button(grouping, '区间合计').click();
    await report.waitFor();
    assert.deepEqual(queries.at(-1), ['2026-10-01','2026-12-30','range']);
    assert.equal(await start.inputValue(), '2026-11-09');
    assert.deepEqual(await pressed(shortcuts), []);
    await button(p, '查询').click();
    await report.waitFor();
    assert.deepEqual(queries.at(-1), ['2026-11-09','2026-12-30','range']);
    await start.fill('2025-01-01');
    assert.ok(await button(p, '查询').isDisabled());
    await p.locator('.mi-filter [role=alert]').waitFor();
  });
}
