const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const XLSX = require('xlsx');
const api = {};
const source = ts.transpileModule(fs.readFileSync('src/utils/inventoryWorkbook.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
new Function('exports', 'require', source)(api, require);
const columns = ['货品编号','货品名称','规格','原始库存','现有库存'];
const book = rows => ({ Sheets: { 成品库存: XLSX.utils.aoa_to_sheet(rows) } });
test('空白与真实零值区分，保留物理行号、负数与重复编号', () => {
  const result = api.readInventory(book([columns, [], ['A','机型','',' ',0], ['A','机型','',3,-1]]));
  assert.equal(result.first, 'finished');
  assert.deepEqual(result.present, ['finished']);
  assert.deepEqual(result.warnings, ['成品库存 第 3 行 · 原始库存（D3）']);
  assert.deepEqual(result.data.finished.map(r=>[r.currentStock,r.blanks]), [[0,['原始库存']],[-1,[]]]);
});
test('分辨缺少工作表、表头错误和空表', () => {
  assert.throws(() => api.readInventory({Sheets:{}}), /未找到/);
  assert.throws(() => api.readInventory(book([columns.slice(0,4)])), /缺少列「现有库存」/);
  assert.equal(api.readInventory(book([columns])).data.finished.length, 0);
});
test('数字或公式错误提供工作表、行号与列位置', () => {
  for (const value of ['abc', 'Infinity', false, {t:'e',v:7}]) {
    assert.throws(() => api.readInventory(book([columns, ['A','货品','',10,value]])), /成品库存 第 2 行 · 现有库存（E2）/);
  }
});
test('货品编号保留补零和文本长号，拒绝已可能失真的数字长号', () => {
  const long = '987654321012345678';
  const result = api.readInventory(book([columns,[{t:'n',v:23,z:'00000'},'甲','',1,1],[long,'乙','',0,0]]));
  assert.deepEqual(result.data.finished.map(row=>row.productCode), ['00023',long]);
  assert.throws(()=>api.readInventory(book([columns,[Number(long),'货品','',1,1]])), /第 2 行.*货品编号.*文本/);
});
