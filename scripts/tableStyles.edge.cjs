// Run after npm run build. Optionally pass a directory containing the release index.html.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { build } = require('esbuild');
const { chromium } = require('./paijitang-local/node_modules/playwright');

test('TDesign 表格的奇偶行、固定列、勾选与异常提示保持一致', async t => {
  const root = path.resolve(__dirname, '..');
  const dir = path.resolve(process.argv[2] || path.join(root, 'dist'));
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const { outputFiles } = await build({
    stdin: { resolveDir: root, loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { Table } from 'tdesign-react';
      const columns = [
        {colKey:'row-select', type:'multiple', fixed:'left', width:50},
        {colKey:'name', title:'订单', width:540},
        {colKey:'status', title:'状态', width:160, fixed:'right'},
      ];
      const data = [1,2,3,4].map(id => ({id, name:'测试单 '+id, status:id>2?'异常':'正常'}));
      const props = {rowKey:'id', hover:true, columns, data,
        rowClassName:({row})=>row.id>2?'order-row-unreceived':''};
      createRoot(document.getElementById('app')).render(<>
        <Table {...props} stripe height={230} />
        <Table {...props} />
      </>);
    ` },
    jsx: 'automatic', bundle: true, write: false, outfile: 'table.js',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch({ channel:'msedge', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: {width:580,height:720} });
  await page.route(/^https?:/, route => route.abort());
  await page.setContent('<div id="app"></div>');
  for (const [, file] of html.matchAll(/href="\/(assets\/[^"]+\.css)"/g)) {
    await page.addStyleTag({path: path.join(dir, file)});
  }
  await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
  async function colors(row, selector) {
    // TDesign animates row background changes. Read the final state of the real transition.
    await row.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    return row.locator(selector).evaluateAll(elements => elements.map(el => getComputedStyle(el).backgroundColor));
  }
  async function check(row, hex, state, selector = 'td') {
    const rgb = 'rgb(' + hex.match(/../g).map(x => parseInt(x, 16)).join(', ') + ')';
    assert.deepEqual(await colors(row, selector), [rgb,rgb,rgb], state);
  }
  const tables = page.locator('#app > .t-table');
  await tables.nth(1).waitFor({timeout:5000});
  const edges = tables.first().locator('thead .t-table__cell--fixed-left-last, thead .t-table__cell--fixed-right-first');
  assert.deepEqual(await edges.evaluateAll(cells => cells.map(cell => getComputedStyle(cell, '::after').backgroundColor)),
    ['rgb(242, 246, 252)', 'rgb(242, 246, 252)'], '固定表头左右边缘');
  for (const table of await tables.all()) {
    const rows = table.locator('tbody > tr');
    await check(table, 'F2F6FC', '固定列表头', 'thead th');
    assert.ok(await table.locator('tbody .t-table__cell--fixed-right').count());
    for (const [i,row] of (await rows.all()).entries()) {
      const warning = i >= 2;
      await page.mouse.move(1,1);
      const initial = await colors(row,'td');
      if (warning) await check(row,'FFF7F7','异常行');
      await row.locator('td').nth(1).hover();
      await check(row,warning?'FFECEC':'F5F9FF','悬停');
      const toggle = row.locator('.t-checkbox');
      await toggle.click();
      await table.locator('tbody tr.t-table__row--selected').waitFor({timeout:3000});
      await check(row,warning?'FFE4E6':'E1ECFF','悬停已选行');
      await page.mouse.move(1,1);
      await check(row,warning?'FFE4E6':'EBF2FF','移开后保持选中');
      await toggle.click();
      await table.locator('tbody tr.t-table__row--selected').waitFor({state:'detached',timeout:3000});
      await page.mouse.move(1,1);
      assert.deepEqual(await colors(row,'td'),initial,'取消选中后恢复原色');
    }
  }
});
