// Run separately against the isolated server: LOCAL_APP_PORT=5414 npm run dev:local
const { chromium } = require('./paijitang-local/node_modules/playwright');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const base = 'http://127.0.0.1:5414/';
const rows = ['A','B'].map((id,i) => ({
  _id:id, serialNumber:101+i, customerName:'同名客户', date:'2026-12-14', orderType:'newBusiness',
  needsOutbound:true, status:'unshipped', consignee:'收件人', consigneePhone:'13800138000', consigneeAddress:'测试地址',
  shippingFee:'prepaid', products:[{productName:'测试手机',amount:1000,quantity:1}],
}));
const invoiceRows = rows.map(({_id})=>({_id,companyName:'测试公司'+_id,applyDate:'2026-12-14',invoiceAmount:100,
  status:_id==='A'?'paid':'已开票',invoiceFiles:[{fileID:_id,fileName:_id+'.png'}]}));
function workbook(value, withEmptySheet=false) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['货品编号','货品名称','规格','原始库存','现有库存'], ['A','测试手机','标准',100,value],
  ]), '成品库存');
  if(withEmptySheet) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['货品编号','货品名称','规格','原始库存','现有库存'],
  ]), '半成品库存');
  return {name:'库存.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})};
}

(async()=>{
  const browser = await chromium.launch({channel:'msedge',headless:true});
  const page = await browser.newPage({ viewport:{width:1024,height:768} });
  const errors = [];
  const capture = async name=>{
    if (!process.argv.includes('--screenshots')) return;
    await page.waitForTimeout(400);
    await page.screenshot({path:'output/verification/ui-phase1-4-20261214/'+name+'.png',animations:'disabled'});
  };
  let limited = false, failOrder = false, failCompany = false;
  const calls = [];
  let sfChanged=false, statsMode='normal', deleted=false;
  const receiverData = {contact:'模拟收件人',tel:'13800138000',address:'本地模拟地址'};
  const created = new Map();
  const customers = ['A','B'].map(id=>({_id:id,displayName:'客户'+id,aliasCount:0,recipientCount:0,status:'active'}));
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.route('**/*', async route=>{
    const url = route.request().url();
    if (!url.startsWith(base)) return route.abort();
    if (url.includes('/full-cloudbase.ts')) {
      const response = await route.fetch();
      const body = (await response.text())
        .replace(/export const getCloudFileURLs = .*?;\n/, `export const getCloudFileURLs = async ids => {
          if (ids.includes('A') && window.slowInvoice) await new Promise(resolve=>setTimeout(resolve,1200));
          if (ids.includes('B')) throw Error('模拟附件失败');
          return ids.filter(id=>id!=='missing').map(fileID=>({fileID,tempFileURL:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}));
        };\n`)
        .replace(/export const signIn = .*?;\n/, "export const signIn = async () => { window.loginAttempts = (window.loginAttempts || 0)+1; return {error:{code:'NETWORK_ERROR'}}; };\n");
      return route.fulfill({response,body});
    }
    if (!url.endsWith('/__local-api')) return route.continue();
    const {name,payload} = route.request().postDataJSON(), data = payload.data ?? payload;
    calls.push({name,data});
    let json;
    if(name==='getUserRole' && limited) json={success:true,initialized:true,status:'ready',data:{pagePermissions:['/','/orders','/companies','/invoices'],actionPermissions:[]}};
    if(name==='queryDailyShipmentStats') json={success:true,data:{
      startDate:'2026-12-07',endDate:'2026-12-13',statDate:'2026-12-14',totalInbound:82,totalOutbound:76,totalPhones:118,totalOutboundPhones:96,
      shipmentTrend:[9,12,8,16,10,14,7].map((n,i)=>({date:'12-'+String(i+7).padStart(2,'0'),发货数量:n,发货台数:n+2+i%3})),
      topShippedModels:['iPhone 15','iPhone 16 Pro','Mate 60','iPhone 14','Pura 70'].map((model,i)=>({model,发货台数:31-i*6}))
    }};
    if(name==='queryDailyShipmentStats') {
      if(statsMode==='failure') json={success:false};
      if(statsMode==='missing') json.data=null;
      if(statsMode==='zero') json.data.totalInbound=0;
    }
    if(name==='manageAnnouncements') json={success:true,data:[]};
    if(name==='countPendingInvoices') json={success:true,total:3};
    if(name==='queryInvoices') json={success:true,data:invoiceRows,total:invoiceRows.length,page:1,pageSize:20};
    if(name==='queryCompanies') json=failCompany?{success:false}:{success:true,data:[],total:0,hasMore:false,cursor:null};
    if(name==='queryCompanies' && !limited && !failCompany) {
      const limit=data.limit;
      json={success:true,total:limit+1,cursor:data.cursor?null:'p2',hasMore:!data.cursor,
        data:Array.from({length:data.cursor?1:limit},(_,i)=>({_id:String(i),companyName:data.cursor?'末页公司':'模拟公司'+i}))};
    }
    if(name==='queryOrders') {
      const list=deleted && data.orderId?[]:rows.filter(row=>(!data.orderId || row._id===data.orderId) && (!data.outboundRecordId || (data.outboundRecordId==='out1' && row._id==='B')));
      json=data.action==='dynamicMessages'?{success:true,data:{unreturned:{total:1,orders:[rows[0]]},unreceived:{total:1,orders:[rows[1]]}}}:
        failOrder?{success:false,errMsg:'模拟订单失败'}:{success:true,data:list,total:list.length,cursor:null,hasMore:false};
    }
    if(name==='manageCustomers' && data.action==='list') json={success:true,data:customers,total:2};
    if(name==='manageCustomers' && data.action==='get') {
      if(data.customerId==='A') await new Promise(resolve=>setTimeout(resolve,1500));
      json={success:true,data:{...customers.find(c=>c._id===data.customerId),aliases:[],recipients:[],recentOrders:[],linkedOrderCount:0}};
    }
    if(name==='queryRecords' && data.type==='outbound') json={success:true,total:1,cursor:null,hasMore:false,
      data:[{_id:'out1',source:'order',orderIds:['B'],outboundStatus:'pending',customerName:'测试出库',outboundDate:'2026-12-14',
        phoneModels:[{model:'旧型号',quantity:1}]}]};
    if(name==='updateRecord' && data.syncFromOrders) json={success:true,data:{phoneModels:[{model:'新型号',quantity:2}]}};
    if(name==='querySfExpressOrders') json={success:true,data:rows.map(order=>({order,sfStatus:'not_created',otherEnvSummary:[],mergeEligible:!sfChanged})),dataModelVersion:2,env:'sandbox',hasMore:false};
    if(name==='manageDirectSf') {
      if(data.action==='options') json={success:true,data:{env:'sandbox',optionsFingerprint:'local',senderMap:{test:receiverData}}};
      else if(data.action==='create') {
        if(!created.has(data.requestId)) {
          created.set(data.requestId,{...data,_id:'shipment',sender:receiverData,env:'sandbox',status:'applied',waybillNo:'SF000000000'});
          json={success:false,errMsg:'模拟响应丢失'};
        } else json={success:true,data:created.get(data.requestId)};
      } else json={success:true,data:{items:[],hasMore:false}};
    }
    if(json) return route.fulfill({json});
    return route.continue();
  });
  const button = (name,root=page)=>root.getByRole('button',{name,exact:true});
  const nav = async name=>{
    await button(name,page.getByRole('navigation',{name:'业务导航'})).click();
    await heading(name==='首页'?'工作台':name);
  };
  const heading = name=>page.getByRole('heading',{name,level:1,exact:true}).waitFor();
  try {
    await page.goto(base+'#/login');
    await capture('login');
    await page.getByText('用户名',{exact:true}).click();
    const user=page.locator('#login-user'), password=page.locator('#login-password');
    assert(await user.evaluate(e=>document.activeElement===e));
    const placeholder=await user.evaluate(el=>getComputedStyle(el, '::placeholder').color);
    assert.equal(placeholder,'rgb(105, 115, 134)');
    await user.fill('local'); await password.fill('test-only');
    for (const input of [user,password]) await input.press('Enter');
    await page.locator('button[type=submit]').click();
    assert.equal(await page.evaluate(()=>window.loginAttempts),3);
    console.log('PASS 登录标签与回车、点击');
    await page.goto(base+'#/');
    await heading('工作台');
    const inboundStat=page.locator('.stat-card').filter({hasText:'入库记录'});
    await inboundStat.getByText(/82/).waitFor();
    statsMode='failure'; await button('刷新统计').click();
    await page.getByText(/统计读取失败，当前显示 2026-12-14 的快照/).waitFor();
    statsMode='missing'; await button('重试').click();
    await page.getByText(/等待每日 0 点日切统计生成/).first().waitFor();
    assert((await inboundStat.innerText()).includes('—'));
    statsMode='zero'; await button('刷新统计').click();
    await inboundStat.getByText(/^0条$/).waitFor();
    statsMode='normal'; await button('刷新统计').click();
    await inboundStat.getByText(/82/).waitFor();
    console.log('PASS 工作台旧快照、失败重试、无数据与真实零值');
    await button('待开票处理').click();
    await heading('开票管理');
    await page.getByText('当前筛选共 2 条开票申请').waitFor();
    const lastInvoice=()=>calls.filter(c=>c.name==='queryInvoices').at(-1).data;
    assert.equal(lastInvoice().status,'unpaid');
    await page.getByRole('button',{name:/待开票 3 条/}).click();
    await page.waitForTimeout(300);
    assert.equal(lastInvoice().status,undefined);
    const activeTab=button('开票管理',page.locator('.workspace-tabs-scroll'));
    await activeTab.press('Shift+F10');
    await button('关闭其他').waitFor();
    await page.keyboard.press('Escape');
    assert(await activeTab.evaluate(e=>document.activeElement===e));
    await nav('首页');
    console.log('PASS 开票入口与标签菜单键盘焦点');
    deleted=true;
    await page.getByText(/订单总额 ¥1,000.00/).click();
    await page.getByText(/未找到对应的关联订单，该订单可能已被删除/).waitFor();
    await page.getByText(/未找到对应的关联订单，该订单可能已被删除/).waitFor({state:'hidden'});
    deleted=false;
    await nav('首页');
    failOrder=true;
    await page.getByText(/订单总额 ¥1,000.00/).click();
    await page.getByText(/模拟订单失败/).waitFor();
    assert(!await page.getByText(/订单可能已被删除/).count());
    failOrder=false; await button('重试').click();
    const drawer=page.locator('.t-drawer:visible');
    await drawer.getByText('102',{exact:true}).first().waitFor();
    await button('关闭',drawer).last().click();
    await button('退出关联查看').click();
    await page.getByText('当前筛选共 2 条订单').waitFor();
    const checks=page.locator('.order-table:visible tbody .t-checkbox');
    await checks.nth(0).click(); await checks.nth(1).click();
    await button('合并生成出库单（2）').click();
    await button('确认生成').waitFor();
    await page.waitForTimeout(350);
    await page.keyboard.press('Escape');
    await button('重置').click();
    await button('清空选择').waitFor({state:'hidden'});
    console.log('PASS 首页定位重试与订单选择');
    if (!process.env.SKIP_MATRIX) for (const label of ['首页','订单管理','入库记录','出库记录','库存管理','客户管理','顺丰快递','公司信息','开票管理']) {
      await nav(label);
      for (const [width,height] of [[1024,768],[1280,720],[1440,900]]) {
        await page.setViewportSize({width,height});
        for (const toggle of ['收起侧边栏','展开侧边栏']) {
          await page.waitForTimeout(240);
          const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('section[aria-hidden=false]')].filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>[el.scrollWidth,el.clientWidth]));
          assert.deepEqual(overflow,[],label+' '+width+' '+toggle+JSON.stringify(overflow));
          if (width===1440 && toggle==='收起侧边栏' && ['首页','订单管理','客户管理','开票管理','顺丰快递'].includes(label)) await capture(label);
          await button(toggle).click();
        }
      }
      console.log('PASS 布局',label);
    }
    await page.setViewportSize({width:1024,height:768});
    await nav('公司信息');
    await page.getByText('模拟公司0',{exact:true}).first().waitFor();
    failCompany=true;
    await button('下一页',page.locator('section[aria-hidden=false]')).click();
    await page.getByText(/仍显示上次结果，第 1 页/).waitFor();
    assert(await page.getByText('模拟公司0',{exact:true}).first().isVisible());
    failCompany=false;
    await button('重试').click();
    await page.getByText('末页公司',{exact:true}).first().waitFor();
    assert.deepEqual(calls.filter(c=>c.name==='queryCompanies').slice(-2).map(c=>c.data.cursor),['p2','p2']);
    console.log('PASS 公司追加页失败保留第一页并复用游标');
    await nav('开票管理');
    const detail=button('详情',page.locator('.order-table:visible'));
    await detail.first().click();
    await button('放大 A.png').waitFor();
    await capture('invoice-detail');
    await button('放大 A.png').click();
    const overlay=page.getByRole('dialog',{name:'A.png'});
    assert.equal((await overlay.boundingBox()).width,1024);
    await page.keyboard.press('Escape');
    await overlay.waitFor({state:'hidden'});
    assert(await drawer.isVisible());
    assert(await button('放大 A.png').evaluate(el=>el===document.activeElement));
    await button('关闭',drawer).last().click();
    await detail.nth(1).click();
    await page.getByText(/B.png 链接读取失败/).waitFor();
    assert.equal(await page.getByText('A.png',{exact:true}).count(),0);
    await button('关闭',drawer).last().click();
    await page.evaluate(()=>{window.slowInvoice=true;});
    await detail.first().click();
    await drawer.getByText('正在读取附件…').waitFor();
    await button('关闭',drawer).last().click();
    await detail.nth(1).click();
    await drawer.getByText(/B.png 链接读取失败/).waitFor();
    await page.waitForTimeout(1250);
    assert.equal(await drawer.getByText('A.png',{exact:true}).count(),0);
    await button('关闭',drawer).last().click();
    await page.evaluate(()=>{window.slowInvoice=false;});
    invoiceRows.push({...invoiceRows[0],_id:'C',companyName:'无附件公司',invoiceFiles:[]},
      {...invoiceRows[0],_id:'D',companyName:'部分失效公司',invoiceFiles:[
        {fileID:'ok',fileName:'ok.png'},{fileID:'missing',fileName:'missing.png'}]});
    await button('查询',page.locator('section[aria-hidden=false]')).click();
    await detail.nth(2).click();
    await drawer.getByText('无附件公司').first().waitFor();
    assert.equal(await drawer.getByRole('button',{name:/放大|png/}).count(),0);
    await button('关闭',drawer).last().click();
    await detail.nth(3).click();
    await drawer.getByText(/missing.png 链接读取失败/).waitFor();
    await button('放大 ok.png').waitFor();
    assert.equal(await drawer.getByRole('button',{name:/missing.png/}).count(),0);
    await button('关闭',drawer).last().click();
    console.log('PASS 发票附件隔离、慢响应、空附件、单张失效与全屏预览');
    await nav('库存管理');
    const file=page.locator('input[aria-label="导入库存 Excel"]');
    await file.setInputFiles(workbook(''));
    await page.getByText(/1 个库存单元格为空/).click();
    await page.getByText(/第 2 行 · 现有库存/).waitFor();
    await capture('inventory');
    await file.setInputFiles(workbook('abc'));
    await page.getByText(/仍显示上次导入结果/).waitFor();
    await file.setInputFiles(workbook(19));
    await page.getByText(/19 低库存/).waitFor();
    const inventorySearch=page.getByPlaceholder('搜索编号 / 名称 / 规格');
    await inventorySearch.fill('无匹配内容');
    await page.getByText('未找到匹配的库存明细').waitFor();
    await file.setInputFiles(workbook(0,true));
    await page.getByText(/0 零库存/).waitFor();
    assert.equal(await inventorySearch.inputValue(),'');
    const warehouseTab=name=>page.getByRole('tab',{name:new RegExp('^'+name)});
    await warehouseTab('成品库存').last().press('ArrowRight');
    await page.getByText('本文件未包含该工作表').waitFor();
    await page.getByRole('button',{name:/半成品库存.*空表/}).press('Enter');
    await page.getByText('该工作表没有明细').waitFor();
    await warehouseTab('半成品库存').press('ArrowRight');
    await page.getByText(/0 零库存/).waitFor();
    assert.equal(await page.locator('.stat-card[aria-pressed=true]').count(),1);
    assert.equal(await warehouseTab('成品库存').last().getAttribute('aria-selected'),'true');
    await file.setInputFiles(workbook(-1));
    await page.getByText(/-1 负库存/).waitFor();
    await file.setInputFiles(workbook(20));
    await page.locator('.order-table:visible td').getByText('20',{exact:true}).first().waitFor();
    assert.equal(await page.getByText(/20 低库存/).count(),0);
    const visibleEnd=await page.locator('.order-table:visible th').last().evaluate(th=>{
      th.scrollIntoView({inline:'end',block:'nearest'});
      const rect=th.getBoundingClientRect();
      return rect.right<=th.closest('section').getBoundingClientRect().right+1;
    });
    assert(visibleEnd,'库存表末列可滚动查看');
    const download=page.waitForEvent('download');
    await button('导出当前表').click();
    const book=XLSX.readFile(await (await download).path());
    assert.deepEqual(book.SheetNames,['成品库存']);
    assert.equal(book.Sheets['成品库存'].E2.v,20);
    console.log('PASS 库存边界、空表与缺表、键盘切仓、末列滚动与导出');
    await page.evaluate(()=>{
      const read=File.prototype.arrayBuffer;
      File.prototype.arrayBuffer=async function(){
        if(this.name==='slow.xlsx') await new Promise(r=>setTimeout(r,500));
        return read.call(this);
      };
    });
    await file.setInputFiles({...workbook(10),name:'slow.xlsx'});
    await file.setInputFiles(workbook(12));
    await page.waitForTimeout(600);
    await page.getByText(/12 低库存/).waitFor();
    await file.setInputFiles({...workbook(11),name:'slow.xlsx'});
    await button('清空数据').click();
    await page.waitForTimeout(600);
    await page.getByText('尚未导入库存文件').waitFor();
    console.log('PASS 库存解析、同名重选、慢文件与清空');
    await nav('出库记录');
    await button('详情',page.locator('.order-table:visible')).first().click();
    await button('编辑',drawer).click();
    const dialog=page.locator('.t-dialog:visible');
    const tracking=dialog.getByPlaceholder('请输入快递单号');
    await tracking.fill('SF123456789');
    await button('从订单同步',dialog).click();
    await dialog.getByText('新型号',{exact:true}).first().waitFor();
    assert.equal(await tracking.inputValue(),'SF123456789');
    await button('查看关联订单',dialog).click();
    await heading('订单管理');
    await drawer.getByText('102',{exact:true}).first().waitFor();
    await button('关闭',drawer).last().click();
    await button('关闭出库记录').click();
    await page.getByText('存在未保存的修改').waitFor();
    await button('取消',page.getByRole('dialog',{name:'存在未保存的修改'})).click();
    await nav('出库记录');
    assert.equal(await tracking.inputValue(),'SF123456789');
    page.once('dialog',d=>d.accept());
    await button('取消',dialog).click();
    console.log('PASS 出库同步、关联跳转与草稿保护');
    await nav('客户管理');
    await page.getByText('客户A',{exact:true}).first().waitFor();
    const countList=()=>calls.filter(c=>c.name==='manageCustomers' && c.data.action==='list').length;
    const before=countList();
    const query=page.getByPlaceholder('搜索主名称、别名、收货人、电话或地址');
    await query.fill('客户'); assert.equal(countList(),before);
    await query.press('Enter');
    await page.waitForTimeout(250);
    assert.equal(countList(),before+1);
    await button('详情',page.locator('.order-table:visible')).first().click();
    await button('关闭',drawer).last().click();
    await button('详情').nth(1).click();
    await drawer.getByText('客户详情 · 客户B',{exact:true}).waitFor();
    await page.waitForTimeout(1550);
    assert.equal(await drawer.getByText(/客户A/).count(),0);
    await button('关闭',drawer).last().click();
    console.log('PASS 客户搜索单次请求、详情慢响应隔离');
    await nav('顺丰快递');
    const receiver=page.getByPlaceholder('收件人',{exact:true});
    await receiver.fill('测试收件人');
    const sfChecks=page.locator('.order-table:visible tbody .t-checkbox');
    await sfChecks.first().click(); await sfChecks.nth(1).click();
    await button('合并出单（2）').waitFor();
    await nav('客户管理'); await nav('顺丰快递');
    assert.equal(await receiver.inputValue(),'测试收件人');
    assert(await button('合并出单（2）').isEnabled());
    await button('合并出单（2）').click();
    const mergeConfirm=page.locator('.t-dialog:visible .t-button').filter({hasText:'确认合并并打印'});
    await mergeConfirm.waitFor();
    assert(await mergeConfirm.evaluate(el=>el.disabled || el.classList.contains('t-is-disabled')));
    await page.locator('.t-dialog:visible .t-button').filter({hasText:'取消'}).click();
    sfChanged=true;
    await button('合并出单（2）').click();
    await page.getByText(/已变化，请重新勾选/).first().waitFor();
    assert(!calls.some(c=>c.name==='applySfExpress'));
    await page.getByRole('tab',{name:'直接寄件'}).click();
    await button('新建寄件').waitFor();
    console.log('PASS 顺丰上下文切换');
    await button('新建寄件').click();
    const shipment=page.locator('.t-dialog:visible');
    await shipment.locator('label').filter({hasText:'收件人姓名'}).locator('input').fill(receiverData.contact);
    await shipment.locator('label').filter({hasText:'收件电话'}).locator('input').fill(receiverData.tel);
    await shipment.getByPlaceholder('省、市、区、街道及门牌号').fill(receiverData.address);
    await shipment.locator('.t-button').filter({hasText:'下一步'}).click();
    await shipment.locator('.t-button').filter({hasText:'确认生成单号'}).click();
    await page.getByText(/模拟响应丢失/).first().waitFor();
    await page.reload();
    await nav('顺丰快递');
    await page.getByRole('tab',{name:'直接寄件'}).click();
    await button('恢复上次请求').click();
    await drawer.getByText('SF000000000',{exact:true}).waitFor();
    await capture('direct');
    assert.equal(created.size,1);
    const requests=calls.filter(c=>c.name==='manageDirectSf' && c.data.action==='create');
    assert.equal(requests.length,2);
    assert.ok(requests[0].data.requestId && requests[0].data.requestId===requests[1].data.requestId);
    console.log('PASS 直接寄件丢失响应，恢复复用请求标识');
    limited=true; failCompany=true;
    await page.reload(); await nav('订单管理'); await heading('订单管理');
    assert.equal(await button('新增订单').count(),0);
    assert.equal(await button('发货').count(),0);
    await nav('开票管理'); await heading('开票管理');
    assert.equal(await button('新增发票申请').count(),0);
    assert.equal(await button('编辑').count(),0);
    await nav('公司信息'); await heading('公司信息');
    await button('重试').waitFor(); failCompany=false; await button('重试').click();
    await page.getByText(/共 0 个开票公司模板/).waitFor();
    assert.equal(await button('新增公司').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS 只读账号与公司重试');
  } catch (error) {
    console.error(await page.locator('.t-dialog:visible .t-button').evaluateAll(elements=>elements.map(el=>el.outerHTML.slice(0,210))));
    console.error(errors, (await page.locator('body').innerText()).slice(-480));
    throw error;
  } finally { await browser.close(); }
})().catch(error=>{ console.error(error); process.exitCode=1; });
