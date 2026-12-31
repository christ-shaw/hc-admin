const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('./paijitang-local/node_modules/playwright');
const { readFileSync } = require('node:fs');
test('RRZU permission, coverage, details, paging, review, mobile and merchant isolation', async (t) => {
  const { outputFiles } = await build({
    outdir: 'tmp/rrzu-test',
    stdin: {
      resolveDir: path.join(__dirname, '..'),
      loader: 'tsx',
      contents: `
    import {createRoot} from 'react-dom/client'
    import {PermissionProvider,usePermission} from './src/contexts/PermissionContext'
    import {RrzuFinance} from './src/pages/RrzuFinance'
    function App(){
      const {status,canAccessPage}=usePermission()
      if(status!=='ready')return null
      return canAccessPage('/finance/rrzu-transactions')?<RrzuFinance/>:<p>无权限</p>
    }
    createRoot(document.getElementById('app')).render(<PermissionProvider><App/></PermissionProvider>)
  `,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'offline',
        setup(b) {
          b.onResolve({ filter: /\/cloudbase$/ }, () => ({ path: 'cloudbase', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `
    export const callFunction=window.hc,getCurrentPermissionUserPayload=async()=>({id:'user'})
    export const onAuthExpired=()=>{},offAuthExpired=()=>{},onAuthStateChanged=()=>{},offAuthStateChanged=()=>{}
   `,
          }));
        },
      },
    ],
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
  t.after(() => browser.close());
  const errors = [],
    calls = [];
  async function mount(actions, merchant = { id: 'a', label: '测试商户 A', detail: true, calculate: true }) {
    const p = await browser.newPage({ viewport: { width: 1320, height: 900 } });
    p.setDefaultTimeout(5000);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route('**/*', (r) => r.abort());
    await p.exposeFunction('hc', (name, input) => {
      if (name === 'getUserRole')
        return {
          success: true,
          data: { pagePermissions: ['/finance/rrzu-transactions'], actionPermissions: actions },
        };
      assert.equal(name, 'rrzuFinance');
      calls.push(input);
      const { action, scope, source, page, end } = input;
      const ok = (data) => ({ success: true, data });
      if (action === 'scopes') return ok([merchant]);
      assert.equal(scope, merchant.id);
      if (action === 'summary') {
        const total = {
          period: '合计',
          inflow: 380799,
          refund: 0,
          settled: 380799,
          share: 77799,
          returned: 0,
          netShare: 77799,
          beforeCoupon: 303000,
          coupon: 0,
          net: 303000,
          ledgerCount: 18,
          noPeriod: 2,
          excludedCount: 0,
          covered: 1,
          missing: 0,
          review: 1,
          pending: 0,
        };
        if (actions.includes('rrzu:export')) {
          Object.assign(total,{ledgerCount:1,billCount:21,review:0,missing:1,share:0,netShare:0,inflow:303000,settled:303000});
          return ok({total,exportKey:'current',rows:[{...total,period:end.slice(0,7)}],dates:[
            {day:input.start,status:'missing',net:null,version:null},{day:end,status:'published',net:303000,version:'ok'},
          ]});
        }
        return ok({
          total,
          rows: [{ ...total, period: end.slice(0, 7) }],
          dates: [
            {
              day: end,
              status: 'published',
              rule: 'rrzu-ledger-v1',
              net: 303000,
              version: 'ok',
            },
            {
              day: '2026-12-01',
              status: 'review',
              net: null,
              reviewVersion: 'check',
              updatedAt: 2,
              reason: 'unknown',
            },
          ],
        });
      }
      if (action==='exportStart' || action==='exportFinish') return ok({exportKey:'current'});
      if (action==='exportPage') {
        const ledger=source==='ledger';
        return ok({ day:input.day,version:input.version,source,page,pageSize:20,total:ledger?1:21,
          rows: ledger ? [{id:'txn',createdAt:input.day+' 08:00:00',order:'001',description:'账单租金结算',
            account:'租金账户',amount:303000,period:'1',problem:[]}] :
            Array.from({length:page===1?20:1},(_,i)=>({id:'b'+((page-1)*20+i+1),order:'001',period:String(i+1),
              billed:303000,paid:303000,settlement:303000,refunded:0,payStatus:'已支付',refundStatus:'无'})) });
      }
      if (action === 'retry') return ok({ queued: true });
      assert.equal(action, 'details');
      return ok({
        rows:
          source === 'ledger'
            ? [
                {
                  id: 'abc',
                  order: 'A',
                  description: '账单租金结算',
                  account: '直付通租金',
                  amount: 6958,
                  period: '1',
                  problem: [],
                },
              ]
            : [
                {
                  id: 'b' + page,
                  order: 'A',
                  period: '1',
                  billed: 7000,
                  paid: 7000,
                  settlement: 6440,
                  refunded: 0,
                },
              ],
        total: source === 'ledger' ? 1 : 21,
        pageSize: 20,
        page,
      });
    });
    await p.setContent('<div id="app"></div>');
    if (process.env.HC_TEST_CSS)
      await p.addStyleTag({ content: readFileSync(process.env.HC_TEST_CSS, 'utf8') });
    await p.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text});
    await p.addScriptTag({ content: outputFiles.find(f=>f.path.endsWith('.js')).text });
    return p;
  }
  const denied = await mount(['zanchen:read']);
  await denied.getByText('无权限').waitFor();
  assert.equal(calls.length, 0);
  const p = await mount(['rrzu:read', 'rrzu:detail', 'rrzu:calculate']);
  await p
    .getByText(/3,030.00/)
    .first()
    .waitFor();
  await p.getByRole('button', { name: '查看明细' }).click();
  await p.getByText('账单租金结算').waitFor();
  await p.getByRole('button', { name: '租金账单' }).click();
  await p.getByText('b1', { exact: true }).waitFor();
  await p.getByText('下一页').click();
  await p.getByText('b2', { exact: true }).waitFor();
  assert.equal(calls.at(-1).version, 'ok');
  await p.getByText('关闭明细').click();
  await p.getByRole('checkbox').check();
  assert.equal(await p.getByText('查看明细', { exact: true }).count(), 0);
  await p.getByText('待核明细').click();
  await p.getByText('账单租金结算').waitFor();
  assert.equal(calls.at(-1).version, 'check');
  p.once('dialog', dialog => dialog.dismiss());
  await p.getByText('重试核算').click();
  assert.equal(calls.some(c => c.action === 'retry'), false);
  p.once('dialog', dialog => dialog.accept());
  await p.getByText('重试核算').click();
  await p.getByText('待核明细').waitFor();
  assert.ok(calls.some((c) => c.action === 'retry' && c.updatedAt === 2));
  assert.equal(await p.getByLabel('授权商户').count(), 0);
  await p.close();
  const restricted = await mount(['rrzu:read','rrzu:detail','rrzu:calculate'],
    { id: 'b', label: '测试商户 B', detail: false, calculate: false });
  await restricted
    .getByText(/3,030.00/)
    .first()
    .waitFor();
  assert.equal(await restricted.getByText(/查看明细|待核明细|重试核算/).count(), 0);
  assert.equal(await restricted.getByText(/R企业租|#101/).count(), 0);
  await restricted.getByRole('button', { name: '按月' }).click();
  await restricted.getByText(/3,030.00/).first().waitFor();
  assert.equal(calls.at(-1).grain, 'month');
  await restricted.getByRole('button', { name: '按日' }).click();
  await restricted
    .getByText(/3,030.00/)
    .first()
    .waitFor();
  assert.equal(calls.at(-1).grain, 'day');
  assert.equal(calls.at(-1).scope, 'b');
  if (process.env.HC_TEST_CSS) {
    for (const width of [1320, 390, 320]) {
      await restricted.setViewportSize({ width, height: 880 });
      if (width === 390) {
        const start = await restricted.getByLabel('开始日期').boundingBox();
        const end = await restricted.getByLabel('结束日期').boundingBox();
        assert.equal(start.y, end.y);
        assert.ok(await restricted.locator('.rrzu-days').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        if (process.env.CAPTURE_UI) await restricted.screenshot({path:'tmp/人人租-390.png'});
      }
      assert.ok(
        await restricted.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'layout ' + width,
      );
    }
  }
  assert.equal(await restricted.getByRole('button',{name:'导出 Excel'}).count(),0);
  const summaryOnly=await mount(['rrzu:read','rrzu:export']);
  await summaryOnly.getByRole('button',{name:'导出 Excel'}).click();
  assert.equal(await summaryOnly.getByRole('radio').count(),1);
  await summaryOnly.close();
  const exported=await mount(['rrzu:read','rrzu:detail','rrzu:export']);
  await require('./financeExportBrowser.cjs').verifyDownloads(exported,'rrzu');
  assert.deepEqual(errors, []);
});
