import {installTestSdk} from './sdk.fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {build} from 'esbuild';
import {dayAt,shiftDay} from '../../extensions/paijitang-wallet/calendar.js';

test('HC 菜单通过扩展读取真实 DOM 的双日交易账单，公司切换不混用余额', {timeout:90000}, async()=>{
  const source=fileURLToPath(new URL('../../extensions/paijitang-wallet/',import.meta.url));
  const profile=await mkdtemp(path.join(tmpdir(),'hc-wallet-test-'));
  const ext=path.join(profile,'wallet-extension');
  await cp(source,ext,{recursive:true});
  await installTestSdk(ext);
  const today=dayAt(), yesterday=shiftDay(today,-1);
  let ctx;
  try {
    ctx=await chromium.launchPersistentContext(profile,{
      executablePath:process.env.WALLET_TEST_BROWSER||'/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND','--disable-extensions-except='+ext,'--load-extension='+ext]
    });
    const bundle=await build({bundle:true,write:false,loader:{'.css':'empty'},jsx:'automatic',format:'iife',
      stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {PaijitangWallet} from './src/pages/PaijitangWallet';
        createRoot(document.getElementById('root')).render(<PaijitangWallet/>);
      `},
      plugins:[{name:'fixture',setup(b){
        b.onResolve({filter:/lib\/cloudbase$|^\.\/cloudbase$|contexts\/PermissionContext$/},a=>({path:a.path,namespace:'fixture'}));
        b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:a.path.includes('PermissionContext')?
          'export const usePermission=()=>({can:()=>true,pagePermissions:[]});':`
          const rows=new Map(JSON.parse(localStorage.getItem("test-wallet")||"[]"));
          export async function callFunction(_,p){
            if(p.action==='sync'){rows.set(p.company,{company:p.company,balance:p.balance,packed:p.packed});localStorage.setItem("test-wallet",JSON.stringify([...rows]));return {success:true}}
            if(p.action==='companies')return {success:true,companies:[...rows.keys()]};
            const r=rows.get(p.company);
            if(p.action==='month'){
              const t=r?.balance.capturedAt;
              if(!t)return {success:true,days:[]};
              const today=new Date(Date.parse(t)+8*3600000).toISOString().slice(0,10);
              const y=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
              const days=[{day:today,balance:r.balance,net:-115,reportDay:r.packed?today:undefined}];
              if(r.packed) days.push({day:y,close:10115,reportDay:today});
              return {success:true,days:days.filter(d=>d.day.startsWith(p.month))};
            }
            return {success:true,snapshot:r && (p.view==='balance' || r.packed)?{...r,packed:p.view==='movement'?r.packed:null}:null}
          }`}));
      }}]});
    let company='公司甲', extraRequests=0, billCount=0;
    const filters=day=>'<input value="'+day+'"><input value="'+day+'"><button>查询</button>';
    const dateFilters=day=>filters(shiftDay(day,-1))+
      '<div hidden class="ant-picker-dropdown"><table><tbody><tr><td title="'+day+'">'+Number(day.slice(-2))+'</td></tr></tbody></table></div>'+
      '<script>const start=document.querySelector("input"),picker=document.querySelector(".ant-picker-dropdown");'+
      'start.onfocus=()=>{picker.hidden=false};let endpoints=0;picker.querySelector("td").onclick=e=>{'+
      'document.querySelectorAll("input")[endpoints++].value=e.currentTarget.title;if(endpoints===2)picker.hidden=true;};</script>';
    const table=(headers,rows)=>'<table><thead><tr>'+headers.map(s=>'<th>'+s+'</th>').join('')+'</tr></thead><tbody>'+
      rows.map(r=>'<tr>'+r.map(s=>'<td>'+s+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
    await ctx.route(/^https:\/\/(?:hc-admin-4s3.pages.dev|www.paijitang.com)\//,async route=>{
      const url=new URL(route.request().url());
      const hello='<p>你好，'+company+'</p>';
      const html=body=>route.fulfill({contentType:'text/html;charset=utf-8',body:'<meta charset=utf-8>'+body});
      if(url.hostname==='hc-admin-4s3.pages.dev') {
        if(url.pathname==='/fixture.js') return route.fulfill({contentType:'text/javascript',body:Buffer.from(bundle.outputFiles[0].contents)});
        return html('<div id="root"></div><script src="/fixture.js"></script>');
      }
      if(url.pathname==='/backend/wallet/funds') return html(hello+'<iframe id="wallet-iframe" src="/wallet/balance"></iframe>');
      if(url.pathname==='/wallet/balance') return html('总资金（元）'+(company==='公司甲'?'100.00':'500.00')+' 总可用资金（元）100.00 总不可用资金（元）0.00<p>买家资金：80.00 元 可用资金：80.00 元 冻结资金：0.00 元</p>卖家资金：20.00 元 可用资金：20.00 元 冻结资金：0.00 元');
      if(['/backend/wallet/records','/backend/settlement/list/paid'].includes(url.pathname)){extraRequests++;return route.abort();}
      if(url.pathname==='/backend/wallet/bill') {
        const day=billCount++===1?yesterday:today;
        const kinds=['二手物品买入','二手物品卖出','维修物品','其他调整'];
        const tables=[
          table(['付款/退款时间','下单时间','订单号','物品编号','IMEI','物品名称','交易类型','物品金额','交易服务费','合计'],[[day+' 00:02:00',yesterday+' 00:01:00','OD1',day,'0011','手机','交易','-1.00','-0.10','-1.10']]),
          table(['结算/扣款时间','合计'],[]),table(['时间','换屏服务费'],[]),
          table(['账户调整时间','费用类型','费用说明','实收/实扣金额'],[[day+' 00:04:00','买家订单发货服务费','订单编号：OD1','-0.05']])
        ];
        return html(hello+dateFilters(day)+kinds.map((k,i)=>'<button role="tab" aria-selected="'+!i+'">'+k+'</button>').join('')+
          '<div class="ant-table-wrapper"><main>'+tables[0]+'</main><span id="empty"></span></div><script>const tables='+JSON.stringify(tables)+';const tabs=[...document.querySelectorAll("[role=tab]")];tabs.forEach((b,i)=>b.onclick=()=>{tabs.forEach(x=>x.setAttribute("aria-selected",String(x===b)));document.querySelector("main").innerHTML=tables[i];document.querySelector("#empty").textContent=i===1||i===2?"暂无数据":"";});</script>');
      }
      return route.abort();
    });
    const page=await ctx.newPage();
    await page.goto('https://hc-admin-4s3.pages.dev/');
    const collect=view=>page.evaluate(view=>new Promise(resolve=>{
      window.addEventListener('hc-wallet-result',e=>resolve(e.detail),{once:true});
      window.dispatchEvent(new CustomEvent('hc-wallet-request',{detail:{id:'test',view}}));
    }),view);
    const result=await collect('movement');
    assert.ok(result.data,result.error);
    assert.equal(result.data.company,'公司甲');
    assert.equal(result.data.movement.totalClose,10115);
    assert.equal(result.data.movement.days[1].expense,-115);
    assert.equal(result.data.movement.orders[0].shipping.length,2);
    assert.equal(result.data.movement.yesterdayPurchases.lateDebits,-115);
    company='公司乙';
    const other=await collect('balance');
    assert.equal(other.data.company,company);
    assert.equal(other.data.balance.amounts.总资金,'500.00');
    assert.equal(other.data.movement,undefined);
    company='公司甲'; billCount=0;
    await page.getByRole('button',{name:'同步本浏览器账户'}).click();
    const todayCell=page.getByRole('button',{name:today+' · 采集余额 100.00 元 · 净变动 -1.15 元'});
    await todayCell.waitFor();
    assert.equal(await todayCell.getAttribute('data-tone'),'negative');
    await page.locator('summary').filter({hasText:'OD1'}).click();
    await page.getByRole('cell',{name:'0011',exact:true}).first().waitFor();
    billCount=0;
    company='公司乙';
    await page.getByRole('button',{name:'同步本浏览器账户'}).click();
    await page.getByRole('button',{name:today+' · 采集余额 500.00 元 · 净变动 -1.15 元'}).waitFor();
    await page.getByRole('combobox').selectOption('公司甲');
    await page.waitForFunction(()=>!document.body.textContent.includes('¥500.00') && document.body.textContent.includes('¥100.00'));
    // Scheduled uploads use the extension session independently of the admin tab.
    await page.evaluate(()=>localStorage.removeItem('test-wallet'));
    billCount=0;
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    await page.close();
    const popup=await ctx.newPage();
    await popup.goto(new URL('popup.html',worker.url()).href);
    await popup.locator('#username').fill('tester');
    await popup.locator('#password').fill('test-only');
    await popup.locator('#login').click();
    await popup.locator('#account').filter({hasText:'tester'}).waitFor();
    await popup.evaluate(()=>localStorage.setItem('fixture-accept','yes'));
    await popup.locator('#end').fill(yesterday);
    await popup.reload();
    await popup.locator('#reexport').waitFor();
    assert.equal(await popup.locator('#end').inputValue(),yesterday);
    await popup.locator('#end').fill(shiftDay(yesterday,-1));
    await popup.waitForFunction(()=>document.querySelector('#syncXlsx').disabled);
    assert.match(await popup.locator('#summary').innerText(),/不能早于/);
    billCount=-1; // scheduled company detection precedes the dual-day collection
    await popup.close();
    await worker.evaluate(async today=>{
      const realNow=Date.now.bind(Date);
      const offset=Date.parse(today+'T12:00:00+08:00')-realNow();
      Date.now=()=>realNow()+offset;
      await chrome.alarms.create('wallet-daily',{delayInMinutes:0.01});
    },today);
    const key=JSON.stringify([company,'hc-sync','state']);
    for(let i=0;i<600 && !(await worker.evaluate(async k=>(await chrome.storage.local.get(k))[k]?.lastUpload, key));i++){
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    const saved=await worker.evaluate(async k=>(await chrome.storage.local.get(k))[k],key);
    const reopened=await ctx.newPage();
    await reopened.goto(new URL('popup.html',worker.url()).href);
    await reopened.locator('#account').filter({hasText:'tester'}).waitFor();
    const scheduledBatch=await reopened.evaluate(()=>JSON.parse(localStorage.getItem('fixture-calls')).at(-1));
    assert.equal(scheduledBatch?.company,company);
    assert.ok(scheduledBatch?.packed);
    assert.deepEqual(saved.pending,[]);
    assert.equal(saved.completeDay,today);
    assert.equal(saved.lastUpload.complete,true);
    assert.equal(extraRequests,0);
  } finally {await ctx?.close();await rm(profile,{recursive:true,force:true});}
});
