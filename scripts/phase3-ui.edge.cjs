// LOCAL_APP_PORT=5434 VITE_RRZU_FINANCE_ENABLED=1 npm run dev:local
// LOCAL_APP_PORT=5434 node --test scripts/phase3-ui.edge.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { screen: localScreen, button, text, ok, role } = require('./local-screen.cjs');
const fs = require('node:fs');
// 第三阶段只验收这四档桌面视口，交互用例默认使用 1080p。
const desktopViewports = [
  {width:3840,height:2160}, {width:2560,height:1440},
  {width:1920,height:1080}, {width:1536,height:864},
];
const screen = (t,path,respond) => localScreen(t,path,respond,'',desktopViewports[2]);
const log = { _id:'log', logId:'a', operationType:'update', logType:'inbound', operationTime:'2026-12-30 15:00', operator:'测试仓库', operationContent:'修改入库记录' };
const list = rows => ({...ok(rows), total:rows.length, hasMore:false, cursor:null});
const capture = async (p, name) => {
  if (process.env.CAPTURE_UI) await p.screenshot({path:'tmp/'+name+'.png', animations:'disabled',
    style:'body > div[style*="99999"] { visibility:hidden }'});
};
function fixture(name, data) {
  if (name === 'queryDailyShipmentStats') return ok({
    startDate:'2026-12-24', endDate:'2026-12-30', totalInbound:32, totalOutbound:25, totalPhones:64, totalOutboundPhones:58,
    shipmentTrend:Array.from({length:7},(_,i)=>({date:'12-'+(24+i),发货数量:i+2,发货台数:i*2+3})),
    topShippedModels:[{model:'iPhone 15',发货台数:24},{model:'iPhone 16 Pro',发货台数:13}],
  });
  if (name === 'manageCustomers') return list([{_id:'test',displayName:'示例客户',status:'active',linkedOrderCount:1,aliasCount:0,recipientCount:0}]);
  if (name === 'managePurchases') return list([{_id:'p1',purchaseNumber:'PO-001',date:'2026-12-30',paymentStatus:'pending',quantity:2,unitPrice:1200,payableAmount:2400}]);
  if (['queryCompanies','queryInvoices','querySfExpressOrders'].includes(name)) return {...list([]),page:1,pageSize:20};
  if (name === 'getOperationLogs') return list([log]);
  if (name === 'manageRoles') return list([{_id:'local',name:'本地测试角色',pagePermissions:[],actionPermissions:[]}]);
  if (name === 'managePaijitangWallet') {
    if (data.action === 'companies') return {success:true,companies:['示例甲','示例乙']};
    if (data.action === 'purchases') return {success:true,records:[{product:data.model,price:125000,service:900,net:125900}],
      total:21,rangeDays:3,coveredDays:2,page:data.page,pageSize:20};
    return {success:true,days:[{day:data.month+'-01',close:1000000,net:20099},{day:data.month+'-02',close:900000,net:-100000}]};
  }
  if (name === 'manageZanchenTransactions') {
    if (data.action === 'scopes') return ok({financeCompanies:['示例甲']});
    if (data.action === 'summary') {
      const total = {period:'合计',coveredDays:1,missingDates:[],reviewDates:[],partialDates:[],overlapCount:0,
        rentReceivedCents:1234567,rentRefundCents:0,platformRentCents:1234567,offlineRentCents:0,
        paymentCostCents:0,bigOrderCostCents:0,actualRentCents:1234567};
      return ok({...data,total,rows:[{...total,period:data.end.slice(0,7)}],calculations:[],snapshotId:data.start+'_'+data.end});
    }
    if (data.action==='list') {
      const [start,end]=data.snapshotId.split('_');
      return ok({...data,start,end,source:data.source || 'trade',total:0,rows:[]});
    }
  }
  if (name === 'rrzuFinance') {
    if (data.action === 'scopes') return ok([{id:'local',label:'示例甲',detail:false,calculate:false}]);
    const total = {period:'合计',covered:1,inflow:80000,refund:100000,settled:-20000,share:0,returned:0,
      netShare:0,beforeCoupon:-20000,coupon:0,net:-20000,ledgerCount:2,noPeriod:0,excludedCount:0,missing:0,review:0,pending:0};
    return ok({total,rows:[{...total,period:data.end}],dates:[{day:data.end,status:'published',rule:'v1',net:-20000}]});
  }
  if (name === 'mobileIncomeDashboard') {
    if (data.action==='scopes') return ok({companies:['示例甲']});
    const metrics={state:'complete',onlineRentCents:120000,costCents:100,onlineNetCents:119900,offlineRentCents:0,
      actualRentCents:119900,knownNetCents:119900,completeDays:1,partialDays:0,reviewDays:0,missingDays:0,includedCount:1,
      reviewCount:0,overlapCount:0,overlapCents:0,sameOrderCount:0,unmarkedCount:0};
    const total={period:'合计',start:data.start,end:data.end,days:1,combined:metrics,zanchen:metrics,rrzu:metrics};
    return ok({...data,total,rows:[{...total,period:data.end}],dates:[]});
  }
}

