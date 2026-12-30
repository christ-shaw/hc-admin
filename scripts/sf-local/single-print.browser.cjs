// Run against npm run dev:sf-ui. All shipping requests go to the local in-memory backend.
const assert = require('node:assert/strict');
const { chromium } = require('../paijitang-local/node_modules/playwright');
const origin = `http://127.0.0.1:${Number(process.env.SF_UI_PORT || 5192)}`;

async function check(browser, scenario) {
  const windows = scenario.startsWith('win');
  const context = await browser.newContext({
    userAgent: windows ? 'Mozilla/5.0 (Windows NT 10.0) Chrome/130' : 'Mozilla/5.0 (Macintosh) Chrome/130',
    viewport: { width: 1600, height: 960 },
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const calls = [];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await context.request.post(origin + '/__sf-local', { data: { name: 'reset' } });
    await page.addInitScript(mode => {
      const platform = mode.startsWith('win') ? 'Windows' : 'macOS';
      Object.defineProperty(navigator, 'userAgentData', { value: { platform } });
      Object.defineProperty(navigator, 'platform', { value: platform === 'Windows' ? 'Win32' : 'MacIntel' });
      window.jobs = [];
      if (mode === 'win-timeout') {
        const original = window.setTimeout;
        window.setTimeout = (fn, ms, ...args) => original(fn, ms === 45000 ? 150 : ms, ...args);
      }
      if (mode === 'blocked') window.open = () => null;
      if (mode === 'win-saved') localStorage.setItem('sf.print.printer.sandbox', 'B');
      window.SCPPrint = class {
        constructor({ callback }) { queueMicrotask(() => callback({ code: 1 })); }
        getPrinters(done) {
          const names = ['win-saved', 'win-select'].includes(mode) ? ['A', 'B'] : ['A'];
          done({ code: 1, printers: names.map((name, index) => ({ name, index })) });
        }
        setPrinter(name) { this.name = name; }
        print(data, done) {
          window.jobs.push(this.name);
          if (mode === 'win-timeout') return;
          done({ code: 1, requestID: data.requestID });
        }
      };
    }, scenario);
    await page.route('**/__sf-local', async route => {
      const { name, data } = route.request().postDataJSON();
      calls.push(['manageSfPluginPrint', 'manageSfShipment'].includes(name) ? data.action : name);
      if (name === 'querySfExpressOrders' && scenario === 'stale' && calls.filter(n => n === name).length > 1) {
        const response = await route.fetch();
        const json = await response.json();
        json.data.find(r=>r.order.onlineOrderNumber==='LOCAL-001').order.consignee = '变更后的收件人';
        return route.fulfill({json});
      }
      if (scenario === 'apply-failed' && name === 'applySfExpress') {
        return route.fulfill({ json: { success: false, errMsg: '模拟申请失败' } });
      }
      if (scenario === 'mixed' && name === 'printSfWaybill' && calls.filter(n => n === name).length === 2) {
        return route.fulfill({ json: { success: false, errMsg: '模拟补打失败' } });
      }
      if (scenario === 'failure' && name === 'printSfWaybill' && calls.filter(n => n === name).length === 1) {
        return route.fulfill({ json: { success: false, errMsg: '模拟打印失败' } });
      }
      if ((scenario === 'conflict' || (scenario === 'mixed' && data.sourceOrderId === 'demo-order-1')) && name === 'applySfExpress') {
        const response = await route.fetch();
        return route.fulfill({ json: { ...await response.json(), outboundSync: { action: 'conflict', existingTrackingNumber: 'OTHER' } } });
      }
      if (scenario === 'win-disabled' && name === 'manageSfPluginPrint') {
        return route.fulfill({ json: { success: true, pluginPrintEnabled: false } });
      }
      return route.continue();
    });
    await page.goto(origin + '/sf-express' + (scenario === 'no-print-permission' ? '?noPrint' : scenario === 'readonly' ? '?readonly' : ''));
    const row = page.locator('tr').filter({ has: page.getByText('LOCAL-001', { exact: true }) }).first();
    const button = name => page.getByRole('button', { name, exact: true }).first();
    if (scenario === 'mobile') {
      await page.setViewportSize({width:390,height:844});
      await page.getByText('寄件信息',{exact:true}).first().waitFor();
      await row.waitFor();
      assert.ok(await row.evaluate(el => el.getBoundingClientRect().right <= innerWidth+1));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if (process.env.CAPTURE_UI) await page.screenshot({path:'tmp/顺丰-390.png'});
      console.log('mobile ok');
      return;
    }
    if (scenario === 'stale' || scenario === 'existing') {
      await row.locator('.t-checkbox').click();
      await page.locator('tr').filter({hasText:'LOCAL-003'}).locator('.t-checkbox').click();
      const merge = page.locator('.t-button').filter({hasText:'合并出单（2）'}).first();
      await merge.waitFor();
      assert.ok(await merge.evaluate(el=>el.matches(':disabled,.t-is-disabled,[aria-disabled=true]')));
      await button('逐单生成并打印（2）').click();
      if (scenario === 'stale') {
        await page.getByText(/已变化，请重新勾选/).first().waitFor();
        assert.ok(!calls.includes('applySfExpress'));
      } else {
        await button('生成并继续打印（2）').click();
        const print = button('免插件批量打印（2）');
        await print.waitFor();
        assert.equal(calls.filter(n=>n==='applySfExpress').length,1);
        let warning = '';
        page.once('dialog',d=>{warning=d.message();return d.dismiss();});
        await print.click();
        assert.match(warning,/补打/);
      }
      assert.ok(!calls.includes('printSfWaybill'));
      assert.deepEqual(errors,[]);
      console.log(scenario,'ok');
      return;
    }
    if (scenario === 'readonly') {
      await row.waitFor();
      assert.equal(await page.getByRole('button', { name: /生成顺丰单|打印|补打/ }).count(), 0);
      assert.equal(await page.locator('tr .t-checkbox:not(.t-is-disabled)').count(), 0);
      console.log('readonly ok');
      return;
    }
    if (scenario === 'mixed') {
      await row.locator('.t-checkbox').click();
      await page.locator('tr').filter({ hasText: 'LOCAL-002' }).locator('.t-checkbox').click();
      await button('逐单生成并打印（2）').click();
      await button('生成并继续打印（2）').click();
      await page.getByText(/已生成 1 张面单并打开系统打印窗口/).first().waitFor();
      assert.equal(calls.filter(name => name === 'printSfWaybill').length, 1);
      const dialog = page.locator('.t-dialog:visible').filter({hasText:'批量打印顺丰面单'});
      assert.match(await dialog.innerText(), /LOCAL-002/);
      assert.doesNotMatch(await dialog.innerText(), /LOCAL-001/);
      // 首次打印成功、第二次补打失败后，第三次仍需确认。取消时不发请求。
      for (const proceed of [true, false]) {
        const confirmation = page.waitForEvent('dialog').then(async prompt => {
          assert.match(prompt.message(), /确认继续补打/);
          await (proceed ? prompt.accept() : prompt.dismiss());
        });
        await dialog.getByRole('button', { name: /再次免插件批量打印/ }).click();
        await confirmation;
        if (proceed) await dialog.getByText(/面单生成失败/).first().waitFor();
      }
      assert.equal(calls.filter(name => name === 'printSfWaybill').length, 2);
      await dialog.locator('.t-dialog__close').click();
      await page.getByText(/待出库记录已有单号 OTHER/).waitFor();
      assert.equal(calls.filter(name => name === 'applySfExpress').length, 2);
      assert.deepEqual(errors, []);
      console.log('mixed ok');
      return;
    }
    if (scenario === 'reprint') {
      await page.locator('tr').filter({hasText:'LOCAL-003'}).getByText('补打',{exact:true}).click();
      await page.getByText(/已有打印记录/).first().waitFor();
      const reprint = button('免插件补打');
      for (const proceed of [false, true]) {
        const confirmation = page.waitForEvent('dialog').then(async dialog => {
          assert.match(dialog.message(), /确认继续补打/);
          await (proceed ? dialog.accept() : dialog.dismiss());
        });
        await reprint.click();
        await confirmation;
        if (!proceed) assert(!calls.includes('printSfWaybill'));
      }
      await page.getByText(/丰密面单已生成/).first().waitFor();
      assert.equal(calls.filter(name => name === 'printSfWaybill').length, 1);
      assert(!calls.includes('applySfExpress'));
      assert.deepEqual(errors, []);
      console.log('reprint ok');
      return;
    }
    await row.getByText('生成顺丰单', { exact: true }).click();
    const appendFirst = scenario === 'append-first';
    await button(appendFirst ? '仅生成单号' : scenario === 'no-print-permission' ? '确认下单' : '确认下单并打印').click();
    if (appendFirst) {
      await row.getByText('申请成功', { exact: true }).waitFor();
      assert.equal(context.pages().length, 1);
      assert.equal(calls.includes('printSfWaybill'), false);
      await row.getByText('更多', { exact: true }).click();
      await page.getByText('追加订单', { exact: true }).click();
      const dialog = page.locator('.t-dialog').filter({ hasText: '追加订单到顺丰包裹' });
      await dialog.locator('tr').filter({ hasText: 'LOCAL-002' }).locator('.t-checkbox').click();
      await dialog.getByText(/已核对所选订单/).click();
      await dialog.getByText('确认追加（1）', { exact: true }).click();
      await row.getByText(/2 张订单/).waitFor();
      assert.equal(calls.filter(n => n === 'appendOrders').length, 1);
      assert.equal(calls.includes('printSfWaybill'), false);
      await row.getByText('打印', { exact: true }).click();
      await button('免插件打印').click();
    } else if (scenario === 'no-print-permission') {
      await row.getByText('申请成功', { exact: true }).waitFor();
    } else if (scenario === 'apply-failed') {
      await page.getByText('模拟申请失败').first().waitFor();
    } else if (scenario === 'blocked') {
      await page.getByText(/打印窗口被拦截/).first().waitFor();
    } else if (scenario === 'conflict') {
      await page.getByText(/已暂停打印/).first().waitFor();
    } else if (scenario === 'win-timeout') {
      await page.getByText(/打印结果未确认/).first().waitFor();
      assert.deepEqual(await page.evaluate(() => window.jobs), ['A']);
      assert.equal(calls.includes('printSfWaybill'), false);
      console.log('win-timeout ok');
      return;
    } else if (scenario === 'win-select') {
      await page.getByText(/请选择打印机，再点击/).waitFor();
    } else if (scenario === 'win-disabled') {
      await page.getByText('当前环境未开启').first().waitFor();
      await button('免插件打印').click();
    } else if (windows) {
      await page.getByText(/面单已发送到打印机/).first().waitFor();
    } else if (scenario === 'failure') {
      await page.getByText(/补打/).first().waitFor();
      await row.getByText('打印', { exact: true }).click();
      await button('免插件打印').click();
    }
    const expectsPdf = ['mac', 'failure', 'win-disabled', 'append-first'].includes(scenario);
    if (expectsPdf) await page.getByText(/面单已打开|丰密面单已生成/).first().waitFor({ timeout: 4500 }).catch(async error => {
      console.error(scenario, calls, errors, await page.locator('body').innerText().then(s => s.slice(-300)));
      throw error;
    });
    await page.waitForLoadState('networkidle');
    if (!expectsPdf) assert.equal(context.pages().length, 1);
    assert.deepEqual(errors, []);
    assert.equal(calls.filter(n => n === 'applySfExpress').length, scenario === 'blocked' ? 0 : 1);
    assert.equal(calls.filter(n => n === 'printSfWaybill').length, scenario === 'failure' ? 2 : Number(expectsPdf));
    const printers = scenario === 'win-saved' ? ['B'] : scenario === 'win-one' ? ['A'] : [];
    assert.deepEqual(await page.evaluate(() => window.jobs), printers);
    assert.equal(calls.filter(n => n === 'record').length, printers.length);
    console.log(scenario, 'ok');
  } finally { await context.close(); }
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.SF_TEST_CHROMIUM });
  try {
    for (const mode of ['stale', 'existing', 'mobile', 'mixed', 'reprint', 'win-timeout', 'readonly', 'append-first', 'mac', 'failure', 'conflict', 'blocked', 'win-one', 'win-saved', 'win-select', 'win-disabled', 'apply-failed', 'no-print-permission']) {
      await check(browser, mode);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
