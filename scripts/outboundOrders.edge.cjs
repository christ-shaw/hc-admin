// LOCAL_APP_PORT=5429 npm run dev:local
const { chromium } = require('./paijitang-local/node_modules/playwright');
const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const base = 'http://127.0.0.1:5429/';
const button = (root, name) => root.getByRole('button', { name, exact: true });

test('从出库列表、详情反查订单，失败可重试，按订单权限显示入口', async t => {
  const app = fixture();
  const order = app.tables.orders.source;
  app.tables.orders = {
    a: { ...order, _id:'a', serialNumber:101, customerName:'订单甲' },
    b: { ...order, _id:'b', serialNumber:102, customerName:'订单乙', outboundRecordId:'merged' },
    c: { ...order, _id:'c', serialNumber:103, customerName:'订单丙', trackingNumber:'SHARED' },
  };
  const record = { outboundDate:'2026-12-30', outboundStatus:'completed', phoneModels:[] };
  app.tables.outbound_records = {
    old: { ...record, _id:'old', customerName:'旧单', linkedOrderId:'a' },
    merged: { ...record, _id:'merged', customerName:'合并单', orderLines:[{orderId:'a'}] },
    single: { ...record, _id:'single', source:'order', orderIds:['a'], customerName:'普通单' },
    empty: { ...record, _id:'empty', customerName:'手工单', trackingNumber:'SHARED' },
  };
  const query = endpoint('queryOrders', app);
  const browser = await chromium.launch({channel:'msedge', headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1280,height:850}});
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  let failOnce = false, limited = false;
  await page.route('**/*', async route => {
    const url = route.request().url();
    if (!url.startsWith(base)) return route.abort();
    if (!url.endsWith('/__local-api')) return route.continue();
    const {name, payload} = route.request().postDataJSON();
    const data = payload.data || payload;
    if (limited && name === 'getUserRole') return route.fulfill({json:{success:true,initialized:true,status:'ready',
      data:{pagePermissions:['/','/outbound'],actionPermissions:[]}}});
    if (name === 'queryRecords' && data.type === 'outbound') return route.fulfill({json:{
      success:true, data:Object.values(app.tables.outbound_records), total:4, hasMore:false, cursor:null,
    }});
    if (name === 'queryOrders' && data.outboundRecordId) {
      if (failOnce) {
        failOnce = false;
        return route.fulfill({json:{success:false, errMsg:'模拟反查失败'}});
      }
      return route.fulfill({json:await query({data})});
    }
    return route.continue();
  });
  const nav = page.getByRole('navigation', {name:'业务导航'});
  const drawer = page.locator('.t-drawer:visible');
  const list = page.locator('.order-table:visible');
  const row = name => list.locator('tbody tr').filter({hasText:name});
  const lookup = root => button(root,'查看关联订单');
  await page.goto(base+'#/outbound');
  await lookup(row('旧单')).click();
  await drawer.getByText('订单甲',{exact:true}).first().waitFor();
  await button(drawer,'关闭').last().click();
  await button(nav,'出库记录').click();
  await button(row('合并单'),'详情').click();
  await lookup(drawer).click();
  await row('订单乙').first().waitFor();
  assert.equal(await row('订单甲').count(),1);
  assert.equal(await row('订单丙').count(),0);
  await drawer.waitFor({state:'hidden'});
  await button(nav,'出库记录').click();
  failOnce = true;
  await lookup(row('手工单')).click();
  await page.getByText(/模拟反查失败/).first().waitFor();
  assert.equal(await row('订单乙').count(),0);
  await button(page.getByRole('alert').filter({hasText:'模拟反查失败'}),'重试').click();
  await page.getByText('未找到符合条件的关联订单').waitFor();
  await button(page,'退出关联查看').click();
  await page.getByText('仅显示该出库记录的关联订单。').waitFor({state:'hidden'});
  await button(nav,'出库记录').click();
  await button(row('普通单'),'详情').click();
  await button(drawer,'编辑').click();
  const edit = page.locator('.t-dialog:visible').filter({hasText:'编辑记录'});
  const tracking = edit.getByPlaceholder('请输入快递单号');
  await tracking.fill('TEST123456');
  await lookup(edit).click();
  await drawer.getByText('订单甲',{exact:true}).first().waitFor();
  await button(drawer,'关闭').last().click();
  await button(nav,'出库记录').click();
  await tracking.waitFor();
  assert.equal(await tracking.inputValue(),'TEST123456');
  page.on('dialog', dialog => dialog.accept());
  await button(edit,'取消').click();
  limited = true;
  await page.goto(base+'#/outbound');
  await page.reload();
  await button(row('旧单'),'详情').click();
  await drawer.getByText('基本信息').waitFor();
  assert.equal(await lookup(page).count(),0);
  assert.deepEqual(errors,[]);
});