test('全站四档桌面视口下页面可见，页面及内容区无横向溢出',async t=>{
  if (process.env.CAPTURE_UI) fs.mkdirSync('tmp/matrix',{recursive:true});
  const p=await screen(t,'',fixture);
  const nav=p.locator('#hc-navigation');
  const labels=await nav.getByRole('button').allTextContents();
  assert.ok(labels.length>=21);
  const report=[];
  for (const label of labels) {
    await button(nav,label).click();
    const page=p.locator('section[aria-hidden=false] > .hc-page:visible');
    await page.waitFor();
    await p.waitForLoadState('networkidle');
    await p.waitForTimeout(260);
    for (const {width,height} of desktopViewports) {
      await p.setViewportSize({width,height});
      await p.waitForTimeout(190);
      const size=await page.evaluate(el=>({
        outer:document.documentElement.scrollWidth-innerWidth,
        content:el.scrollWidth-el.clientWidth,
        start:el.innerText.trim().replaceAll('\n',' ').slice(0,38),
        stale:el.innerText.includes('明细与汇总版本不一致'),
        width:el.clientWidth,
      }));
      const clipped=await p.locator('.workspace-tabs-scroll').evaluate(bar=>{
        const tab=bar.querySelector('[aria-current=page]').parentElement.getBoundingClientRect();
        const box=bar.getBoundingClientRect();
        return Math.round(Math.min(tab.width,box.width)-(Math.min(tab.right,box.right)-Math.max(tab.left,box.left)));
      });
      const row={label,route:new URL(p.url()).hash,...size,clipped,viewport:width,height};
      report.push(row);
      if (clipped>1 || size.content>1 || size.outer>1 || size.stale || !size.start || /页面加载失败|页面发生异常/.test(size.start)) console.log('异常',row);
      await capture(p,'matrix/'+label+'-'+width);
    }
    console.log(label,report.at(-1).route,report.at(-1).start.slice(0,10));
    fs.writeFileSync('tmp/matrix.json', JSON.stringify(report,null,2));
  }
  assert.equal(report.length,labels.length*desktopViewports.length);
  assert.equal(new Set(report.map(r=>r.route)).size,labels.length);
  assert.ok(report.every(r=>r.width>0 && r.clipped<=1 && r.outer<=1 && r.content<=1 && !r.stale && r.start && !/页面加载失败|页面发生异常/.test(r.start)));
});

