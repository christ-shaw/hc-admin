// Run against LOCAL_APP_PORT=5424 npm run dev:local with the same port in the test environment.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { screen, text, button, ok, role } = require('./local-screen.cjs');
const failure = { success:false, errMsg:'本地模拟读取失败' };
const list = rows => ({...ok(rows), total:rows.length, hasMore:false, cursor:null});
const capture = async (p, name) => {
  if (process.env.CAPTURE_UI) await p.screenshot({path:'tmp/'+name+'.png',animations:'disabled'});
};

test('编辑订单第四步校验物流并保留历史出库关联', async t => {
  const p = await screen(t,'orders',()=>undefined);
  await button(p,'更多').first().click();
  await text(p,'编辑').first().click();
  const dialog = p.locator('.t-dialog:visible').filter({hasText:'编辑订单'});
  const next = () => button(dialog,'下一步').click();
  await next();
  await next();
  await dialog.locator('.t-select').last().click();
  await p.locator('.t-select-option:visible').filter({hasText:'未收款'}).first().click();
  await next();
  const phone = dialog.getByPlaceholder('收货人电话');
  await dialog.getByText(/不能切换出库状态/).waitFor();
  await phone.fill('123');
  await next();
  await dialog.getByText(/收货人电话只能/).first().waitFor();
  await capture(p,'编辑物流');
  await phone.fill('13800001111');
  await next();
  await dialog.getByPlaceholder('客服备注').waitFor();
  await button(dialog,'上一步').click();
  assert.equal(await phone.inputValue(),'13800001111');
});

test('从待办定位后修改条件并回车退出单条限制', async t => {
  const calls = [];
  const p = await screen(t,'orders',(name,data)=>{ if(name==='queryOrders') calls.push(data); });
  await p.evaluate(()=>history.replaceState({ ...history.state, usr:{filter:{orderId:'source'}},key:'pending' },''));
  await p.reload({waitUntil:'networkidle'});
  await button(p,'退出关联查看').waitFor();
  assert.equal(calls.at(-1).orderId,'source');
  const input = p.getByPlaceholder('请输入客户名称');
  await input.fill('测试客户B');
  await input.press('Enter');
  await button(p,'退出关联查看').waitFor({state:'hidden'});
  await text(p,'本地测试客户B').first().waitFor();
  assert.equal(calls.at(-1).orderId,undefined);
  assert.equal(calls.at(-1).customerName,'测试客户B');
});

test('订单长编号和金额在常用屏宽可见，手机筛选可展开',async t=>{
  const online = '20261230123456789012';
  const p=await screen(t,'orders',name=>name==='queryOrders' && list([{
    _id:'test',onlineOrderNumber:online,trackingNumber:'SF1234567890123',customerName:'本地客户',serialNumber:12345,
    date:'2026-12-30',status:'shipped',orderAttribute:'rental1',orderType:'newBusiness',salesChannel:'aRrz',
    products:[{brand:'苹果',productName:'iPhone 15',specification:'128G',quantity:2,unitPrice:1200,amount:2400}],
  }]));
  for(const width of [1440,1366,1024,390]){
    await p.setViewportSize({width,height:width===1440?900:width===390?844:768});
    await p.waitForTimeout(300);
    await capture(p,'订单-'+width);
    if(width===390){
      const toggle=p.locator('.mobile-filter-toggle');
      assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      await toggle.click();
      await p.getByPlaceholder('请输入客户名称').waitFor();
      await toggle.click();
      continue;
    }
    const table = p.locator('.order-table table:visible').last();
    await table.waitFor();
    const bounds = await table.boundingBox();
    assert.ok(bounds.x+bounds.width<=width+1,JSON.stringify(bounds));
    assert.match(await table.innerText(),/2,400/);
    if(width>=1366){
      const id = table.locator('.hc-copy span').filter({hasText:online});
      assert.ok(await id.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.offsetHeight<26));
    }
  }
});

