import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

// Exercise the worker's popup entry points without a browser or a real archive.
let receive;
const listener = { addListener() {} };
const previous = globalThis.chrome;
globalThis.chrome = {
  storage: { local: {
    async setAccessLevel() {}, async get() { return {}; }, async set() {},
    async getKeys() { return []; },
    async remove() { assert.fail('身份未确认时不应清空缓存'); },
  } },
  alarms: { onAlarm: listener, async get() { return {}; } },
  notifications: { onClicked: listener },
  downloads: { onDeterminingFilename: listener },
  runtime: {
    onInstalled: listener, onStartup: listener,
    onMessage: { addListener(fn) { receive = fn; } },
    getURL: path => 'chrome-extension://test/' + path,
    async sendMessage() {},
  },
};
after(() => {
  if (previous === undefined) delete globalThis.chrome;
  else globalThis.chrome = previous;
});
await import('../../extensions/paijitang-wallet/worker.js');

const unloaded = { status: 'unloaded' };
const complete = { status: 'complete', url: 'https://www.paijitang.com/backend/wallet/bill' };
async function run(message, states, company = '测试公司甲') {
  const events = [];
  let id = 0;
  chrome.tabs = {
    async create({active}) {
      assert.equal(active, false);
      events.push('open' + ++id);
      return { id };
    },
    async update() {},
    async get() { return states.shift() ?? assert.fail('发生额外的页面加载'); },
    async remove(tab) { events.push('close' + tab); },
  };
  chrome.scripting = {
    async executeScript() { return [{documentId:'current', result:{name:company, value:company}}]; },
  };
  const reply = await new Promise(resolve => {
    assert.equal(receive(message, {url:chrome.runtime.getURL('popup.html')}, resolve), true);
  });
  await setImmediate(); // Allow the worker to release its task lock after replying.
  return {reply, events};
}

const identify = {mode:'identify-company'};
const cleanup = {mode:'clear-cache', excelCompany:'测试公司甲'};
const reopened = ['open1','close1','open2','close2'];

test('核对页未加载时先释放失效页，再在新后台页核对公司', async () => {
  const {reply, events} = await run(identify, [unloaded, complete]);
  assert.deepEqual(events, reopened);
  assert.equal(reply.company, '测试公司甲');
});

test('两次未加载后终止清理，释放标签和任务锁', async () => {
  const {reply, events} = await run(cleanup, [unloaded, unloaded]);
  assert.deepEqual(events, reopened);
  assert.match(reply.error, /核对页未能加载/);
  assert.equal(await new Promise(resolve => receive({mode:'wallet-busy'}, {url:chrome.runtime.getURL('popup.html')}, resolve)), false);
});

test('重开后公司发生变化时拒绝清理', async () => {
  const {reply, events} = await run(cleanup, [unloaded, complete], '测试公司乙');
  assert.deepEqual(events, reopened);
  assert.match(reply.error, /账号已切换/);
});

test('仍在导航的标签保留，登录失效时不自动重试', async () => {
  const {reply, events} = await run(cleanup, [
    {...unloaded,pendingUrl:complete.url}, {status:'complete',url:'https://www.paijitang.com/login'},
  ]);
  assert.deepEqual(events, ['open1','close1']);
  assert.match(reply.error, /需要登录/);
});