test('登录页四档桌面视口品牌一致，密码显隐可切换',async t=>{
  const p=await screen(t,'login',fixture);
  await p.getByRole('heading',{name:'租赁综合管理系统'}).waitFor();
  for (const {width,height} of desktopViewports) {
    await p.setViewportSize({width,height});
    assert.ok(await p.locator('main').evaluate(el=>el.scrollWidth<=innerWidth));
    assert.match(await p.locator('footer').innerText(),/鸿城 · 租赁综合管理系统/);
    await capture(p,'login-'+width);
  }
  await button(p,'显示密码').click();
  assert.equal(await p.locator('#login-password').getAttribute('type'),'text');
  await button(p,'隐藏密码').click();
  assert.equal(await p.locator('#login-password').getAttribute('type'),'password');
});

test('桌面钱包日历直接显示完整余额和带符号的净变动',async t=>{
  const p=await screen(t,'paijitang/movement',fixture);
  const cell=p.getByRole('button',{name:/01 · 日终推算 10,000.00 元 · 净变动 \+200.99 元/});
  await cell.click();
  await cell.locator('small').waitFor();
  assert.equal(await cell.locator('small').innerText(),'10,000.00');
  assert.equal(await cell.locator('.wallet-delta').innerText(),'+200.99');
  assert.equal(await cell.locator('.wallet-mark').isVisible(),false);
  assert.equal(await p.locator('.wallet-selected').isVisible(),false);
  await capture(p,'wallet-desktop');
});

test('切换角色组内全选不影响其他模块和全部功能权限',async t=>{
  const p=await screen(t,'settings',fixture);
  await text(p,'角色管理').first().click();
  await button(p,'新建角色').click();
  const dialog=p.locator('.role-editor:visible').first();
  const orders=dialog.getByRole('group',{name:'订单管理',exact:true}).last();
  await button(orders,'订单管理全选').click();
  const count=await orders.getByRole('checkbox').count();
  assert.ok(count>1);
  assert.equal(await dialog.locator('input[type=checkbox]:checked').count(),count);
  await button(dialog,'入库全选').click();
  await button(orders,'订单管理取消全选').click();
  assert.equal(await orders.locator('input[type=checkbox]:checked').count(),0);
  assert.equal(await dialog.locator('input[type=checkbox]:checked').count(),4);
  const controlsInView=async()=>{
    for (const control of [dialog.locator('.t-dialog__header'),button(dialog,'保存')]) {
      assert.ok(await control.evaluate(el=>{
        const rect=el.getBoundingClientRect();
        const panel=el.closest('.role-editor-panel').getBoundingClientRect();
        return rect.top>=Math.max(panel.top,0) && rect.bottom<=Math.min(panel.bottom,innerHeight) && rect.height>0;
      }));
    }
  };
  await controlsInView();
  await capture(p,'role-groups');
  await p.setViewportSize(desktopViewports.at(-1));
  await button(dialog,'入库取消全选').click();
  await controlsInView();
  assert.equal(await dialog.locator('input[type=checkbox]:checked').count(),0);
  await button(dialog,'取消').click();
});

