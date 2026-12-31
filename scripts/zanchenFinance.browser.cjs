const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('./paijitang-local/node_modules/playwright');
const { build } = require('esbuild');

test('财务角色入口、三类明细、缺口和失效快照均使用已发布数据',async t=>{
  const {outputFiles}=await build({
    outdir: 'tmp/zanchen-test',
    stdin:{loader:'tsx',resolveDir:path.join(__dirname,'..'),contents:`
      import {createRoot} from 'react-dom/client';
      import {PermissionProvider,usePermission} from './src/contexts/PermissionContext';
      import {DictionaryProvider} from './src/contexts/DictionaryContext';
      import {ZanchenTransactions} from './src/pages/ZanchenTransactions';
      function Gate() {
        const {status,canAccessPage}=usePermission();
        if (status!=='ready') return null;
        return canAccessPage('/finance/zanchen-transactions') ? <ZanchenTransactions/> : <p>禁止访问</p>;
      }
      createRoot(document.getElementById('app')).render(<PermissionProvider><DictionaryProvider><Gate/></DictionaryProvider></PermissionProvider>);
    `},bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'offline',setup(b){
      b.onResolve({filter:/\/cloudbase$/},()=>({path:'cloudbase',namespace:'mock'}));
      b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:`
        export const callFunction=window.hc, getCurrentPermissionUserPayload=async()=>({id:'fixture'});
        export const onAuthExpired=()=>{},offAuthExpired=()=>{},onAuthStateChanged=()=>{},offAuthStateChanged=()=>{};
      `}));
    }}],
  });
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true});
  t.after(()=>browser.close());
  const calls=[];
  let expired=false, expiresAt;
  async function mount(pagePermissions,actionPermissions,transport) {
    const page=await browser.newPage();
    page.setDefaultTimeout(4500);
    await page.exposeFunction('hc',(name,input)=>{
      if (name==='getDictionaries') return {success:true,data:{},groups:[]};
      if (name==='getUserRole') return {success:true,data:{pagePermissions,actionPermissions}};
      assert.equal(name,'manageZanchenTransactions');
      if (transport) return transport(input);
      calls.push(input);
      const {action,companyId,start,end,granularity,metric,page,pageSize,snapshotId}=input;
      if (action==='scopes') return {success:true,data:{financeCompanies:['demo']}};
      assert.equal(companyId,'demo');
      if (action==='summary') {
        const total={period:'合计',coveredDays:1,missingDates:[],reviewDates:[],partialDates:[{date:end,coveredUntil:end+'T03:00:00Z'}],
          overlapCount:1,overlapCents:400,platformRentCents:10000,offlineRentCents:400,paymentCostCents:80,bigOrderCostCents:200,actualRentCents:10120};
        return {success:true,data:{start,end,granularity,snapshotId:'fixed',expiresAt,total,calculations:[],rows:[{...total,period:end.slice(0,7)}]}};
      }
      assert.equal(action,'list');
      assert.equal(snapshotId,'fixed');
      if (expired) return {success:false,errMsg:'明细快照已失效，请重新查询汇总'};
      const range=calls.find(r=>r.action==='summary');
      const source=input.source || (metric==='offlineRentCents'?'hc':metric==='bigOrderCostCents'?'bill':'trade');
      const row={bizDate:range.end,sourceId:'1',included:true,amountCents:10000,description:'账单租金'};
      if (source==='hc') Object.assign(row,{amountCents:400,serialNumber:42,productName:'续期租金',salesChannel:'huizuji',flags:['overlap']});
      if (source==='bill') Object.assign(row,{amountCents:-200,description:'技术服务费扣费'});
      const rows=[row];
      if (source==='trade' && !metric) rows.push({...row,sourceId:'2',included:false,description:'押金',reason:'nonRent'});
      return {success:true,data:{start:range.start,end:range.end,source,page,pageSize,snapshotId,total:rows.length,rows}};
    });
    await page.setContent('<div id="app"></div>');
    await page.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text});
    await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
    return page;
  }
  const route=['/finance/zanchen-transactions'];
  for (const [pages,actions] of [[['/settings'],['zanchen:read']],[route,['zanchen:detail']]]) {
    const blocked=await mount(pages,actions);
    await blocked.getByText('禁止访问').waitFor();
    await blocked.close();
  }
  assert.equal(calls.length,0);
  const limited=await mount(route,['zanchen:read']);
  await limited.getByRole('table',{name:'租金汇总'}).waitFor();
  assert.equal(await limited.getByRole('region',{name:'来源明细'}).count(),0);
  assert.deepEqual(calls.map(c=>c.action),['scopes','summary']);
  await limited.getByText(/部分覆盖 1 天/).waitFor();
  await limited.getByRole('region',{name:'独立核算'}).waitFor();
  assert.equal(await limited.getByRole('button',{name:/创建任务|批量补采|重新核算/}).count(),0);
  assert.deepEqual(calls.map(c=>c.action),['scopes','summary']);
  assert.equal(await limited.getByRole('button',{name:'导出 Excel'}).count(),0);
  await limited.close();
  calls.length=0;
  const page=await mount(route,['zanchen:read','zanchen:detail']);
  const table=page.getByRole('table',{name:'租金明细'});
  await table.getByText('未计入 · 非租金').waitFor();
  await page.getByText(/疑似线上线下重合 1 笔/).waitFor();
  await page.getByText(/仅统计至/).waitFor();
  await page.getByRole('button',{name:/合计 线下收租金/}).click();
  await table.getByText('汇租机').waitFor();
  assert.equal(calls.at(-1).metric,'offlineRentCents');
  await page.getByRole('button',{name:'技术服务费',exact:true}).click();
  await table.getByText('技术服务费扣费').waitFor();
  expired=true;
  await page.getByRole('button',{name:'交易流水',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'快照已失效'}).waitFor();
  assert.equal(await table.count(),0);
  assert.equal(calls.filter(c=>c.action==='summary').length,1);
  assert.ok(calls.every(c=>['scopes','summary','list'].includes(c.action)));
  expired=false;
  expiresAt=new Date(Date.now()-1000).toISOString();
  const count=calls.length;
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'快照已失效'}).waitFor();
  assert.deepEqual(calls.slice(count).map(c=>c.action),['summary']);

  const {manage}=require('../cloud_functions/manageZanchenTransactions/management');
  // Python protocol, independent of any device, against real HC management + calculation code.
  const {setup,groups,bizDate}=require('./zanchenCalculationFixture.cjs');
  const calc=setup();
  const original=await calc.upload();
  assert.equal(await calc.run(original),'published');
  let revoked=false;
  const exporter=await mount(route,['zanchen:read','zanchen:detail','zanchen:export'],input=>
    manage(input,{...calc.user,exportCompanies:revoked && input.action==='exportFinish'?[]:['demo']},calc.options.transact));
  await require('./financeExportBrowser.cjs').verifyDownloads(exporter,'zanchen');
  revoked=true;
  await exporter.getByRole('button',{name:'导出 Excel'}).click();
  await exporter.getByRole('button',{name:'继续导出'}).click();
  await exporter.getByRole('dialog').getByRole('alert').filter({hasText:'无租金导出权限'}).waitFor();
  await exporter.close();
  const v2=await mount(route,['zanchen:read','zanchen:detail','zanchen:calculate'],
    input=>manage(input,calc.user,calc.options.transact));
  await v2.getByLabel('开始日期',{exact:true}).fill(bizDate);
  await v2.getByLabel('结束日期',{exact:true}).fill(bizDate);
  await v2.getByRole('button',{name:'查询',exact:true}).click();
  const summary=v2.getByRole('table',{name:'租金汇总'});
  await summary.getByText(/229\.00/).first().waitFor();
  assert.equal(await v2.getByRole('button',{name:'确认重复'}).count(),0);
  const admin=await mount(route,['*'],input=>manage(input,
    {...calc.user,id:'admin',reviewCompanies:['demo']},calc.options.transact));
  await admin.getByLabel('开始日期',{exact:true}).fill(bizDate);
  await admin.getByLabel('结束日期',{exact:true}).fill(bizDate);
  await admin.getByRole('button',{name:'查询',exact:true}).click();
  const reviews=admin.getByRole('region',{name:'重复收款核对'});
  const totals=admin.getByRole('table',{name:'租金汇总'});
  await reviews.getByRole('button',{name:'确认重复',exact:true}).click();
  const submit=reviews.getByRole('button',{name:'提交确认重复'});
  assert.ok(await submit.isDisabled());
  await reviews.getByLabel('核对依据').fill('测试凭证');
  await submit.click();
  await totals.getByText(/129\.00/).first().waitFor();
  await reviews.locator('summary').click();
  await reviews.getByRole('button',{name:'撤销确认',exact:true}).click();
  await reviews.getByLabel('核对依据').fill('重新核对');
  await reviews.getByRole('button',{name:'提交撤销确认'}).click();
  await totals.getByText(/229\.00/).first().waitFor();
  await reviews.getByRole('button',{name:'确认独立收款',exact:true}).click();
  await reviews.getByLabel('核对依据').fill('确认有第二笔入账');
  await reviews.getByRole('button',{name:'提交确认独立收款'}).click();
  await reviews.locator('summary').filter({hasText:'待核 0 笔'}).waitFor();
  await totals.getByText(/229\.00/).first().waitFor();
  await admin.close();
  await summary.getByRole('button',{name:/合计 租金收款/}).click();
  const search=v2.getByLabel('搜索明细');
  await search.fill('违约金支付');
  await search.press('Enter');
  const receipts=v2.getByRole('region',{name:'来源明细'});
  await receipts.getByText('共 1 笔',{exact:true}).waitFor();
  await receipts.getByRole('row').filter({hasText:'违约金支付'}).getByText('已计入',{exact:true}).waitFor();
  await summary.getByRole('button',{name:/合计 租金退款/}).click();
  await v2.getByRole('table',{name:'租金明细'}).getByText('账单租金退款').waitFor();
  assert.equal(await v2.getByRole('region',{name:'数据完整性检查'}).count(),0);
  assert.equal(await v2.getByText(/批量补采|历史重核|加入队列/).count(),0);
  const progress=v2.getByRole('region',{name:'独立核算'});
  await progress.getByRole('button',{name:'核算进度'}).click();
  await progress.getByRole('button',{name:'重新核算'}).click();
  await progress.getByRole('button',{name:'确认重算'}).click();
  await progress.getByText('1 天未完成发布').waitFor();
  assert.equal(await calc.run(original),'published');
  const rows=groups();
  rows.bill[0].description='新技术服务费';
  const amendment=await calc.upload(rows);
  assert.equal(await calc.run(amendment),'review');
  await progress.getByRole('button',{name:'刷新进度'}).click();
  await v2.getByText(/待复核日期仅计/).waitFor();
  await progress.getByRole('button',{name:'核算进度'}).click();
  await progress.getByRole('button',{name:'查看版本与差异'}).click();
  await progress.getByText(/新技术服务费 · 未知技术费说明/).waitFor();
  await summary.getByText(/229\.00/).first().waitFor();
  assert.equal(await progress.locator('option').count(),2);
  await v2.close();
});
