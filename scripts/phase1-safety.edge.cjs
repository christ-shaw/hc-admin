// LOCAL_APP_PORT=5414 npm run dev:local. No production accounts or network calls.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { chromium } = require('./paijitang-local/node_modules/playwright');
const XLSX = require('xlsx');
const origin = 'http://127.0.0.1:5414/';
const button = (root, name) => root.getByRole('button', { name, exact:true });
const text = (root, name) => root.getByText(name, { exact:true });
const ok = data => ({ success:true, data });
const role = (pagePermissions, actionPermissions = []) => ({
  success:true, initialized:true, status:'ready', data:{ roleId:'local', pagePermissions, actionPermissions },
});
let browser;
before(async () => { browser = await chromium.launch({channel:'msedge'}); });
after(async () => { await browser?.close(); });

async function screen(t, path, respond) {
  const page = await browser.newPage({viewport:{width:1366,height:768},locale:'zh-CN'});
  const errors = [];
  page.on('pageerror',err => errors.push(err.message));
  page.setDefaultTimeout(6000);
  t.after(async () => {
    if (process.env.CAPTURE_UI) await page.screenshot({path:'tmp/'+t.name+'.png',animations:'disabled'});
    await page.close();
    assert.deepEqual(errors,[]);
  });
  await page.route('**/*', async route => {
    const url = route.request().url();
    if (!url.startsWith(origin)) return route.abort();
    if (!url.endsWith('/__local-api')) return route.continue();
    const {name,payload} = route.request().postDataJSON();
    const json = respond(name,payload.data || payload);
    if (json) return route.fulfill({json});
    if (name==='manageAnnouncements') return route.fulfill({json:ok([])});
    if (name==='countPendingInvoices') return route.fulfill({json:{success:true,total:0}});
    return route.continue();
  });
  await page.goto(origin+'#/'+path,{waitUntil:'networkidle',timeout:25000});
  return page;
}

test('无首页权限直达入库且不开放订单页', async t => {
  const p = await screen(t,'',name => name==='getUserRole' && role(['/inbound']));
  await p.waitForURL('**/#/inbound');
  await p.getByRole('heading',{name:'入库记录',level:1}).waitFor();
  await p.goto(origin+'#/orders');
  await p.waitForURL('**/#/forbidden');
  await button(p,'前往入库记录').click();
  await p.waitForURL('**/#/inbound');
});

test('无权限可退出并可在授权后重新加载', async t => {
  let pages=[];
  const p = await screen(t,'',name => name==='getUserRole' && role(pages));
  await button(p,'退出登录').waitFor();
  assert.equal(await button(p,'返回首页').count(),0);
  pages=['/inbound'];
  await button(p,'重新加载').click();
  await p.waitForURL('**/#/inbound');
});

test('日志续页失败保留首屏并按已提交条件重试', async t => {
  const requests=[];
  let fail=true;
  const p=await screen(t,'logs',(name,data)=>{
    if(name!=='getOperationLogs') return;
    requests.push(data);
    if(data.cursor && fail){ fail=false; return {success:false,errMsg:'模拟续页失败'}; }
    return {success:true,total:21,hasMore:!data.cursor,cursor:data.cursor?null:20,
      data:Array.from({length:data.cursor?1:20},(_,i)=>({_id:String(i+(data.cursor||0)),operationContent:'测试日志'+(1+i+(data.cursor||0))}))};
  });
  const operator=p.getByPlaceholder('操作人');
  await operator.fill('仓库甲');
  await button(p,'查询').click();
  await button(p,'加载更多').waitFor();
  await operator.fill('未查询');
  await button(p,'加载更多').click();
  await p.getByText(/模拟续页失败/).waitFor();
  await text(p,'测试日志20').waitFor();
  await button(p,'重试').click();
  await text(p,'测试日志21').waitFor();
  assert.equal(await p.locator('tbody tr').count(),21);
  assert.equal(await button(p,'加载更多').count(),0);
  for(const r of requests.slice(-2)) assert.deepEqual(r,{limit:20,cursor:20,operator:'仓库甲'});
});

test('导入合并货品后仅重试未保存的订单', async t => {
  const batches=[];
  const p=await screen(t,'orders',(name,data)=>{
    if(name!=='saveOrders') return;
    batches.push(data.orders.map(row=>row.customerName));
    return batches.length===1 ? {success:true,savedCount:1,failedCount:1,errors:[{index:1,error:'模拟保存失败'}]}
      : {success:true,savedCount:1,failedCount:0};
  });
  const book=XLSX.utils.book_new();
  const rows=[['序号','日期','客户名称','货品名称','数量'],[1,'2026-12-29','甲','手机',1],
    [1,'2026-12-29','甲','平板',1],[2,'2026-12-29','乙','手机',1]];
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),'订单明细');
  await p.locator('input[aria-label="导入订单 Excel"]').setInputFiles({
    name:'orders.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'}),
  });
  await button(p,'确认导入').click();
  await p.getByText(/本次成功 1 条，失败 1 条/).waitFor();
  await text(p,'模拟保存失败').waitFor();
  if(process.env.CAPTURE_UI) await p.screenshot({path:'tmp/导入部分失败.png',animations:'disabled'});
  await button(p,'仅重试失败的 1 条').click();
  await text(p,'成功导入 1 条订单').waitFor();
  assert.deepEqual(batches,[['甲','乙'],['乙']]);
});