test('侧栏保留菜单行距，长菜单可独立滚动，展开后当前项可见',async t=>{
  const p=await screen(t,'orders',()=>undefined);
  const nav=p.locator('#hc-navigation');
  for(const [width,height] of [[1440,900],[1366,768]]){
    await p.setViewportSize({width,height});
    assert.ok(await nav.evaluate(el=>
      el.scrollWidth<=el.clientWidth && [...el.querySelectorAll('button')].every(item=>
        item.offsetHeight>=36 && item.scrollWidth<=item.clientWidth)));
  }
  const logo=p.locator('.hc-logo');
  const before=await logo.boundingBox();
  const last=nav.getByRole('button').last();
  await last.scrollIntoViewIfNeeded();
  assert.ok(await nav.evaluate(el=>el.scrollTop>0));
  assert.deepEqual(await logo.boundingBox(),before);
  await last.click();
  await nav.locator('button:last-child[aria-current="page"]').waitFor();
  await button(p,'收起侧边栏').click();
  await button(p,'展开侧边栏').click();
  await p.waitForFunction(()=>{
    const nav=document.querySelector('#hc-navigation');
    const active=nav.querySelector('[aria-current="page"]').getBoundingClientRect();
    const bounds=nav.getBoundingClientRect();
    return active.top>=bounds.top && active.bottom<=bounds.bottom+1;
  });
  await p.setViewportSize({width:390,height:844});
  await button(p,'展开侧边栏').click();
  assert.ok((await last.boundingBox()).height>=42);
  await p.keyboard.press('Escape');
  await nav.waitFor({state:'hidden'});
});

test('公司名称查询后重置不沿用旧条件',async t=>{
  const calls=[];
  const p=await screen(t,'companies',(name,data)=>{
    if(name==='queryCompanies'){ calls.push(data); return list([]); }
  });
  const input=p.getByPlaceholder('搜索公司名称');
  await input.fill('  本地  ');
  await input.press('Enter');
  await p.waitForLoadState('networkidle');
  await button(p,'重置').click();
  await p.waitForLoadState('networkidle');
  assert.equal(calls.at(-2).companyName,'本地');
  assert.equal(calls.at(-1).companyName,undefined);
});

test('待开票角标进入未开票，侧栏仍可查看全部',async t=>{
  const calls=[];
  const p=await screen(t,'orders',(name,data)=>{
    if(name==='countPendingInvoices') return {success:true,total:3};
    if(name==='queryInvoices'){ calls.push(data); return {...list([]),page:1,pageSize:20}; }
  });
  const entry = p.waitForResponse(res => res.url().endsWith('/__local-api') && res.request().postDataJSON().name==='queryInvoices');
  await p.locator('.invoice-chip').click();
  await entry;
  await p.waitForURL('**/#/invoices');
  await p.waitForLoadState('networkidle');
  assert.equal(calls.at(-1).status,'unpaid');
  const all = p.waitForResponse(res => res.url().endsWith('/__local-api') && res.request().postDataJSON().name==='queryInvoices');
  await p.locator('#hc-navigation button[aria-current=page]').click();
  await all;
  await p.waitForLoadState('networkidle');
  assert.equal(calls.at(-1).status,undefined);
});

test('采购只读用户能看应付清单且无写入口', async t=>{
  const p=await screen(t,'purchases',name=>{
    if(name==='getUserRole')return role(['/purchases']);
    if(name==='managePurchases')return list([{_id:'a',purchaseNumber:'LOCAL',paymentStatus:'pending',quantity:2,unitPrice:1200,payableAmount:2400}]);
  });
  await button(p,'应付清单').click();
  await text(p,'最终应付金额').waitFor();
  assert.equal(await p.getByRole('button',{name:/新增采购单|下一步|确认付款|编辑|删除/}).count(),0);
});

test('采购读取失败可重试且不提示零条，关闭前确认草稿',async t=>{
  let unavailable=true;
  const p=await screen(t,'purchases',name=>name==='managePurchases' && (unavailable ? failure:list([])));
  await button(p,'重试').waitFor();
  assert.doesNotMatch(await p.locator('body').innerText(),/共 0 条|暂无采购/);
  unavailable=false;
  await button(p,'重试').click();
  await button(p,'新增采购单').click();
  const close=button(p,'关闭采购单表单');
  const form=p.getByRole('dialog');
  const quantity=form.locator('input[type=number]').first();
  await quantity.fill('18');
  let confirmed=0;
  p.once('dialog',d=>{ confirmed++; return d.dismiss(); });
  await close.click();
  assert.equal(confirmed,1);
  assert.equal(await quantity.inputValue(),'18');
  p.once('dialog',d=>d.accept());
  await close.click();
  await close.waitFor({state:'hidden'});
});