test('拍机堂钱包单选兼容旧角色，降级、移除与同步设置互不覆盖',async t=>{
  const balance='/paijitang/balance', movement='/paijitang/movement';
  const sync='paijitang:sync';
  const otherPages=['/orders','/legacy'];
  const otherActions=['orders:read','legacy:read'];
  const saved=[];
  let current={_id:'wallet',name:'钱包权限测试',pagePermissions:[balance,...otherPages,movement],
    actionPermissions:[...otherActions,sync]};
  const p=await screen(t,'settings',(name,data)=>{
    if(name!=='manageRoles')return;
    if(data.action==='list')return list([current]);
    saved.push(data);
    current={...current,...data};
    return ok(current);
  });
  const dialog=p.locator('.role-editor-panel:visible');
  const wallet=dialog.getByRole('group',{name:'拍机堂钱包',exact:true});
  const radio=name=>wallet.getByRole('radio',{name,exact:true});
  const none=radio('无权限'), read=radio('仅查看余额'), full=radio('查看余额、交易明细及采购记录');
  const syncBox=dialog.getByRole('checkbox',{name:'同步拍机堂钱包',exact:true});
  const open=async(action='编辑')=>{
    await text(p,'角色管理').first().click();
    await button(p,action).click();
    await wallet.waitFor();
    assert.equal(await wallet.getByRole('radio').count(),3);
    assert.equal(await wallet.getByRole('button').count(),0);
    assert.equal(await wallet.locator('input:checked').count(),1);
  };
  const save=async(pages,actions,action='update')=>{
    const before=saved.length;
    await button(dialog,'保存').click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(saved.length,before+1);
    assert.equal(saved.at(-1).action,action);
    assert.deepEqual(saved.at(-1).pagePermissions,pages);
    assert.deepEqual(saved.at(-1).actionPermissions,actions);
  };

  await open();
  assert.ok(await full.isChecked());
  assert.ok(await syncBox.isChecked());
  for(const viewport of desktopViewports){
    await p.setViewportSize(viewport);
    await wallet.evaluate(el=>el.scrollIntoView({block:'center'}));
    assert.ok(await wallet.evaluate(el=>{
      const panel=el.closest('.t-dialog__body').getBoundingClientRect();
      const box=el.getBoundingClientRect();
      return box.top>=panel.top && box.bottom<=panel.bottom && el.scrollWidth<=el.clientWidth;
    }));
    await capture(p,'wallet-role-'+viewport.width);
  }
  await save([...otherPages,movement],[...otherActions,sync]);
  await open();
  await full.press('ArrowUp');
  assert.ok(await read.isChecked());
  assert.ok(await syncBox.isChecked());
  await save([...otherPages,balance],[...otherActions,sync]);
  await open();
  assert.ok(await read.isChecked());
  await none.check();
  assert.ok(await syncBox.isChecked());
  await wallet.getByText(/同步暂不生效/).waitFor();
  await save(otherPages,[...otherActions,sync]);
  await open();
  assert.ok(await none.isChecked());
  await full.check();
  await syncBox.uncheck();
  assert.ok(await full.isChecked());
  await save([...otherPages,movement],otherActions);

  await open('新建角色');
  assert.ok(await none.isChecked());
  assert.equal(await syncBox.isChecked(),false);
  const all=dialog.getByRole('checkbox',{name:'全部权限',exact:true});
  await all.check();
  assert.ok(await full.isChecked() && await full.isDisabled());
  await all.uncheck();
  assert.ok(await none.isChecked() && await none.isEnabled());
  await dialog.locator('input[type=text]').first().fill('新建钱包角色');
  await read.check();
  await save([balance],[],'create');
});

test('拍机堂按查看档位显示钱包和采购记录，只有同步权限不能访问钱包',async t=>{
  for(const [level,canSync] of [['',true],['balance',false],['balance',true],['movement',false],['movement',true]]){
    const requests=[];
    const p=await screen(t,'paijitang/movement',(name,data)=>{
      if(name==='getUserRole')return role(level?['/','/paijitang/'+level]:['/'],canSync?['paijitang:sync']:[]);
      if(name==='managePaijitangWallet')requests.push(data.view);
      return fixture(name,data);
    });
    if(!level){
      await p.waitForURL('**/#/forbidden');
      assert.deepEqual(requests,[]);
      continue;
    }
    const nav=p.locator('#hc-navigation');
    await button(nav,'钱包余额').waitFor();
    assert.equal(await button(nav,'采购记录查询').count(),level==='movement'?1:0);
    assert.equal(await button(p,'同步本浏览器账户').count(),canSync?1:0);
    assert.deepEqual([...new Set(requests)],[level]);
  }
});

