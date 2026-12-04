const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), ts = require('typescript'), vm = require('node:vm');
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/utils/sfWorkspace.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports: exportsObject });
const access = exportsObject.getSfWorkspaceAccess;
test('shared SF entry preserves orders-only access without granting direct shipping', () => {
 const result = access(['/orders'], ['sf:print']); assert.equal(result.orders, true); assert.equal(result.direct, false);
});
test('direct-only staff can use shared entry without viewing business orders', () => {
 const result = access(['/direct-shipping'], ['directSf:read','directSf:print']); assert.equal(result.orders, false); assert.equal(result.direct, true);
});
test('direct tab requires both page and read permission; create/print alone are insufficient', () => {
 for (const [pages, actions] of [[[], ['directSf:read']], [['/direct-shipping'], []], [['/direct-shipping'], ['directSf:create','directSf:print']]]) assert.equal(access(pages, actions).direct, false);
});
test('combined and wildcard permissions keep original tab access rules', () => {
 const both = access(['/orders','/direct-shipping'], ['directSf:read']); assert.equal(both.orders && both.direct, true);
 const admin = access(['/orders'], ['*']); assert.equal(admin.orders && admin.direct, true);
 const noOrders = access([], ['*']); assert.equal(noOrders.orders, false); assert.equal(noOrders.direct, true);
});
