// Start the isolated backend with LOCAL_APP_PORT=5428 npm run dev:local.
const { chromium } = require('./paijitang-local/node_modules/playwright');
const assert = require('node:assert/strict');
const base = 'http://127.0.0.1:5428/';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const file = name => ({ name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1250, height: 800 } });
  page.setDefaultTimeout(7500);
  const writes = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const confirmations = [];
  page.on('dialog', dialog => {
    confirmations.push(dialog.message());
    return dialog.accept();
  });
  await page.route('**/*', async route => {
    const url = route.request().url();
    if (!url.startsWith(base)) return route.abort();
    if (url.includes('/full-cloudbase.ts')) {
      const response = await route.fetch();
      const body = (await response.text())
        .replace(/export const uploadToCloudStorage = [\s\S]*?(?=export const getCloudFileURLs)/, `export const uploadToCloudStorage = async path => {
          window.uploadCount = (window.uploadCount || 0) + 1;
          if (window.uploadCount === 2) throw Error('模拟上传失败');
          return 'cloud://local/' + path;
        };`)
        .replace(/export const getCloudFileURLs = [^\n]+/, `export const getCloudFileURLs = async ids =>
          ids.map(fileID => ({fileID, tempFileURL: 'data:image/png;base64,${png}'}));`);
      return route.fulfill({ response, body });
    }
    if (url.endsWith('/__local-api')) {
      const { name, payload } = route.request().postDataJSON();
      if (name === 'updateRecord') writes.push(payload.data);
    }
    return route.continue();
  });
  try {
    await page.goto(base + '#/');
    const btn = (root, name) => root.getByRole('button', { name, exact: true }).first();
    await btn(page.getByRole('navigation', { name: '业务导航' }), '出库记录').click();
    const editor = page.locator('.t-dialog:visible').filter({ hasText: '编辑记录' });
    const edit = async () => {
      await btn(page.locator('.order-table:visible'), '详情').click();
      await btn(page.locator('.t-drawer:visible'), '编辑').click();
      await editor.waitFor();
    };
    const pick = async (name, files, root = editor) => {
      const chooser = page.waitForEvent('filechooser');
      await btn(root, name).click();
      await (await chooser).setFiles(files);
    };
    await edit();
    await pick('添加照片', [file('discard.png')]);
    await btn(editor, '取消').click();
    await editor.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.uploadCount || 0), 0);
    await edit();
    // The isolated server can still hold photos from a previous run.
    while (await editor.getByText('移除', { exact: true }).count()) {
      await btn(editor, '移除').click();
    }
    await pick('添加照片', [file('one.png'), file('two.png')]);
    await editor.getByText('出库照片（2）').waitFor();
    await editor.locator('img[alt="现场照片"]').first().click();
    const preview = page.getByAltText('出库照片预览');
    await preview.waitFor();
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });
    await editor.waitFor();
    await btn(editor, '保存').click();
    await page.getByText(/模拟上传失败/).first().waitFor();
    assert.equal(writes.length, 0);
    await btn(editor, '保存').click();
    await editor.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.uploadCount), 3);
    assert.deepEqual(Object.keys(writes[0].updateData), ['phonePhotos']);
    const original = writes[0].updateData.phonePhotos;
    await edit();
    await editor.getByText('出库照片（2）').waitFor();
    await pick('替换', [file('replacement.png')]);
    await editor.getByText('移除', { exact: true }).last().click();
    await btn(editor, '保存').click();
    await editor.waitFor({ state: 'hidden' });
    assert.deepEqual(writes[1].expectedPhonePhotos, original);
    assert.equal(writes[1].updateData.phonePhotos.length, 1);
    assert(!original.includes(writes[1].updateData.phonePhotos[0]));
    await btn(page.locator('.order-table:visible'), '详情').click();
    await page.locator('.t-drawer:visible').getByText('出库照片（1）').waitFor();
    await page.locator('.t-drawer:visible img[alt="现场照片"]').waitFor();
    console.log('PASS 出库取消不上传、批量添加、失败重试不重复上传、替换移除、详情刷新');

    await page.goto(base + '#/inbound');
    await page.getByRole('heading', { name: '入库记录', exact: true }).first().waitFor();
    const packages = editor.getByRole('region', { name: '包裹照片' });
    const phones = editor.getByRole('region', { name: '手机照片' });
    const save = async () => {
      await btn(editor, '保存').click();
      await editor.waitFor({ state: 'hidden' });
    };
    await edit();
    for (const group of [packages, phones]) {
      while (await group.getByText('移除', { exact: true }).count()) await btn(group, '移除').click();
    }
    await pick('添加照片', [file('box.png'), file('label.png')], packages);
    await pick('添加照片', [file('phone.png')], phones);
    await packages.getByText('包裹照片（2）').waitFor();
    await phones.getByText('手机照片（1）').waitFor();
    await packages.locator('img').first().click();
    await page.getByAltText('包裹照片预览').waitFor();
    await page.keyboard.press('Escape');
    await save();
    const first = writes[2];
    assert.equal(first.type, 'inbound');
    assert.deepEqual(Object.keys(first.updateData).sort(), ['packagePhotos', 'phonePhotos']);
    const { packagePhotos, phonePhotos } = first.updateData;
    assert(packagePhotos.every(id => id.startsWith('cloud://local/inbound/' + first.recordId + '/packagePhotos/')));
    assert(phonePhotos[0].startsWith('cloud://local/inbound/' + first.recordId + '/phonePhotos/'));
    await edit();
    await packages.getByText('包裹照片（2）').waitFor();
    await pick('替换', [file('new.png')], packages);
    await packages.getByText('移除', { exact: true }).last().click();
    await save();
    assert.deepEqual(writes[3].expectedPackagePhotos, packagePhotos);
    assert.deepEqual(Object.keys(writes[3].updateData), ['packagePhotos']);
    assert.equal(writes[3].updateData.packagePhotos.length, 1);
    assert(!packagePhotos.includes(writes[3].updateData.packagePhotos[0]));
    await edit();
    await packages.getByText('包裹照片（1）').waitFor();
    await btn(phones, '移除').click();
    await save();
    assert.match(confirmations.at(-1), /全部手机照片/);
    assert.deepEqual(writes[4].expectedPhonePhotos, phonePhotos);
    assert.deepEqual(writes[4].updateData, { phonePhotos: [] });
    await btn(page.locator('.order-table:visible'), '详情').click();
    const drawer = page.locator('.t-drawer:visible');
    await drawer.getByText('包裹照片（1）').waitFor();
    await drawer.locator('img[alt="现场照片"]').waitFor();
    assert.equal(await drawer.getByText(/手机照片/).count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS 入库分组添加、预览、单组替换和清空、保存后详情刷新');
  } catch (err) {
    console.error(errors, (await page.locator('body').innerText()).slice(-550));
    throw err;
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
