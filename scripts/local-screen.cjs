// LOCAL_APP_PORT=5414 npm run dev:local. No production accounts or network calls.
const assert = require('node:assert/strict');
const { before, after } = require('node:test');
const { chromium } = require('./paijitang-local/node_modules/playwright');
const origin = `http://127.0.0.1:${Number(process.env.LOCAL_APP_PORT || 5414)}/`;
const button = (root, name) => root.getByRole('button', { name, exact:true });
const text = (root, name) => root.getByText(name, { exact:true });
const ok = data => ({ success:true, data });
const role = (pagePermissions, actionPermissions = []) => ({
  success:true, initialized:true, status:'ready', data:{ roleId:'local', pagePermissions, actionPermissions },
});
let browser;
before(async () => { browser = await chromium.launch({channel:'msedge'}); });
after(async () => { await browser?.close(); });

async function screen(t, path, respond, search = '', viewport = {width:1366,height:768}) {
  const page = await browser.newPage({viewport,locale:'zh-CN'});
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
    const json = await respond(name,payload.data || payload);
    if (json) return route.fulfill({json});
    if (name==='manageAnnouncements') return route.fulfill({json:ok([])});
    if (name==='countPendingInvoices') return route.fulfill({json:{success:true,total:0}});
    return route.continue();
  });
  await page.goto(origin+search+'#/'+path,{waitUntil:'networkidle',timeout:25000});
  return page;
}

module.exports = { origin, screen, text, button, ok, role };
