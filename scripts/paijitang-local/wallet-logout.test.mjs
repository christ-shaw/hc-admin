import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

test('凭据为空时，随插件打包的 CloudBase SDK 能完成退出，再次打开仍为未登录', async () => {
  const browser=await chromium.launch({
    executablePath:process.env.WALLET_TEST_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    headless:true
  });
  try {
    const page=await browser.newPage();
    const extension=new URL('../../extensions/paijitang-wallet/',import.meta.url);
    const files=new Map([
      ['/',{contentType:'text/html',body:'<!doctype html><title>钱包会话测试</title>'}],
      ['/sdk.js',{contentType:'text/javascript',body:await readFile(new URL('vendor/cloudbase.full.js',extension))}],
      ['/sdk-account.js',{contentType:'text/javascript',body:await readFile(new URL('sdk-account.js',extension))}]
    ]);
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      const file=url.origin==='http://localhost' && files.get(url.pathname);
      return file ? route.fulfill(file) : route.abort();
    });
    async function open() {
      await page.goto('http://localhost/');
      await page.addScriptTag({url:'/sdk.js'});
    }
    await open();
    const result=await page.evaluate(async()=>{
      const {handle,messageOf}=await import('/sdk-account.js');
      const auth=cloudbase.init({env:'cloud1-8gvbotkt966e5e19'}).auth({persistence:'local'});
      const original=await auth.signOut();
      const fixed=await handle({action:'logout',expected:{uid:'fixture-user'}});
      return {original:messageOf(original.error),fixed};
    });
    assert.match(result.original,/reading 'scope'/);
    assert.deepEqual(result.fixed,{account:null});
    await open();
    assert.deepEqual(await page.evaluate(async()=>(await import('/sdk-account.js')).handle({action:'restore'})),{account:null});
  } finally { await browser.close(); }
});

test('普通退出失败保留错误，不当作成功退出',async()=>{
  let attempts=0;
  globalThis.cloudbase={init:()=>({auth:()=>({signOut:async()=>{
    attempts++;
    return {error:new Error('网络连接失败')};
  }})})};
  try {
    const {handle}=await import('../../extensions/paijitang-wallet/sdk-account.js');
    await assert.rejects(handle({action:'logout'}),/网络连接失败/);
    assert.equal(attempts,1);
  } finally {delete globalThis.cloudbase;}
});
