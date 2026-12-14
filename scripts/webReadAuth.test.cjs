const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function endpoint(name, { uid = 'user', pages = [], actions = [], openid = '' } = {}) {
  const base = path.resolve(__dirname, '../cloud_functions', name);
  const store = {
    user_roles: [{ userId: 'user', roleId: 'role' }, { userId: 'wx', roleId: 'role' }],
    roles: [{ _id: 'role', pagePermissions: pages, actionPermissions: actions }],
    permission_users: [{ userId: 'wx' }],
    operation_logs: [{ _id: 'log' }],
    shops: [{ name: 'A', type: 'retail' }],
    inbound_records: [{ packagePhotos: ['cloud://package'] }],
    outbound_records: [{ phonePhotos: ['cloud://phone'] }],
  };
  function query(rows) {
    return {
      where(filter) {
        return query(rows.filter(row => Object.entries(filter).every(([key,value]) =>
          Array.isArray(row[key]) ? row[key].includes(value) : row[key] === value)));
      },
      doc: id => ({ get: async () => ({ data: rows.find(row => row._id === id) }) }),
      limit: n => query(rows.slice(0, n)),
      skip: n => query(rows.slice(n)),
      orderBy() { return this; },
      field() { return this; },
      count: async () => ({ total: rows.length }),
      get: async () => ({ data: rows }),
    };
  }
  const cloud = {
    init() {},
    getWXContext: () => ({ OPENID: openid }),
    database: () => ({ collection: key => query(store[key]) }),
    getTempFileURL: async () => ({ fileList: [{tempFileURL:'signed'}] }),
  };
  function load(id) {
    if (id === 'wx-server-sdk') return cloud;
    if (id === '@cloudbase/node-sdk') return { init: () => ({ auth: () => ({ getUserInfo: () => ({ uid }) }) }) };
    const mod = {exports:{}};
    const source = fs.readFileSync(path.resolve(base, id + '.js'), 'utf8');
    Function('require', 'module', 'exports', source)(load, mod, mod.exports);
    return mod.exports;
  }
  return load('./index').main;
}

test('网页操作日志支持页面和操作授权，入库权限不能单独读取全部日志', async () => {
  for (const grants of [{pages:['/logs']},{actions:['logs:read']},{actions:['*']}]) {
    const result = await endpoint('getOperationLogs', grants)({});
    assert.equal(result.total, 1);
  }
  assert.equal((await endpoint('getOperationLogs', {pages:['/inbound']})({})).code, 'PERMISSION_DENIED');
});

test('店铺按类型读取，图片只签发有权查看的记录所引用的文件', async () => {
  const opts = {pages:['/inbound']};
  const shops = await endpoint('getShops',opts)({action:'getShopsByType', type:'retail'});
  assert.equal(shops.data[0].name,'A');
  const read = endpoint('getRealImageUrl',opts);
  assert.equal((await read({fileID:'cloud://package'})).realUrl,'signed');
  assert.equal((await read({fileID:'cloud://phone'})).code,'PERMISSION_DENIED');
  assert.equal((await read({fileID:'cloud://other'})).code,'PERMISSION_DENIED');
  assert.equal((await endpoint('getRealImageUrl',{actions:['outbound:read']})({fileID:'cloud://phone'})).realUrl,'signed');
});

test('三个接口拒绝伪造网页身份，小程序保留微信权限校验', async () => {
  for (const name of ['getOperationLogs','getRealImageUrl','getShops']) {
    const event = { currentUser:{uid:'user'}, action:'getAllShops', fileID:'cloud://mini' };
    const guest = endpoint(name, {uid:'anon', actions:['*']});
    assert.equal((await guest(event)).code, 'LOGIN_REQUIRED');
    const denied = endpoint(name, {openid:'wx', pages:['/logs','/inbound']});
    assert.equal((await denied(event)).code,'MINIAPP_ACCESS_DENIED');
    const mini = endpoint(name, {openid:'wx', uid:'', actions:['miniapp:access','logs:read']});
    assert.equal((await mini(event)).success,true);
  }
});
