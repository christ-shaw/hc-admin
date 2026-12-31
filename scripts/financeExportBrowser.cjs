const assert = require('node:assert/strict');
const fs = require('node:fs');
const XLSX = require('xlsx');

async function verifyDownloads(page, platform) {
  const rrzu = platform === 'rrzu';
  const title = rrzu ? '人人租收支' : '赞晨租金收支';
  const names = rrzu ? ['收支汇总','收支流水','分期账单'] : ['租金汇总','交易流水','技术服务费','线下订单'];
  const button = page.getByRole('button',{ name:'导出 Excel' });
  const dialog = page.getByRole('dialog',{ name:'导出 Excel' });
  const start = page.getByLabel('开始日期',{exact:true});
  if (process.env.FINANCE_CSS) await page.addStyleTag({content:fs.readFileSync(process.env.FINANCE_CSS,'utf8')});
  await start.fill('2026-12-14');
  await page.getByLabel('结束日期',{exact:true}).fill('2026-12-15');
  assert.ok(await button.isDisabled());
  await page.getByRole('button',{name:'查询',exact:true}).click();
  let downloads = 0;
  page.on('download',()=>downloads++);
  await button.click();
  await dialog.getByText(/缺失日期.*2026-12-14/).waitFor();
  await dialog.getByRole('button',{ name:'取消' }).click();
  assert.equal(downloads,0);
  for (const [width,height] of [[1536,864],[1920,1080],[2560,1440],[3840,2160]]) {
    const details = width === 1920 || width === 3840;
    await page.setViewportSize({width,height});
    const grouping = width === 1536 ? '按日' : width === 2560 ? '区间合计' : '按月';
    await page.getByRole('group',{name:'汇总方式'}).getByRole('button',{name:grouping}).click();
    assert.ok(await page.locator('.mi-filter').evaluate(el => el.scrollWidth <= el.clientWidth));
    await button.click();
    await dialog.getByText(/2026-12-14 至 2026-12-15/).waitFor();
    await dialog.getByText(title,{exact:true}).waitFor();
    assert.doesNotMatch(await dialog.innerText(),/测试商户|demo|授权公司|授权商户/);
    if (details) await dialog.getByText('汇总＋全部明细',{exact:true}).click();
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().bottom<=innerHeight));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if (process.env.CAPTURE_UI && width===1920) await dialog.screenshot({path:'tmp/'+platform+'-export.png'});
    const next = page.waitForEvent('download');
    await dialog.getByRole('button',{name:'继续导出'}).click();
    const file = await next;
    assert.equal(file.suggestedFilename(),title+'_20261214-20261215_'+(details?'含明细':'仅汇总')+'.xlsx');
    if (process.env.CAPTURE_UI && width===1920) await file.saveAs('tmp/'+platform+'-test.xlsx');
    const wb = XLSX.readFile(await file.path(),{cellNF:true});
    assert.deepEqual(wb.SheetNames,details ? names : names.slice(0,1));
    const summary = XLSX.utils.sheet_to_json(wb.Sheets[names[0]],{header:1});
    assert.deepEqual(summary[0],[title]);
    assert.equal(summary[1][2],grouping);
    assert.ok(summary.some(row=>row[0]==='缺失日期' && row[1]==='2026-12-14'));
    assert.equal(summary.at(-1).at(-1),rrzu ? 3030 : 229);
    if (details) {
      const first = wb.Sheets[names[1]];
      assert.equal(typeof first[rrzu ? 'H2' : 'F2'].v,'number');
      assert.equal(first[rrzu ? 'H2' : 'F2'].z,'#,##0.00');
      if (rrzu) assert.equal(wb.Sheets['分期账单'].B23.v,'b21');
      else assert.equal(wb.Sheets['线下订单'].C2.v,'汇租机');
    }
    await dialog.waitFor({state:'hidden'});
    assert.equal(await start.inputValue(),'2026-12-14');
  }
  assert.equal(downloads,4);
}
module.exports = {verifyDownloads};
