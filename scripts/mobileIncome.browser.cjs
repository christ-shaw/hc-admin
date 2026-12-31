const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('./paijitang-local/node_modules/playwright');
const { summary } = require('../cloud_functions/mobileIncomeDashboard/report');
const { digest } = require('../cloud_functions/mobileIncomeDashboard/contract');

// Exercise the real read-only report model, including missing, review, zero and refund days.
async function fixture(query, annual = false) {
  const { companyId, start, end } = query;
  const snapshot = { days: [], heads: [], jobs: [], reports: [], inbox: [] };
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (annual ? day === '2026-11-04' : (day === '2026-12-26' || day < '2026-11-01')) continue;
    const rawVersion = digest(['z', day]),
      activeVersion = rawVersion.slice(0, 32),
      version = digest(['r', day]);
    const n = Number(day.slice(-2)),
      zero = day === '2026-12-23',
      refund = day === '2026-12-22',
      sample = day === '2026-12-27';
    const rent = zero ? 0 : refund ? -35000 : sample ? 774256 : 300000 + n * 12723;
    const cost = zero || refund ? 0 : sample ? 8889 : 8500;
    const offline = zero || refund ? 0 : 30000;
    snapshot.days.push({
      bizDate: day,
      rawVersion,
      activeVersion,
      status: 'published',
      isComplete: true,
      sourceChecks: {
        hc: {
          version: activeVersion,
          totals: {
            includedCount: offline ? 1 : 0,
            offlineRentCents: offline,
            ...(!annual && day === '2026-12-25' ? { overlapCount: 1, overlapCents: 30000 } : {}),
          },
        },
      },
      summary: {
        platformRentCents: rent,
        paymentCostCents: cost,
        bigOrderCostCents: 0,
        offlineRentCents: offline,
        actualRentCents: rent - cost + offline,
      },
    });
    snapshot.heads.push({ bizDate: day, rawVersion });
    snapshot.jobs.push({ bizDate: day, rawVersion, status: 'published', calculationId: activeVersion });
    if (!annual && day === '2026-12-24') continue;
    const inflow = zero ? 0 : sample ? 380799 : 75000 + (n % 5) * 42703,
      share = zero ? 0 : sample ? 77799 : 2512;
    snapshot.reports.push({
      companyId,
      day,
      version,
      summary: {
        inflow,
        refund: 0,
        returned: 0,
        settled: inflow,
        share,
        netShare: share,
        coupon: 0,
        net: inflow - share,
      },
    });
    snapshot.inbox.push({ companyId, day, version, status: 'published' });
  }
  return summary({ snapshot: async () => snapshot, orders: async () => [] }, { companyId }, query);
}

