const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function setup({ blocked = false, throwingPrinter = false } = {}) {
  const events = [], timers = [];
  let load;
  const popup = { closed: false, document: { title: '', body: { innerHTML: '' } },
    addEventListener: (event, cb, options) => { assert.equal(event, 'load'); assert.equal(options.once, true); events.push('listener'); load = cb; },
    location: { replace: url => { events.push('navigate:' + url); load(); } },
    focus: () => events.push('focus'), print: () => { events.push('print'); if (throwingPrinter) throw new Error('browser disallows auto print'); },
    close: () => { popup.closed = true; events.push('close'); } };
  const window = { open: () => { events.push('open'); return blocked ? null : popup; }, atob: s => Buffer.from(s, 'base64').toString('binary'),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; } };
  const source = ts.transpileModule(fs.readFileSync(require('node:path').join(__dirname, '../src/utils/sfPdfPrint.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, window, Blob, Uint8Array, Error,
    URL: { createObjectURL: blob => { assert.equal(blob.type, 'application/pdf'); return 'blob:waybill'; }, revokeObjectURL: url => events.push('revoke:' + url) } });
  return { ...module.exports, events, timers, popup };
}
const pdf = { pdfBase64: Buffer.from('%PDF-1.4 test').toString('base64') };
test('opens before awaiting network and registers load before navigation; prints and releases URL', async () => {
  const s = setup(); let finish;
  const result = s.printSfPdf(() => { s.events.push('request'); return new Promise(resolve => { finish = resolve; }); });
  assert.deepEqual(s.events, ['open', 'request']); finish(pdf); assert.equal(await result, pdf);
  assert.deepEqual(s.events, ['open', 'request', 'listener', 'navigate:blob:waybill']);
  s.timers.find(t => t.ms === 500).fn(); assert.deepEqual(s.events.slice(-2), ['focus', 'print']);
  s.timers.find(t => t.ms === 300000).fn(); assert.equal(s.events.at(-1), 'revoke:blob:waybill');
});
test('blocked popup never sends a PDF request or changes download counters', async () => {
  const s = setup({ blocked: true }); let requests = 0;
  await assert.rejects(s.printSfPdf(async () => { requests++; return pdf; }), /拦截/);
  assert.equal(requests, 0);
});
test('failed PDF request closes the placeholder without printing', async () => {
  const s = setup(); await assert.rejects(s.printSfPdf(async () => { throw new Error('provider failed'); }), /provider failed/);
  assert.equal(s.popup.closed, true); assert.ok(!s.events.includes('print'));
});
test('order batch printing uses supplied windows without opening more popups', async () => {
  const s = setup(); await s.printSfPdf(async () => pdf, s.popup);
  assert.ok(!s.events.includes('open')); assert.ok(s.events.includes('navigate:blob:waybill'));
});
test('missing PDF or user-closed placeholder never triggers printing', async () => {
  const a = setup(); await assert.rejects(a.printSfPdf(async () => ({})), /未返回/); assert.equal(a.popup.closed, true);
  const b = setup(); await assert.rejects(b.printSfPdf(async () => { b.popup.closed = true; return pdf; }), /窗口已关闭/);
  assert.ok(!b.events.includes('listener'));
});
test('browser refusing automatic printing still leaves the PDF open for manual printing', async () => {
  const s = setup({ throwingPrinter: true }); await s.printSfPdf(async () => pdf);
  assert.doesNotThrow(() => s.timers.find(t => t.ms === 500).fn()); assert.equal(s.popup.closed, false);
});
