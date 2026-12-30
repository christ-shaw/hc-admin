const assert = require('node:assert/strict');
const test = require('node:test');
const { buildSync } = require('esbuild');
const { runInNewContext } = require('node:vm');
const result = buildSync({entryPoints:['src/utils/format.ts'],bundle:true,format:'cjs',write:false});
const mod = {exports:{}};
runInNewContext(result.outputFiles[0].text,{module:mod});
const {formatCents,formatCNY} = mod.exports;

test('元和分的展示统一千分位、负号及小数精度',()=>{
  assert.equal(formatCNY(12345.6),'¥12,345.60');
  assert.equal(formatCents(1234560),formatCNY(12345.6));
  assert.equal(formatCents(-1),'-¥0.01');
  assert.equal(formatCNY(-2345),'-¥2,345.00');
});

test('零金额与缺失或无效的金额分开显示',()=>{
  for (const value of [0,-0]) assert.equal(formatCents(value),'¥0.00');
  for (const value of [null,undefined,NaN,Infinity,-Infinity]) assert.equal(formatCents(value),'—');
});
