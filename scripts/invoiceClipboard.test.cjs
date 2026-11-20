const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const ts = require('typescript');
const moduleValue = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/utils/invoiceClipboard.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { module: moduleValue, exports: moduleValue.exports, File, Date });
const { getPastedFiles, clipboardImageFile } = moduleValue.exports;
test('截图和多文件直接保留名称与内容，不重复读取 items', () => {
  const png = new File(['image'], '截图.png', { type: 'image/png' });
  const pdf = new File(['pdf'], '附件.pdf', { type: 'application/pdf' });
  const files = getPastedFiles({ files: [png, pdf], items: [{ kind: 'file', getAsFile() { assert.fail('不应重复读取'); } }] });
  assert.equal(files.length, 2); assert.equal(files[0], png); assert.equal(files[1], pdf);
});
test('兼容仅提供 items 的浏览器，并忽略文字和空文件', () => {
  const file = new File(['image'], '截图.png', { type: 'image/png' });
  const files = getPastedFiles({ files: [], items: [{ kind: 'string', getAsFile() { assert.fail(); } }, { kind: 'file', getAsFile: () => null }, { kind: 'file', getAsFile: () => file }] });
  assert.equal(files.length, 1); assert.equal(files[0], file);
  assert.equal(getPastedFiles({ files: [], items: [{ kind: 'string' }] }).length, 0);
});
test('剪贴板截图生成可上传文件，保留 MIME 和二进制内容', async () => {
  const blob = new Blob(['example'], { type: 'image/jpeg' });
  const file = clipboardImageFile(blob, 1);
  assert.match(file.name, /^粘贴截图-\d+-2\.jpg$/);
  assert.equal(file.type, 'image/jpeg'); assert.equal(await file.text(), 'example');
});