test('日志历史晚到结果不覆盖新查询，失败可原地重试',async t=>{
  let first, count=0;
  const p=await screen(t,'logs',(name,data)=>{
    if(name==='getOperationLogs')return list([log,{...log,_id:'second',logId:'b'}]);
    if(name==='getRecordHistory'){
      if(data.recordId==='a')return new Promise(resolve=>{first=resolve;setTimeout(()=>resolve(ok([])),2500);});
      return ++count===1 ? {success:false} : ok([{operator:'本次操作员',changes:[]}]);
    }
  });
  const view=button(p,'修改历史');
  await view.first().click();
  const modal=p.locator('.t-dialog:visible');
  await modal.locator('.t-dialog__close').click();
  await modal.waitFor({state:'hidden'});
  await view.last().click();
  await modal.getByText(/修改历史加载失败/).waitFor();
  first(ok([{operator:'前次操作员'}]));
  await button(modal,'重试').click();
  await text(modal,'本次操作员').waitFor();
  assert.equal(await text(modal,'前次操作员').count(),0);
});

test('拍机堂修改型号保留上次结果并锁定翻页，切换公司清空旧结果',async t=>{
  const p=await screen(t,'paijitang/purchases',fixture);
  const model=p.getByPlaceholder('例如 iPhone 15 Pro');
  await model.fill('款式甲');
  await button(p,'查询').click();
  await text(p,'¥1,250.00').waitFor();
  await model.fill('款式乙');
  await p.getByText(/条件已修改/).waitFor();
  assert.ok(await text(p,'款式甲').isVisible());
  assert.ok(await button(p,'下一页').isDisabled());
  await capture(p,'purchase-draft');
  await button(p,'查询').click();
  await text(p,'款式乙').waitFor();
  await p.locator('form select').selectOption('示例乙');
  assert.equal(await text(p,'款式乙').count(),0);
});

test('赞晨租金收支编辑日期保留上次汇总，暂时关闭明细入口',async t=>{
  const p=await screen(t,'finance/zanchen-transactions',fixture);
  const label='赞晨租金收支';
  await button(p.locator('#hc-navigation'),label).waitFor();
  await p.getByRole('heading',{name:label,exact:true}).waitFor();
  await button(p.locator('.workspace-tabs-scroll'),label).waitFor();
  const summary=p.getByRole('table',{name:'租金汇总'});
  await summary.getByRole('button').first().waitFor();
  await p.locator('.finance-report input[type=date]').first().fill('2025-01-01');
  await p.getByText(/上次查询为/).waitFor();
  assert.match(await summary.innerText(),/¥12,345\.67/);
  assert.equal(await summary.getByRole('button').count(),0);
});

test('人人租区间合计只显示一行，账日左对齐、金额右对齐',async t=>{
  const p=await screen(t,'finance/rrzu-transactions',fixture);
  await p.getByLabel('汇总方式').selectOption('range');
  await button(p,'查询').click();
  const rows=p.getByRole('region',{name:'净入账汇总'}).locator('tbody tr');
  await rows.first().waitFor();
  assert.equal(await rows.count(),1);
  assert.match(await rows.innerText(),/-¥200\.00/);
  const cells=p.locator('.rrzu-days tbody td');
  assert.equal(await cells.nth(0).evaluate(el=>getComputedStyle(el).textAlign),'left');
  assert.equal(await cells.nth(2).evaluate(el=>getComputedStyle(el).textAlign),'right');
});

test('入库删除确认 Esc 保留详情并返回焦点，数量可清空且禁止小数和负数',async t=>{
  let saves=0;
  const p=await screen(t,'inbound',(name)=>{if(name==='updateRecord'){saves++;return ok({});}});
  await button(p,'详情').first().click();
  const drawer=p.locator('.t-drawer:visible');
  const remove=button(drawer,'删除');
  await remove.click();
  const modal=p.locator('.t-dialog:visible');
  await button(modal,'确认删除').waitFor();
  await p.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  assert.ok(await drawer.isVisible());
  assert.ok(await remove.evaluate(el=>el===document.activeElement));
  await button(drawer,'编辑').click();
  const quantity=modal.getByPlaceholder('数量',{exact:true}).first();
  for (const val of ['', '-1', '1.5']){
    await quantity.fill(val);
    assert.equal(await quantity.inputValue(),val);
    await button(modal,'保存').click();
    await p.getByText('数量请输入正整数').first().waitFor();
  }
  assert.equal(saves,0);
  await quantity.fill('16');
  assert.equal(await quantity.inputValue(),'16');
});