test('后台设置加载失败不发全局错误，登录日志显式查询',async t=>{
  const logs=[];
  const p=await screen(t,'settings',(name,data)=>{
    if(name==='manageSfConfig'||name==='manageCounter') return failure;
    if(name==='manageLoginLogs'){ logs.push(data); return list([]); }
  });
  await p.getByText('获取计数器失败',{exact:true}).waitFor();
  assert.equal(await p.locator('.t-message--error').count(),0);
  await text(p,'登录日志').first().click();
  const username=p.getByPlaceholder('搜索用户名');
  await username.waitFor();
  await p.waitForLoadState('networkidle');
  const initial=logs.length;
  await username.pressSequentially('abc',{delay:80});
  assert.equal(logs.length,initial);
  await username.press('Enter');
  await p.waitForLoadState('networkidle');
  assert.equal(logs.at(-1).username,'abc');
});

test('型号字典加载失败不开放种子初始化',async t=>{
  const p=await screen(t,'models',name=>name==='manageProductModels' && failure,'?apiModels');
  await p.getByRole('alert').filter({hasText:failure.errMsg}).first().waitFor();
  assert.equal(await p.getByText(/初始化种子|暂无型号数据/).count(),0);
});

test('型号统计单日翻页，多型号单据汇总不重复计单',async t=>{
  const calls=[];
  const p=await screen(t,'stats/models',(name,data)=>{
    if(name!=='queryRecords')return;
    calls.push(data);
    if(data.type==='outbound')return list([]);
    const a={_id:'a',phoneModels:[{model:'型号甲',quantity:2},{model:'型号乙',quantity:1}]};
    return data.cursor?list([a,{_id:'b',phoneModels:[{model:'型号甲',quantity:4}]}]):{...list([a]),cursor:1,hasMore:true};
  });
  await p.getByLabel('统计日期').fill('2026-12-30');
  await button(p,'查询').click();
  await text(p,'型号甲').waitFor();
  assert.equal(calls.length,3);
  assert.ok(calls.every(call=>call.startDate===call.endDate && call.limit===100));
  assert.equal(await text(p,'入库订单数').locator('..').locator('p').last().innerText(),'2');
  assert.match(await text(p,'型号甲').locator('xpath=ancestor::tr').innerText(),/6/);
});

test('订单详情按状态开放操作，选择已出库单时禁止合并',async t=>{
  const p=await screen(t,'orders',name=>name==='queryOrders' && list(['unshipped','shipped'].map((status,i)=>({
    _id:'row-'+i,serialNumber:10+i,customerName:'本地客户'+i,orderType:'newBusiness',needsOutbound:true,status,
    products:[{productName:'手机',quantity:1}],outboundRecordId:i?'old':'',date:'2026-12-30',
  }))));
  const rows=p.locator('tbody tr');
  assert.ok(await rows.filter({hasText:'本地客户1'}).locator('input[type=checkbox]').first().isDisabled());
  await button(rows.filter({hasText:'本地客户0'}),'详情').first().click();
  const drawer=p.locator('.t-drawer:visible').first();
  for(const label of ['复制简介','编辑','发货','生成出库单'])await button(drawer,label).waitFor();
  await capture(p,'订单详情操作');
  await button(drawer,'编辑').click();
  await p.locator('.order-wizard').waitFor();
});

test('复制订单修改货品保留出库选择，保存重试复用草稿和序号',async t=>{
  let count=0;
  const payloads=[];
  const p=await screen(t,'orders',(name,data)=>{
    if(name==='getAndIncrementCounter')return {success:true,value:++count+120};
    if(name==='saveOrders'){
      payloads.push(data);
      return payloads.length===1?{success:false,errMsg:'本地模拟响应丢失'}:{success:true,replayed:true,savedIds:['saved']};
    }
  });
  await button(p.locator('tbody tr').filter({hasText:'本地测试客户A'}),'更多').first().click();
  await text(p,'复制订单').first().click();
  const dialog=p.locator('.t-dialog:visible').filter({hasText:'复制订单'});
  const next=()=>button(dialog,'确认并进入下一步').click();
  await next();
  await dialog.getByPlaceholder('请填写网店订单号').fill('LOCAL-RETRY');
  await next();
  await next();
  await button(dialog,'需要出库').click();
  await dialog.locator('.t-select:visible').first().click();
  await p.locator('.t-select-option:visible').filter({hasText:/到付|收方付/}).first().click();
  await button(dialog,'暂不生成').click();
  await button(dialog,'上一步').click();
  await button(dialog,'添加货品').click();
  await button(dialog,'删除').last().click();
  await next();
  assert.equal(await button(dialog,'需要出库').getAttribute('aria-pressed'),'true');
  assert.equal(await button(dialog,'暂不生成').getAttribute('aria-pressed'),'true');
  await next();
  await next();
  const submit=button(dialog,'确认创建订单');
  await submit.click();
  await p.getByText(/本地模拟响应丢失/).first().waitFor();
  await submit.click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(count,1);
  assert.equal(payloads.length,2);
  assert.ok(payloads[0].draftId);
  assert.deepEqual(payloads[0],payloads[1]);
  assert.equal(payloads[0].orders[0].shippingFee,'cod');
});

