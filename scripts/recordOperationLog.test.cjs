const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const entry = path.resolve(__dirname, '../cloud_functions/saveOperationLog/index.js');
const localRequire = createRequire(entry);
const source = fs.readFileSync(entry, 'utf8');

function harness({ user = { uid: 'web' }, pages = [], actions = [], openid = '' } = {}) {
  const logs = [];
  const store = {
    user_roles: [{ userId: 'web', roleId: 'role', nickName: '仓库操作员' }, { userId: 'wx', roleId: 'role' }],
    roles: [{ _id: 'role', pagePermissions: pages, actionPermissions: actions }],
    permission_users: [{ userId: 'wx' }],
  };
  const db = {
    serverDate: () => 'server time',
    collection(name) {
      return {
        where(filter) {
          const data = store[name].filter(row => Object.entries(filter).every(([key, value]) => row[key] === value));
          return { limit: n => ({ get: async () => ({ data: data.slice(0, n) }) }) };
        },
        doc: id => ({ get: async () => ({ data: store[name].find(row => row._id === id) }) }),
        async add({ data }) {
          assert.equal(name, 'operation_logs');
          logs.push(data);
          return { _id: 'log-id' };
        },
      };
    },
  };
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: openid }) };
  function dependency(id) {
    if (id === 'wx-server-sdk') return cloud;
    if (id === './permissionAuth') return { getCurrentUser: async () => user };
    return localRequire(id);
  }
  const api = {};
  Function('require', 'exports', source)(dependency, api);
  return { save: api.main, logs };
}

const input = {
  logType: 'inbound', operationType: 'update', logId: 'record-id', operationContent: '客户',
  operator: '客户端名称', operatorOpenid: 'spoofed', operationTime: '2000-01-01', currentUser: { uid: 'web' },
};

for (const logType of ['inbound', 'outbound']) {
  test(logType + ' 网页编辑和删除后可记录日志，角色与操作人由服务端确认', async () => {
    const { save, logs } = harness({ pages: ['/' + logType] });
    for (const operationType of ['update', 'delete']) {
      const result = await save({ ...input, logType, operationType });
      assert.equal(result._id, 'log-id');
      const row = logs.at(-1);
      assert.equal(row.operator, '仓库操作员');
      assert.equal(row.operatorId, 'web');
      assert.equal(row.operatorOpenid, undefined);
      assert.notEqual(row.operationTime, input.operationTime);
    }
    assert.equal(logs.length, 2);
  });
}

test('操作权限区分类型，拒绝伪造登录身份与跨页面写日志', async () => {
  const { save, logs } = harness({ actions: ['inbound:update'] });
  assert.equal((await save(input)).success, true);
  assert.equal((await save({ ...input, logType: 'outbound' })).code, 'PERMISSION_DENIED');
  assert.equal((await save({ ...input, operationType: 'delete' })).code, 'PERMISSION_DENIED');
  assert.equal(logs.length, 1);
  for (const user of [null, { uid: 'anon' }]) {
    const session = harness({ user, actions: ['*'] });
    assert.equal((await session.save(input)).code, 'LOGIN_REQUIRED');
    assert.equal(session.logs.length, 0);
  }
});

test('小程序仍按微信身份和 miniapp:access 鉴权', async () => {
  const denied = harness({ openid: 'wx', pages: ['/inbound'] });
  assert.equal((await denied.save(input)).code, 'MINIAPP_ACCESS_DENIED');
  const { save, logs } = harness({ openid: 'wx', actions: ['miniapp:access'], user: null });
  assert.equal((await save({ ...input, operatorOpenid: undefined })).success, true);
  assert.equal(logs[0].operatorOpenid, 'wx');
  assert.equal(logs[0].operator, input.operator);
});
