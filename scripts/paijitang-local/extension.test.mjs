import {installTestSdk} from './sdk.fixture.mjs';
import {gunzipSync} from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, mkdir, writeFile, cp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dayAt, dueDay, nextAlarm, shiftDay, key } from '../../extensions/paijitang-wallet/calendar.js';
import { utils, write } from '../../extensions/paijitang-wallet/vendor/xlsx.mjs';
import { reconcile, verifyFlowPage } from '../../extensions/paijitang-wallet/reconcile.js';
const extension=fileURLToPath(new URL('../../extensions/paijitang-wallet/',import.meta.url));
const day=shiftDay(dayAt(),-1), company='测试公司甲';
const fields=['创建时间','收支类型','交易分类','收支金额(元)','状态','完成时间'];
function fixture(date, seller=company, amount='7.00') {
  const wb=utils.book_new();
  const add=(name,rows)=>utils.book_append_sheet(wb,utils.aoa_to_sheet(rows),name);
  const [y,m,d]=date.split('-').map(Number), t=date+' 10:00:00';
  add('账目总计',[[ '商家名称：'+seller,'账期时间：'+y+'年'+m+'月'+d+'日'],['其他调整总计','','-7.00']]);
  add('其他调整明细',[['账户调整时间','实收/实扣金额','费用类型','费用说明'],[t,'-3.50','物流费','订单 001'],[t,'-3.50','物流费','订单 001']]);
  const csv=Buffer.from(fields.join(',')+'\r\n'+[t,'支出','交易付款',amount,'成功',t].join(',')+'\r\n');
  return {xlsx:write(wb,{type:'buffer',bookType:'xlsx'}),csv,t};
}
test('按北京时间调度并隔离公司',()=>{
  const t=Date.parse('2026-12-01T07:59:59+08:00');
  assert.equal(dueDay(t),'2026-11-29');assert.equal(dueDay(t+1000),'2026-11-30');
  assert.equal(nextAlarm(t),t+1000);assert.notEqual(key(company,'day',day),key('乙','day',day));
});
test('按分对账、保留重复费用，拒绝错误公司、账期或流水',()=>{
  const {xlsx,csv,t}=fixture(day);
  const run=(w,c,who=company,date=day)=>reconcile(w,c,{company:who,start:date});
  const r=run(xlsx,csv);
  assert.equal(r.billCents,-700);assert.equal(r.matched,true);assert.equal(r.fees.length,2);
  assert.deepEqual(r.fees[0],r.fees[1]);assert.throws(()=>run(xlsx,csv,'错误'),/公司/);
  assert.throws(()=>run(xlsx,csv,company,shiftDay(day,-1)),/账期/);
  assert.equal(run(xlsx,fixture(day,company,'7.01').csv).differenceCents,1);
  const evidence={complete:true,rows:[[t,'支出','交易付款','- ￥7.00','成功',t]]};
  verifyFlowPage(r.flows,evidence);
  assert.throws(()=>verifyFlowPage([],evidence),/条数/);
  assert.throws(()=>run(xlsx,Buffer.from('error')),/表头/);
});
test('临时 Edge 运行官方按钮、实际下载与本地对账', {timeout:85000}, async()=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'wallet-export-'));
  const ext=path.join(temp,'extension'), profile=path.join(temp,'profile'), downloads=path.join(temp,'downloads');
  await cp(extension,ext,{recursive:true});
  await installTestSdk(ext);
  await mkdir(path.join(profile,'Default'),{recursive:true});await mkdir(downloads);
  await writeFile(path.join(profile,'Default','Preferences'), JSON.stringify({download:{default_directory:downloads,prompt_for_download:false}}));
  // Replace only the interactive OS directory grant. File bytes below are served
  // from the completed native download in this isolated profile's temp directory.
  await writeFile(path.join(ext,'archive.js'),"export const archiveName='拍机堂对账';export async function archiveHandle(){return (await navigator.storage.getDirectory()).getDirectoryHandle(archiveName,{create:true})} export const getArchive=archiveHandle; export async function archivedFile(root,rel){const bytes=await chrome.runtime.sendMessage({testFile:rel});return new Blob([new Uint8Array(bytes)])}");
  let ctx;
  try{
    const {chromium}=await import('playwright');
    ctx=await chromium.launchPersistentContext(profile,{executablePath:process.env.WALLET_TEST_BROWSER||'/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND','--disable-extensions-except='+ext,'--load-extension='+ext]});
    const control=await ctx.newCDPSession(ctx.pages()[0]);
    await control.send('Browser.setDownloadBehavior',{behavior:'default'});
    const w=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');

    const popup=await ctx.newPage();await popup.goto(new URL('popup.html',w.url()).href);
    // Use an extension page to serve the selected fixture files to its worker.
    await popup.exposeFunction('readArchived',async rel=>{
      assert.ok(rel.startsWith('拍机堂对账/') && !rel.includes('..'));
      return [...await readFile(path.join(downloads,rel))];
    });
    await popup.evaluate(()=>chrome.runtime.onMessage.addListener((m,_sender,reply)=>{
      if(!m.testFile)return;window.readArchived(m.testFile).then(reply);return true;
    }));
    let active=company,expired=false,files=fixture(day),available='100.00';
    async function uploads() {
      const calls=await popup.evaluate(()=>JSON.parse(localStorage.getItem('fixture-calls') || '[]'));
      return calls.map(({packed,view,action,...snapshot})=>({...snapshot,
        movement:JSON.parse(gunzipSync(Buffer.from(packed,'base64')))}));
    }
    const cashRow=[files.t,'支出','交易付款','- ￥7.00','成功',files.t];
    await ctx.route(/^https:\/\/(www\.paijitang\.com|pay-pc\.aihuishou\.com)\//,async route=>{
      const u=new URL(route.request().url());
      const html=s=>route.fulfill({contentType:'text/html;charset=utf-8',body:'<meta charset=utf-8>'+s});
      const hello='<header><span>你好，</span><span id="account-name"></span></header><nav>财务资金/交易账单</nav>'+
        '<script>setTimeout(()=>document.querySelector("#account-name").textContent='+JSON.stringify(active)+',500)</script>';
      if(expired)return html('密码登录');
      if(u.pathname==='/backend/wallet/funds')return html(hello+'<iframe id="wallet-iframe" src="/wallet/balance"></iframe>');
      if(u.pathname==='/wallet/balance')return html(`总资金（元）${available} 总可用资金（元）${available} 总不可用资金（元）0.00<p>买家资金：${available} 元 可用资金：${available} 元 冻结资金：0.00 元</p>卖家资金：0.00 元 可用资金：0.00 元 冻结资金：0.00 元`);
      const filters='<input value="'+day+'" onclick="document.querySelector(&quot;.ant-picker-dropdown&quot;).hidden=false"><input value="'+day+'"><button>查询</button>';
      const picker='<div class="ant-picker-dropdown" hidden><table><tbody><tr><td title="'+day+'">昨日</td><td class="ant-picker-cell-disabled" title="'+dayAt()+'">今日</td></tr></tbody></table></div>';
      if(u.pathname==='/backend/wallet/bill')return html(hello+filters+picker+'<button onclick="location.href=\'/test/bill.xlsx\'">导出整体账单表</button>');
      if(u.pathname==='/backend/wallet/records')return html(hello+'<iframe id="wallet-iframe" src="https://pay-pc.aihuishou.com/wallet/bill"></iframe>');
      if(u.pathname==='/wallet/bill')return html('<b role="tab" aria-selected="true">交易筛选</b><b>费用明细</b>'+filters+'<table><thead><tr>'+fields.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody><tr>'+cashRow.map(x=>'<td>'+x+'</td>').join('')+'</tr></tbody></table><button onclick="document.querySelector(\'#dl\').hidden=false">导 出</button><button id="dl" hidden onclick="location.href=\'/test/flow.csv\'">下载文件</button>');
      if(u.pathname.startsWith('/test/')){const bill=u.pathname.endsWith('xlsx');return route.fulfill({headers:{'content-type':bill?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv','content-disposition':'attachment; filename="'+(bill?'bill.xlsx':'flow.csv')+'"'},body:bill?files.xlsx:files.csv});}
      return route.abort();
    });
    await popup.locator('#username').fill('tester');
    await popup.locator('#password').fill('incorrect');
    await popup.locator('#toggle-pwd').click();
    assert.equal(await popup.locator('#password').getAttribute('type'),'text');
    await popup.locator('#password').press('Enter');
    await popup.locator('#loginStatus').filter({hasText:'用户名或密码有误'}).waitFor({timeout:8000}).catch(async error=>{throw Error(error.message+' 登录状态：'+await popup.locator('#loginStatus').textContent());});
    assert.equal(await popup.locator('#password').getAttribute('type'),'password');
    await popup.locator('#password').fill('test-only');
    await popup.locator('#login').click();
    await popup.locator('#account').filter({hasText:'tester'}).waitFor();
    assert.equal(await popup.locator('#loginScreen').isVisible(),false);
    const result=async(pattern)=>{await popup.waitForFunction(p=>new RegExp(p).test(document.querySelector('#status').textContent),pattern,{timeout:30000}).catch(async e=>{throw Error(e.message+' 状态 '+await popup.locator('#status').innerText()+' 下载 '+JSON.stringify(await popup.evaluate(async()=>(await chrome.downloads.search({})).map(x=>[x.filename,x.referrer,x.state,x.danger]))));});};
    await popup.locator('#name').filter({hasText:company}).waitFor();
    await popup.locator('#balance').filter({hasText:'可用资金 ¥100.00'}).waitFor();
    assert.equal((await uploads()).length,0);
    await popup.locator('#end').fill(day);
    await popup.locator('#reexport').click();await result('交易账单净变动');
    const saved=await popup.evaluate(k=>chrome.storage.local.get(k),key(company,'day',day));
    const report=saved[key(company,'day',day)];
    assert.equal(report.billCents,-700);assert.equal(report.version,3);
    assert.deepEqual(await readFile(path.join(downloads,report.files.bill)),files.xlsx);
    assert.deepEqual(Object.keys(report.files),['bill']);
    const prior=saved[key(company,'day',day)].files.bill;
    const liveKey=key(company,'funds','latest');
    const storedBalance=k=>popup.evaluate(async k=>(await chrome.storage.local.get(k))[k],k);
    const first=await storedBalance(liveKey);
    available='13,379.22';
    files=fixture(day,'另一个公司');
    await popup.locator('#run').click();await result('整体账单公司与本次采集公司不一致');
    assert.equal(await popup.evaluate(k=>chrome.storage.local.get(k).then(d=>d[k].files.bill),key(company,'day',day)),prior);
    const refreshed=await storedBalance(liveKey);
    assert.equal(refreshed.amounts.总可用资金,'13379.22');
    assert.ok(refreshed.capturedAt>first.capturedAt);
    assert.deepEqual(await storedBalance(key(company,'balance',dayAt(Date.parse(first.capturedAt)))),first);
    assert.match(await popup.locator('#balance').innerText(),/¥13379[.]22/);
    files=fixture(day);
    await popup.locator('#run').click();await result('未确认入库');
    const pendingKey=key(company,'xlsx-pending',day+'/'+day);
    assert.deepEqual(await storedBalance(pendingKey),(await uploads())[0]);
    assert.match(await popup.locator('#summary').innerText(),/已入库 0 天 · 待出账 0 天/);
    const retrySnapshot=(await uploads())[0];
    await popup.evaluate(()=>localStorage.setItem('fixture-accept','yes'));
    await popup.locator('#start').fill(day);
    await popup.locator('#end').fill(dayAt());
    await popup.getByRole('button',{name:'同步所选日期账单'}).click();await result('已同步采集时余额');
    await popup.locator('#summary').filter({hasText:'已入库 1 天 · 待出账 1 天'}).waitFor();
    const bookedRow=popup.locator('#rows tr').filter({hasText:day}).filter({hasText:'已入库'});
    assert.match(await bookedRow.innerText(),/¥-7\.00/);
    assert.ok(await popup.locator('#rows tr').filter({hasText:'待出账'}).isVisible());
    assert.deepEqual((await uploads())[1],retrySnapshot);
    await popup.locator('#run').click();await result('hc-admin 已入库.*本次可用资金');
    const batches=await uploads();
    assert.equal(batches.length,3);
    const lastBalance=await storedBalance(liveKey);
    assert.equal(batches[2].company,company);
    assert.equal(batches[2].reportDay,day);
    assert.deepEqual(batches[2].movement.observedBalance,lastBalance);
    assert.equal(batches[2].movement.days[0].expense,-700);
    assert.equal(await storedBalance(pendingKey),undefined);
    await popup.locator('#end').fill(day);
    await popup.getByRole('button',{name:'同步所选日期账单'}).click();
    await result('已同步采集时余额');
    assert.equal((await uploads()).length,4);
    await popup.locator('#summary').filter({hasText:'已入库 1 天 · 待出账 0 天 · 2 条账单'}).waitFor();
    const latestA=await storedBalance(liveKey);
    // An open popup still shows A. Its pending workbook must not upload after switching to B.
    await popup.evaluate(([id,pending])=>chrome.storage.local.set({[id]:pending}),[pendingKey,retrySnapshot]);
    active='测试公司乙';
    available='75.00';
    await popup.locator('#syncXlsx').click();
    await popup.locator('#identityStatus').filter({hasText:'账号已切换'}).waitFor();
    await popup.locator('#name').filter({hasText:active}).waitFor();
    await popup.locator('#balance').filter({hasText:'可用资金 ¥75.00'}).waitFor();
    assert.equal(await popup.locator('#rows tr').count(),0);
    assert.equal((await uploads()).length,4);
    assert.deepEqual(await storedBalance(pendingKey),retrySnapshot);
    files=fixture(day,active);
    await popup.locator('#run').click();
    await result('hc-admin 已入库.*测试公司乙');
    assert.equal((await uploads()).at(-1).company,active);
    assert.equal((await storedBalance(key(active,'funds','latest'))).amounts.总可用资金,'75.00');
    assert.deepEqual(await storedBalance(liveKey),latestA);
    active=company;
    available='1,288.50';
    await popup.reload();
    await popup.locator('#name').filter({hasText:company}).waitFor();
    await popup.locator('#balance').filter({hasText:'可用资金 ¥1288.50'}).waitFor();
    assert.equal((await uploads()).length,5);
    assert.equal(await popup.locator('#end').inputValue(),day);
    await popup.locator('#syncXlsx').click();
    await result('已同步采集时余额');
    await popup.waitForFunction(k=>chrome.storage.local.get(k).then(data=>!data[k]),pendingKey);
    assert.deepEqual((await uploads()).at(-1),retrySnapshot);
    // Exercise opt-in deletion only inside this test extension's private filesystem.
    const samples=await popup.evaluate(async ({company,day})=>{
      const {archiveHandle}=await import('./archive.js');
      const {statementHash}=await import('./statement-range.js');
      const root=await archiveHandle();
      const samples=[];
      for (const [owner,content] of [[company,'confirmed'],[company,'pending'],[company,'unverified'],['测试公司乙','confirmed']]) {
        let dir=root;
        const parts=[owner,day,crypto.randomUUID()];
        for (const part of parts) dir=await dir.getDirectoryHandle(part,{create:true});
        const bytes=new TextEncoder().encode(content);
        const file=await dir.getFileHandle('整体交易账单.xlsx',{create:true});
        const writer=await file.createWritable();
        await writer.write(bytes);
        await writer.close();
        samples.push({parts,hash:await statementHash(bytes)});
      }
      localStorage.setItem('fixture-confirmed',JSON.stringify({[company]:[samples[0].hash,samples[1].hash]}));
      await chrome.storage.local.set({[JSON.stringify([company,'xlsx-pending',day+'/'+day])]:
        {company,movement:{statementFile:{sha256:samples[1].hash}}}});
      return samples;
    },{company,day});
    const exists=()=>popup.evaluate(async samples=>{
      const root=await (await import('./archive.js')).archiveHandle();
      return Promise.all(samples.map(async ({parts})=>{
        let dir=root;
        for (const part of parts) dir=await dir.getDirectoryHandle(part);
        try {await dir.getFileHandle('整体交易账单.xlsx');return true;}
        catch(error){if(error.name==='NotFoundError')return false;throw error;}
      }));
    },samples);
    assert.equal(await popup.locator('#deleteExcels').isChecked(),false);
    await popup.locator('#clearCache').click();
    await popup.locator('#cacheStatus').filter({hasText:'已保留归档原件'}).waitFor();
    assert.deepEqual(await exists(),[true,true,true,true]);
    await popup.locator('#deleteExcels').check();
    await popup.locator('#clearCache').click();
    await popup.locator('#cacheStatus').filter({hasText:'已删除 1 份已入库 Excel，保留 2 份'}).waitFor();
    assert.deepEqual(await exists(),[false,true,true,true]);
    assert.ok(await storedBalance(pendingKey));
    expired=true;
    await popup.locator('#run').click();
    await popup.locator('#identityStatus').filter({hasText:'需要登录'}).waitFor();
    assert.equal(await popup.locator('#bound').isVisible(),false);
    await popup.locator('#clearCache').click();
    await popup.locator('#clearCache + #cacheStatus').filter({hasText:/已清理 \d+ 项缓存/}).waitFor();
    assert.ok(await popup.locator('#cacheStatus').evaluate(node=>node.getBoundingClientRect().bottom<=innerHeight+1));
    assert.equal(await storedBalance(liveKey),undefined);
    assert.equal(await storedBalance('walletEnabled'),true);
    await popup.locator('#logout').click();
    await popup.locator('#login').waitFor();
    assert.equal(await popup.locator('#clearCache').isVisible(),false);
    assert.equal(await storedBalance('hcAccount'),undefined);
    assert.equal(await popup.evaluate(()=>localStorage.getItem('fixture-user')),null);
    assert.ok(await popup.evaluate(()=>chrome.alarms.get('wallet-daily')));
  }finally{await ctx?.close();await rm(temp,{recursive:true,force:true});}
});

test('同一官方区间工作簿按入账时间拆日，跨日订单发货费只计一次',async()=>{
  const {readStatementRange}=await import('../../extensions/paijitang-wallet/statement-range.js');
  const start='2026-11-17',end='2026-11-19';
  const book=utils.book_new();
  const add=(name,rows)=>utils.book_append_sheet(book,utils.aoa_to_sheet(rows),name);
  add('账目总计',[['商家名称：'+company,'账期时间：2026年11月17日-2026年11月19日'],['买入二手物品支出','','-10.45'],['其他调整','','19.50']]);
  add('买入二手物品明细',[['订单号','物品编号','IMEI','物品金额','交易服务费','合计','付款/退款时间'],
    ['A','P','0011','-10.00','-0.45','-10.45',start+' 23:59:00']]);
  add('其他调整明细',[['费用类型','费用说明','实收/实扣金额','账户调整时间'],
    ['买家订单发货服务费','订单编号：A','-0.50','2026-11-18 00:01:00'],['充值','','20.00','2026-11-18 00:02:00']]);
  const bytes=write(book,{type:'buffer',bookType:'xlsx'});
  const {movement}=await readStatementRange(bytes,company,start,end);
  assert.deepEqual(movement.days.map(d=>[d.income,d.expense]),[[0,-1045],[2000,-50],[0,0]]);
  assert.equal(movement.orders[0].shipping.length,1);
  assert.equal(movement.orders[0].items[0].imei,'0011');
  assert.equal(movement.orders[0].net,-1095);
  await assert.rejects(readStatementRange(bytes,company,start,'2026-11-18'),/账期/);
});

test('平台确认未开放才计待出账，上传失败和无流水的已入库账期分别统计',async()=>{
  const {syncAvailableDates,dailyResult,rangeSummary}=await import('../../extensions/paijitang-wallet/range.js');
  const dates=['2026-11-27','2026-11-28'];
  const pending=[];
  await syncAvailableDates(...dates,async start=>{throw Error('平台暂未开放该账期 '+start);},day=>pending.push(day));
  assert.deepEqual(pending,dates);
  await assert.rejects(syncAvailableDates(...dates,async()=>{throw Error('上传超时');},()=>assert.fail()),/上传超时/);
  const local={bill:{bills:{}},capturedAt:'2026-11-29T00:00:00Z'};
  const receipt={capturedAt:local.capturedAt,income:0,expense:0};
  const days=[dailyResult(dates[0],null,local),dailyResult(dates[1],null,local,receipt),
    dailyResult('2026-11-29',null,{issue:'待出账'})];
  assert.deepEqual(rangeSummary(days,4),{booked:1,unpublished:1,unconfirmed:2,income:0,expense:0});
});