test('客户停用可取消，详情可以编辑客户主档案',async t=>{
  const row={_id:'client',displayName:'客户甲',status:'active',linkedOrderCount:0,aliasCount:0,recipientCount:0};
  const calls=[];
  const p=await screen(t,'customers',(name,data)=>{
    if(name!=='manageCustomers')return;
    calls.push(data.action);
    return data.action==='list'?list([row]):ok({...row,aliases:[],recipients:[],recentOrders:[]});
  });
  let prompt='';
  p.once('dialog',d=>{prompt=d.message();return d.dismiss();});
  await button(p,'停用').first().click();
  assert.match(prompt,/客户甲/);
  assert.ok(!calls.includes('disable'));
  await button(p,'详情').first().click();
  await button(p,'编辑客户').click();
  await text(p,'编辑客户主档案').first().waitFor();
});

test('删除角色需明确确认，取消不提交',async t=>{
  const calls=[];
  const p=await screen(t,'settings',(name,data)=>{
    if(name==='manageRoles'){
      calls.push(data.action);
      return list([{_id:'local',name:'本地演示角色',pagePermissions:[],actionPermissions:[]}]);
    }
  });
  await text(p,'角色管理').first().click();
  let prompt='';
  p.once('dialog',d=>{prompt=d.message();return d.dismiss();});
  await button(p,'删除').first().click();
  assert.match(prompt,/本地演示角色/);
  assert.ok(!calls.includes('delete'));
});

test('顺丰后台查询错误留在原标签，直接寄件核对不会重复创建',async t=>{
  let resolve;
  const calls=[];
  const p=await screen(t,'orders',(name,data)=>{
    if(name==='querySfExpressOrders')return new Promise(done=>{resolve=done;});
    if(name==='manageDirectSf'){
      calls.push(data.action);
      if(data.action==='get')return ok({_id:'shipment',receiver:{contact:'甲'},sender:{contact:'乙'},parcel:{cargoName:'本地模拟货品'},status:'unknown',createdAt:'2026-12-30'});
      return ok({items:[],hasMore:false});
    }
  });
  await p.evaluate(()=>sessionStorage.setItem('hc-direct-sf-pending:user',JSON.stringify({
    requestId:'local-request-0001',receiver:{contact:'甲'},
  })));
  const nav=p.locator('#hc-navigation');
  const query=p.waitForResponse(res=>res.url().endsWith('/__local-api')&&res.request().postDataJSON().name==='querySfExpressOrders');
  await button(nav,'顺丰快递').click();
  await p.getByRole('tab',{name:'直接寄件'}).waitFor();
  await button(nav,'订单管理').click();
  await p.waitForURL('**/#/orders');
  resolve(failure);
  await query;
  await button(p,'新增订单').waitFor();
  assert.equal(await p.locator('.t-message--error').count(),0);
  await button(nav,'顺丰快递').click();
  await p.getByText(/顺丰订单查询失败/).first().waitFor();
  await p.getByRole('tab',{name:'直接寄件'}).click();
  await button(p,'仅核对已有记录').click();
  await text(p,'寄件详情').waitFor();
  assert.ok(calls.includes('get') && !calls.includes('create'));
  assert.equal(await p.evaluate(()=>sessionStorage.getItem('hc-direct-sf-pending:user')),null);
});

test('客户出入库核对可联想别名，生成前不自动合并不同名称',async t=>{
  const names=[];
  const p=await screen(t,'stats/reconciliation',(name,data)=>{
    if(name==='manageCustomers'&&data.scope==='orderSuggestions'){
      return ok([{_id:'one',displayName:'张三',aliases:[{_id:'alias',name:'张小三',salesChannel:'平台'}]}]);
    }
    if(name==='queryRecords'){
      names.push(data.customerName);
      return {success:true,rows:[],version:'local',issues:0};
    }
  });
  await p.getByPlaceholder('输入主名称或别名').fill('小三');
  await p.getByRole('button',{name:/张小三.*别名/}).click();
  assert.deepEqual(names,[]);
  await button(p,'生成核对表').click();
  await button(p,'重新生成').waitFor();
  assert.deepEqual(names,['张小三']);
});