test('旧售后回库确认不覆盖原客服备注', async t => {
  let update;
  const p=await screen(t,'orders',(name,data)=>{
    if(name==='queryOrders' && !data.action) return {...ok([{_id:'old',orderType:'postRentalReturn',customerName:'客户甲',
      serialNumber:1,status:'shipped',returnStatus:'notReturned',customerRemark:'须保留',products:[]}]),total:1,hasMore:false,cursor:null};
    if(name==='queryRecords') return ok([{_id:'in1',customerName:'客户甲',trackingNumber:'RETURN-01',phoneModels:[]}]);
    if(name==='updateOrder'){update=data;return ok({});}
  });
  await p.locator('tbody tr').filter({hasText:'客户甲'}).getByText('更多',{exact:true}).click();
  await text(p,'售后回库确认').first().click();
  p.once('dialog',dialog=>dialog.accept());
  await button(p,'确认此记录').click();
  await text(p,'售后回库已确认').waitFor();
  assert.deepEqual(update,{_id:'old',updateData:{returnStatus:'returned',returnTrackingNumbers:'RETURN-01'}});
});

test('采购列表部分退货和全退显示净应付和原值',async t=>{
  const p=await screen(t,'purchases',name=>name==='managePurchases' && ok([2,5].map(q=>({
    _id:'id'+q,purchaseNumber:'TEST-'+q,quantity:5,unitPrice:7800,totalAmount:39000,returnedQuantity:q,
    payableQuantity:5-q,payableAmount:(5-q)*7800,paymentStatus:q===5?'no_payment':'pending',
    brand:'品牌',model:'机型',specification:'规格',supplier:'供应商',owner:'甲',date:'2026-12-30',
  }))));
  for(const [q,amount] of [[2,'¥23,400'],[5,'¥0']]){
    const row=p.locator('.purchase-row').filter({hasText:'TEST-'+q});
    await text(row,amount).waitFor();
    await text(row,'原 ¥39,000').waitFor();
    await text(row,'原 5 · 退 '+q).waitFor();
  }
});

test('角色分配仅请求可选项，加载失败可重试',async t=>{
  let attempts=0, assigned;
  const p=await screen(t,'settings',(name,data)=>{
    if(name==='getUserRole') return role(['/settings'],['settings:user_role_manage']);
    if(name==='manageUserRoles' && data.action==='assign') {
      assigned=data;
      return {success:true};
    }
    if(name==='manageUserRoles' && data.action==='list') return ok([{userId:'local',username:'员工甲'}]);
    if(name==='manageUserRoles' && data.action==='roleOptions') return ++attempts===1?
      {success:false,errMsg:'模拟读取角色失败'}:ok([{_id:'reader',name:'只读员工'}]);
  });
  await text(p,'用户角色').first().click();
  await button(p,'分配角色').first().click();
  await p.getByText(/模拟读取角色失败/).waitFor();
  const dialog=p.locator('.t-dialog:visible').filter({hasText:'分配用户角色'});
  assert(await button(dialog,'保存').isDisabled());
  await button(dialog,'重试').click();
  await dialog.locator('.t-select').click();
  await text(p,'只读员工').last().click();
  await button(dialog,'保存').click();
  await text(p,'用户角色已更新').waitFor();
  assert.equal(assigned.userId,'local');
  assert.equal(assigned.roleId,'reader');
  assert.equal(attempts,2);
});

test('手工开票自定义类目可填金额，关联模式不开放',async t=>{
  const items={invoice_category:['自定义服务','二手手机'],shop_name:['测试店铺']};
  const p=await screen(t,'invoices',(name)=>{
    if(name==='getDictionaries') return {success:true,groups:Object.keys(items).map(code=>({code,name:code})),
      data:Object.fromEntries(Object.entries(items).map(([k,values])=>[k,values.map(value=>({label:value,value,enabled:true}))]))};
    if(name==='queryInvoices'||name==='queryCompanies') return {...ok([]),total:0};
  });
  await button(p,'新增发票申请').click();
  const dialog=p.locator('.t-dialog:visible').filter({hasText:'新增发票申请'});
  const choose=async name=>{
    await dialog.locator('.t-select:visible').first().click();
    await p.locator('.t-select-option:visible').filter({hasText:name}).first().click();
  };
  await choose('测试店铺');
  await button(dialog,'下一步').click();
  await p.getByPlaceholder('输入单位名称搜索').fill('示例公司');
  await button(dialog,'下一步').click();
  await choose('自定义服务');
  const amount=dialog.getByPlaceholder('请输入开票金额');
  assert(!await amount.isVisible());
  await button(dialog,'手工填写').click();
  await amount.fill('123.45');
  await button(dialog,'下一步').click();
  await button(dialog,'提交申请').waitFor();
  assert.match(await dialog.innerText(),/123.45/);
});

test('编辑手工自定义类目保留原金额并仅提交改动',async t=>{
  let update;
  const p=await screen(t,'invoices',(name,data)=>{
    if(name==='queryInvoices') return {...ok([{
      _id:'invoice-1',shopName:'测试店铺',companyName:'示例公司',invoiceCategory:'自定义服务',
      entryMode:'manual',invoiceAmount:123.45,applyDate:'2026-12-29',status:'unpaid',invoiceFiles:[],attachments:[],
    }]),total:1,page:1,pageSize:20};
    if(name==='updateInvoice') {
      update=data;
      return {success:true};
    }
  });
  await button(p,'编辑').first().click();
  const dialog=p.locator('.t-dialog:visible').filter({hasText:'编辑发票'});
  const amount=dialog.getByPlaceholder('开票金额',{exact:true});
  assert.equal(await amount.inputValue(),'123.45');
  await amount.fill('456.78');
  await button(dialog,'保存').click();
  await text(p,'修改发票成功').waitFor();
  assert.deepEqual(update,{_id:'invoice-1',updateData:{invoiceAmount:456.78}});
});
