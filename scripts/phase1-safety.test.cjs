const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const ts = require('typescript');
const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');
const source = fs.readFileSync(require.resolve('../src/utils/orderImportResult.ts'), 'utf8');
const helpers = {};
require('node:vm').runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: helpers });
const { getImportOutcome } = helpers;
const orders = ['a', 'b', 'c'].map(_id => ({ _id }));

test('部分导入失败仅保留对应订单，再次提交的失败索引按本次批次计算', () => {
  const first = getImportOutcome(orders, { success:true, savedCount:1, failedCount:2,
    errors:[{index:1, error:'客户无效'}, {index:2, error:'明细缺失'}] });
  assert.equal(first.status, 'partial');
  assert.equal(first.saved, 1);
  assert.equal(first.failures[0].reason, '客户无效');
  const second = getImportOutcome(first.failures.map(f => f.order), {
    success:true, savedCount:1, failedCount:1, errors:[{index:1,error:'明细缺失'}],
  });
  assert.equal(second.failures[0].order, orders[2]);
  assert.equal(getImportOutcome([orders[2]], {success:true,savedCount:1,failedCount:0}).status, 'complete');
});

test('重复、越界、遗漏、保存后附加错误或超时均不能作为安全重试依据', () => {
  for (const indices of [[1,1],[0,3],[0],[-1,1],[0,1,2]]) {
    assert.equal(getImportOutcome(orders, { success:true, savedCount:1, failedCount:2,
      errors:indices.map(index=>({index,error:'错误'})) }).status, 'unconfirmed');
  }
  assert.equal(getImportOutcome(orders,{success:false,errMsg:'超时'}).status, 'unconfirmed');
  assert.equal(getImportOutcome(orders,{success:true}).status, 'unconfirmed');
  assert.equal(getImportOutcome(orders,{success:false,savedCount:0,failedCount:3,
    errors:orders.map((_,index)=>({index,error:'无效'}))}).failures.length,3);
});

function roleApi(actions, anonymous = false) {
  const app = fixture(actions);
  app.tables.system_config = { permission_system: { _id:'permission_system', initialized:true } };
  app.tables.roles.role.name = '操作员';
  app.tables.roles.admin = { _id:'admin', name:'管理员', actionPermissions:['*'], pagePermissions:['/'] };
  return endpoint('manageUserRoles',app,{anonymous});
}

test('角色分配权限仅返回角色 ID 和名称', async () => {
  const result = await roleApi(['settings:user_role_manage'])({data:{action:'roleOptions'}});
  assert.equal(result.success,true);
  assert.equal(result.data.length,2);
  for (const row of result.data) assert.deepEqual(Object.keys(row).sort(),['_id','name']);
});

test('未授权、仅有角色编辑权限或未登录均不能使用分配选项接口', async () => {
  for (const api of [roleApi([]),roleApi(['settings:role_manage']),roleApi(['*'],true)]) {
    const result = await api({data:{action:'roleOptions'}});
    assert.equal(result.success,false);
    assert.equal(result.data,undefined);
  }
});