test('收入看板使用管理权限和只读接口，按北京账日汇总并区分缺报与确认收入', async (t) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: path.join(__dirname, '..'),
      loader: 'tsx',
      contents: `
      import { Suspense } from 'react';
      import { createRoot } from 'react-dom/client';
      import { PermissionProvider, usePermission } from './src/contexts/PermissionContext';
      import { appNavigation } from './src/routes/appRoutes';
      const route=appNavigation.find(g=>g.label==='财务发票').children.find(r=>r.label==='收入看板');
      function App(){
        const {status,canAccessPage}=usePermission();
        if(status!=='ready')return null;
        if(!canAccessPage(route.path))return <p>无权限</p>;
        return <Suspense fallback={null}><route.Component/></Suspense>;
      }
      createRoot(document.getElementById('app')).render(<PermissionProvider><App/></PermissionProvider>);
    `,
    },
    bundle: true,
    write: false,
    outdir: 'tmp/income-test',
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env.DEV': 'false',
      'import.meta.env.VITE_MOBILE_INCOME_ENABLED': '"1"',
      'import.meta.env.VITE_RRZU_FINANCE_ENABLED': '"1"',
    },
    plugins: [
      {
        name: 'offline',
        setup(b) {
          b.onResolve({ filter: /\/cloudbase$/ }, () => ({ path: 'cloudbase', namespace: 'mock' }));
          b.onResolve({ filter: /^\.\.\/(pages|components)\// }, (args) => {
            if (args.importer.endsWith('appRoutes.tsx') && !args.path.endsWith('MobileIncomeDashboard'))
              return { path: 'unused', namespace: 'mock' };
          });
          b.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({
            contents:
              path === 'unused'
                ? 'export default null;'
                : `
        export const callFunction=window.hc,getCurrentPermissionUserPayload=async()=>({id:window.testAccount});
        export const onAuthExpired=()=>{},offAuthExpired=()=>{},onAuthStateChanged=()=>{},offAuthStateChanged=()=>{};
      `,
          }));
        },
      },
    ],
  });
  const css = await require('postcss')([require('tailwindcss')()]).process(
    readFileSync('src/styles/index.css', 'utf8'),
    { from: 'src/styles/index.css' },
  );
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
  t.after(() => browser.close());
  const calls = [],
    errors = [];
  let user = 'user';
  let annual = false;
  const timings = [];
  let fail = false,
    delay;
  async function mount(permissions) {
    const p = await browser.newPage({
      viewport: { width: 1220, height: 1000 },
      locale: 'zh-CN',
      timezoneId: 'America/Los_Angeles',
    });
    p.setDefaultTimeout(6000);
    p.on('pageerror', (err) => errors.push(err.message));
    // Use a private test origin so actual localStorage survives page reload.
    await p.route('**/*', (r) => r.request().url() === 'http://income.test/'
      ? r.fulfill({contentType:'text/html', body:'<div id="app" class="p-6 bg-canvas"></div>'})
      : r.abort());
    await p.clock.setFixedTime(new Date('2026-12-27T17:00:00Z'));
    await p.exposeFunction('hc', async (name, input) => {
      if (name === 'getUserRole')
        return {
          success: true,
          data: { pagePermissions: ['/finance/mobile-income'], actionPermissions: permissions },
        };
      calls.push({ name, ...input });
      assert.equal(name, 'mobileIncomeDashboard');
      if (input.action === 'scopes') return { success: true, data: { companies: ['hongchenggzj'] } };
      assert.equal(input.action, 'summary');
      if (fail) return { success: false, code: 'STALE', errMsg: '日报版本冲突，请刷新' };
      if (delay) await delay;
      const started = performance.now();
      const data = await fixture(input, annual);
      timings.push({start:input.start, end:input.end, grain:input.granularity, ms:Math.round(performance.now()-started)});
      return { success: true, data };
    });
    await p.goto('http://income.test/');
    await render(p);
    return p;
  }
  async function render(p) {
    await p.evaluate(id => { window.testAccount = id; }, user);
    await p.addStyleTag({ content: readFileSync('node_modules/tdesign-react/dist/tdesign.min.css', 'utf8') });
    await p.addStyleTag({ content: css.css + '\n' + outputFiles.find((f) => f.path.endsWith('.css')).text });
    await p.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text });
  }
  const forbidden = await mount(['zanchen:read', 'rrzu:read']);
  await forbidden.getByText('无权限').waitFor();
  assert.equal(calls.length, 0);
  await forbidden.close();
  const reader = await mount(['mobileIncome:read']);
  await reader.locator('.mi-card strong').first().waitFor();
  assert.ok(calls.some(r => r.action === 'summary'));
  await reader.close();
  calls.length = 0;
  const p = await mount(['*']);
  const overview = p.getByRole('region', { name: '收入总览' });
  const trend = p.getByRole('region', { name: '收入趋势' });
  const button = (name) => trend.getByRole('button', { name, exact: true });
  const topButton = (name) => overview.getByRole('button', { name, exact: true });
  const shortcuts = trend.getByRole('group', { name: '快捷日期' });
  const selectedDates = shortcuts.locator('button[aria-pressed=true]');
  const total = overview.locator('.mi-card strong').first();
  const start = trend.getByLabel('趋势开始日期');
  const end = trend.getByLabel('趋势结束日期');
  const rows = p.locator('.mi-periods tbody tr');
  const waitRows = async (count) =>
    p.waitForFunction((n) => document.querySelectorAll('.mi-periods tbody tr').length === n, count);
  const snap = async (name) => {
    if (process.env.INCOME_PREVIEW_DIR)
      await p.screenshot({ path: path.join(process.env.INCOME_PREVIEW_DIR, name + '.png'), fullPage: true });
  };
  await waitRows(30);
  await total.waitFor();
  assert.equal(calls.filter(c => c.action === 'scopes').length, 1);
  assert.deepEqual(calls.filter(c => c.action === 'summary').map(c => c.start).sort(), ['2026-11-28','2026-12-21']);
  assert.ok(calls.filter(c=>c.action==='summary').every(c=>c.granularity==='day' && c.end==='2026-12-27'));
  assert.equal(await topButton('近7天').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await selectedDates.allInnerTexts(), ['近30天']);
  assert.match(await rows.first().innerText(), /10,983.67/);
  assert.match(await rows.nth(1).innerText(), /缺报/);
  assert.doesNotMatch(await rows.nth(1).innerText(), /0\.00/);
  assert.match(await rows.nth(2).innerText(), /暂计.*待核/s);
  assert.match(await rows.nth(4).innerText(), /0\.00.*已确认/s);
  assert.match(await rows.nth(5).innerText(), /-¥350\.00/);
  await p.locator('.recharts-bar-rectangle').first().waitFor();
  assert.equal(await p.locator('.mi-zero').count(), 2);
  await snap('daily');
  await trend.getByText('查看日期').click();
  await trend.getByText(/疑似线上线下重复 1 笔/).waitFor();
  await trend.getByText('缺少日报').first().waitFor();
  assert.equal(await overview.locator('.mi-alert[open]').count(), 0);
  await p.getByRole('checkbox').check();
  await waitRows(3);
  await topButton('昨日').click();
  await overview.getByText('¥10,983.67', {exact:true}).waitFor();
  assert.equal(await rows.count(), 3);
  assert.equal(await overview.locator('.mi-alert').count(), 0);
  assert.equal(await trend.locator('.mi-alert[open]').count(), 1);
  assert.match(await p.locator('.mi-comparison').innerText(), /7,953.67.*3,030.00/s);
  await p.getByRole('checkbox').uncheck();
  await waitRows(30);
  const totalBefore = await p.locator('.mi-card strong').allInnerTexts();
  assert.equal(await p.locator('.mi-filter .mi-grain').count(), 0);
  assert.equal(await button('按日').getAttribute('aria-pressed'), 'true');
  assert.equal(calls.filter(c=>c.granularity==='month').length, 0);
  await button('按月').click();
  await waitRows(12);
  assert.equal(calls.at(-1).start, '2026-01-01');
  assert.equal(calls.at(-1).end, '2026-12-27');
  assert.deepEqual(await selectedDates.allInnerTexts(), ['近12个月']);
  assert.deepEqual(await p.locator('.mi-card strong').allInnerTexts(), totalBefore);
  assert.match(await rows.first().innerText(), /12-01 至 12-27/);
  assert.match(await rows.last().innerText(), /2026-01/);
  assert.equal(calls.length,5);
  console.log('Local summary timings (ms)', timings.slice(-4));
  for (const [width, height] of [[1536,864], [1920,1080], [2560,1440], [3840,2160]]) {
    await p.setViewportSize({ width, height });
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const range = await overview.locator('.mi-comparison').boundingBox();
    const chart = await trend.locator('.mi-chart').boundingBox();
    assert.ok(chart.width > range.width * 0.9);
    const scroller = trend.locator('.mi-periods').locator('..');
    assert.ok(await scroller.evaluate(el => {
      el.scrollTop = el.scrollHeight;
      const last = el.querySelector('tbody tr:last-child').getBoundingClientRect();
      const visible = last.bottom <= el.getBoundingClientRect().bottom + 1 && el.scrollTop > 0;
      el.scrollTop = 0;
      return visible;
    }), '明细滚动可见最后一个月 ' + width);
    assert.ok(await p.locator('.mi-filter').evaluateAll(forms=>forms.every(el=>el.scrollWidth<=el.clientWidth)));
    const group = await trend.getByRole('group', { name: '趋势和明细汇总方式' }).boundingBox();
    assert.ok(group.y > range.y + range.height && group.x + group.width <= width);
    await snap('annual-' + width);
  }
  await p.setViewportSize({ width: 1220, height: 1000 });
  assert.equal(calls.at(-1).granularity, 'month');
  await button('近6个月').click();
  await waitRows(6);
  assert.equal(calls.at(-1).start, '2026-07-01');
  await button('近3个月').click();
  await waitRows(3);
  assert.equal(calls.at(-1).start, '2026-10-01');
  await snap('monthly');
  await start.fill('2026-10-05');
  await button('按日').click();
  await waitRows(30);
  assert.equal(await start.inputValue(), '2026-11-28');
  await button('近7天').click();
  await waitRows(7);
  await button('按月').click();
  await waitRows(3);
  assert.equal(calls.at(-1).start,'2026-10-01');
  assert.equal(await start.inputValue(),'2026-10-05');
  assert.equal(await selectedDates.count(), 0);
  await start.fill('2025-01-01');
  await trend.getByRole('alert').waitFor();
  assert.ok(await button('查询').isDisabled());
  await start.fill('2026-10-01');
  await end.fill('2026-10-31');
  await button('查询').click();
  await trend.getByText('所选期间暂无收入数据').waitFor();
  assert.deepEqual(await p.locator('.mi-card strong').allInnerTexts(), totalBefore);
  await overview.getByLabel('总览开始日期').fill('2026-10-01');
  await overview.getByLabel('总览结束日期').fill('2026-10-31');
  await topButton('查询').click();
  await total.waitFor();
  assert.deepEqual(await p.locator('.mi-card strong').allInnerTexts(), ['—', '—', '—', '—']);
  fail = true;
  await button('刷新').click();
  await trend.getByText(/日报版本冲突/).waitFor();
  assert.ok(await total.isVisible());
  assert.equal(await rows.count(), 0);
  fail = false;
  await button('重试').click();
  await waitRows(1);
  await button('按日').click();
  await waitRows(7);
  await start.fill('2026-10-01');
  await button('查询').click();
  await waitRows(88);
  await p.locator('.recharts-line-curve').first().waitFor();
  let release;
  delay = new Promise((resolve) => { release = resolve; });
  await button('按月').click();
  await trend.getByText('正在读取收入数据…').waitFor();
  delay = null;
  await topButton('昨日').click();
  await overview.getByText('¥10,983.67',{exact:true}).waitFor();
  await button('按日').click();
  await button('昨日').click();
  await waitRows(1);
  release();
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().innerText(), /10,983.67/);
  await button('近7天').click();
  await waitRows(7);
  // On December 31 the month-to-yesterday and last 30 days presets coincide.
  await p.clock.setFixedTime(new Date('2026-12-31T02:00:00Z'));
  for (const name of ['近30天', '本月']) {
    await button(name).click();
    await waitRows(30);
    assert.equal(calls.at(-1).start, '2026-12-01');
    assert.equal(calls.at(-1).end, '2026-12-30');
    assert.deepEqual(await selectedDates.allInnerTexts(), [name]);
  }
  await button('近7天').click();
  await waitRows(7);
  for (const width of [1000, 768, 390, 320]) {
    await p.setViewportSize({ width, height: width === 390 ? 1900 : 920 });
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.ok(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'page overflow at ' + width,
    );
    if (width === 390) await snap('narrow');
  }
  await p.setViewportSize({width:1536,height:864});
  await button('按月').click();
  await waitRows(1);
  await button('近3个月').click();
  await waitRows(3);
  await overview.getByLabel('总览开始日期').fill('2026-12-01');
  await overview.getByLabel('总览结束日期').fill('2026-12-15');
  await topButton('查询').click();
  await total.waitFor();
  annual = true;
  await p.clock.setFixedTime(new Date('2026-12-31T16:00:00Z'));
  const reload = async () => {
    await p.reload();
    await render(p);
    await total.waitFor();
  };
  const before = calls.length;
  await reload();
  await waitRows(7);
  assert.equal(calls.length - before, 2, '同一范围的两个面板只发一次汇总请求');
  assert.equal(await overview.getByLabel('总览开始日期').inputValue(),'2026-12-25');
  assert.equal(await start.inputValue(), '2026-12-25');
  assert.equal(await end.inputValue(), '2026-12-31');
  await button('按月').click();
  await waitRows(3);
  assert.deepEqual(await selectedDates.allInnerTexts(), ['近3个月']);
  await topButton('上月').click();
  await total.waitFor();
  assert.equal(await overview.locator('.mi-alert').count(), 0);
  assert.equal(await overview.getByLabel('总览开始日期').inputValue(),'2026-12-01');
  const beforeYear = calls.length;
  await button('近12个月').click();
  await waitRows(12);
  assert.equal(calls.length - beforeYear, 1);
  console.log('Full year local model (ms)', timings.at(-1));
  assert.equal(await start.inputValue(),'2026-01-01');
  assert.equal(await end.inputValue(),'2026-12-31');
  assert.match(await trend.locator('.mi-alert').innerText(), /1 天缺报/);
  await trend.getByText('查看日期').click();
  await trend.getByText('2026-11-04',{exact:true}).waitFor();
  assert.equal(await overview.locator('.mi-alert').count(), 0);
  await trend.getByText('查看日期').click();
  assert.ok((await rows.first().innerText()).includes(await total.innerText()));
  await snap('separate-periods');
  const bars = trend.locator('.recharts-bar-rectangle');
  assert.equal(await bars.count(), 24);
  await bars.last().hover();
  const tooltip = trend.locator('.recharts-tooltip-wrapper');
  await tooltip.getByText('2026-12-01 至 2026-12-31').waitFor();
  const amounts = await overview.locator('.mi-comparison .mi-total').allInnerTexts();
  assert.equal(amounts.length, 2);
  for (const value of amounts) {
    assert.ok((await tooltip.innerText()).includes(value));
    assert.ok((await rows.first().innerText()).includes(value));
  }
  fail = true;
  await topButton('刷新').click();
  await overview.getByRole('alert').waitFor();
  assert.equal(await rows.count(), 12);
  assert.equal(await bars.count(), 24);
  fail = false;
  await topButton('重试').click();
  await total.waitFor();
  user = 'another-user';
  await reload();
  await waitRows(30);
  assert.equal(await topButton('近7天').getAttribute('aria-pressed'),'true');
  assert.deepEqual(await selectedDates.allInnerTexts(),['近30天']);
  await p.clock.setFixedTime(new Date('2027-01-02T00:00:00Z'));
  await topButton('近7天').click();
  await total.waitFor();
  await topButton('本月').click();
  await total.waitFor();
  await p.clock.setFixedTime(new Date('2027-02-01T00:00:00Z'));
  await reload();
  await overview.getByText(/本月暂无已结束的账日/).waitFor();
  assert.equal(await topButton('近7天').getAttribute('aria-pressed'),'true');
  await topButton('刷新').click();
  await total.waitFor();
  await p.clock.setFixedTime(new Date('2027-02-02T00:00:00Z'));
  await reload();
  assert.equal(await topButton('本月').getAttribute('aria-pressed'),'true');
  assert.equal(await overview.getByLabel('总览开始日期').inputValue(),'2027-02-01');
  assert.ok(
    calls.every((c) => c.name === 'mobileIncomeDashboard' && ['scopes', 'summary'].includes(c.action)),
  );
  assert.deepEqual(errors, []);
});