test('快捷建档复用客户窗口，逐级 Esc 后仍保留新增订单',async t=>{
  const p=await screen(t,'orders',fixture);
  await button(p,'新增订单').click();
  const more=button(p,'更多操作');
  await more.click();
  const create=button(p,'快捷新建客户');
  await create.click();
  await button(p,'确认保存客户资料').waitFor();
  assert.equal(await p.locator('.t-dialog:visible').count(),2);
  await capture(p,'quick-customer');
  await p.keyboard.press('Escape');
  await create.waitFor();
  assert.ok(await create.evaluate(el=>document.activeElement===el));
  await p.keyboard.press('Escape');
  await p.waitForFunction(()=>document.activeElement?.matches('button') && document.activeElement.innerText.includes('更多操作'));
  await p.locator('.t-dialog:visible').nth(1).waitFor({state:'hidden'});
  assert.equal(await p.locator('.t-dialog:visible').count(),1);
  assert.ok(await button(p,'下一步').isVisible());
});

test('库存预览左侧是明细数、右侧是库存小计',async t=>{
  const XLSX=require('xlsx');
  const sheet=XLSX.utils.aoa_to_sheet([['货品编号','货品名称','规格','原始库存','现有库存'],['A','手机','128G',3,2]]);
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,sheet,'成品库存');
  const p=await screen(t,'inventory',fixture);
  await p.locator('input[type=file]').first().setInputFiles({name:'示例.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})});
  const footer=p.locator('.order-table footer');
  await footer.waitFor();
  const parts=footer.locator(':scope > span');
  assert.match(await parts.first().innerText(),/当前显示.*1/);
  assert.match(await parts.last().innerText(),/合计.*2/);
  assert.ok((await parts.first().boundingBox()).x<(await parts.last().boundingBox()).x);
  await capture(p,'inventory');
});

test('采购导出仅翻步不出现未保存提示，付款金额统一保留两位小数',async t=>{
  const p=await screen(t,'purchases',fixture);
  await text(p,'¥2,400.00').first().waitFor();
  await button(p,'导出 Excel').click();
  await button(p,'下一步').click();
  await button(p,'上一步').waitFor();
  assert.equal(await button(p,'采购管理，未保存').count(),0);
});

test('多标签溢出时可直接定位，首页隐藏时暂停待办，恢复时只刷新一次',async t=>{
  let calls=0;
  const p=await screen(t,'',(name,data)=>{
    if(name==='queryOrders' && data.action==='dynamicMessages')calls++;
    return fixture(name,data);
  });
  assert.equal(calls,1);
  for(const label of ['订单管理','入库记录','库存管理','采购管理','客户管理','出库记录','公司信息','开票管理','采购记录查询','操作日志','系统设置']){
    await button(p.locator('#hc-navigation'),label).click();
  }
  await p.setViewportSize(desktopViewports.at(-1));
  await button(p,'已打开的标签页').click();
  await p.locator('.t-dropdown:visible').getByText('首页',{exact:true}).first().click();
  await p.waitForURL('**/#/');
  await p.waitForLoadState('networkidle');
  assert.equal(calls,2);
  const active=p.locator('.workspace-tabs-scroll [aria-current=page]');
  assert.ok(await active.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    const box=el.closest('.workspace-tabs-scroll').getBoundingClientRect();
    return rect.left>=box.left-1 && rect.right<=box.right+1;
  }));
});
