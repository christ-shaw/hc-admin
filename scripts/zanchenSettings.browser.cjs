const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('./paijitang-local/node_modules/playwright');

test('系统设置移除旧设备和采集授权入口，编辑财务权限保留已有的其他授权', async t => {
  const { outputFiles } = await build({
    stdin: { loader: 'tsx', resolveDir: path.join(__dirname, '..'), contents: `
      import { createRoot } from 'react-dom/client';
      import { SettingsPage } from './src/pages/Settings';
      createRoot(document.getElementById('app')).render(<SettingsPage />);
    ` },
    jsx: 'automatic', bundle: true, write: false, outfile: 'settings.js',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false',
      'import.meta.env.VITE_MOBILE_INCOME_ENABLED': '"1"', 'import.meta.env.VITE_RRZU_FINANCE_ENABLED': '"1"' },
    plugins: [{ name: 'local-settings', setup(builder) {
      builder.onResolve({ filter: /\/(cloudbase|usePermission|DictionaryContext|TabWorkspaceContext)$/ },
        () => ({ path: 'local', namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `
        export const callFunction = window.hc, AI_MODEL_OPTIONS = [];
        export const getAIModelConfig = () => ({group:'test',model:'test'});
        export const setAIModelConfig = () => {}, getCurrentPermissionUserPayload = async () => ({});
        export const DICT_CODES = { salesperson: 'salesperson' }, useDictionaries = () => ({ getOptions: () => [] });
        export const useTabDirty = () => {};
        export const usePermission = () => ({ status:'ready', can:() => true, refreshPermissions() {} });
      ` }));
    } }],
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('pageerror', error => console.error(error.message, error.stack?.slice(0,300)));
  page.setDefaultTimeout(6000);
  await page.route(/^https?:/, route => route.abort());
  const role = {
    _id: 'sample', name: '测试角色', pagePermissions: ['/finance/zanchen-transactions'],
    actionPermissions: ['zanchen:read', 'zanchen:devices', 'zanchen:sync'],
  };
  const calls = [];
  let saved;
  await page.exposeFunction('hc', (name, input) => {
    calls.push(name);
    if (name === 'manageCounter') return { success: true, value: 1 };
    if (name === 'manageSfConfig') return { success: true, env: 'sandbox' };
    if (name === 'manageRoles' && input.data.action === 'list') return { success: true, data: [role] };
    if (name === 'manageRoles' && input.data.action === 'update') {
      saved = input.data;
      return { success: true };
    }
    throw Error('Unexpected call: ' + name);
  });
  await page.setContent('<div id="app"></div>');
  await page.addStyleTag({ path: require.resolve('tdesign-react/dist/tdesign.min.css') });
  for (const file of outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
  }
  await page.getByText('全部设置', { exact:true }).waitFor({ state:'attached' });
  assert.equal(await page.getByText(/赞晨采集设备|单日采集任务|批量补采|已发布租金收支/).count(), 0);
  await page.getByText('角色管理', { exact:true }).click();
  await page.getByText('编辑', { exact:true }).click();
  await page.getByLabel('查看赞晨租金明细').waitFor();
  assert.equal(await page.getByText(/赞晨采集设备|赞晨采集任务/).count(), 0);
  assert.ok(await page.getByLabel('赞晨租金收支', { exact:true }).isChecked());
  assert.ok(await page.getByLabel('查看赞晨租金汇总和核对金额').isChecked());
  assert.equal(await page.getByLabel('发起赞晨租金重算').count(), 1);
  await page.getByLabel('查看赞晨租金明细').check();
  await page.getByText('保存', { exact:true }).click();
  await page.getByLabel('查看赞晨租金明细').waitFor({ state:'hidden' });
  assert.deepEqual(saved.actionPermissions, [...role.actionPermissions, 'zanchen:detail']);
  assert.deepEqual(saved.pagePermissions, role.pagePermissions);
  assert.ok(!calls.includes('manageZanchenTransactions'));
});
