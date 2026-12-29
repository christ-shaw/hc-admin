const { test } = require('node:test');
const assert = require('node:assert/strict');
const { manageDirectory } = require('./directory');
const actor = { id: 'admin' };
const account = (Uid, Name = Uid) => ({ Uid, Name, NickName: '昵称', UserStatus: 'ACTIVE', Phone: 'private' });
function fixture() {
  const f = {
    users: [{ _id: 'old', userId: '1', username: 'before', nickName: '原名', phone: 'local', email: 'saved' },
      { _id: 'wx', userId: 'wx', openid: 'wx', username: '小程序' }],
    roles: [{ userId: '1', roleId: 'admin' }, { userId: 'orphan', roleId: 'admin' }],
    remote: [account('1', 'after'), account('2', 'before'), account('wx'), account('orphan'),
      { ...account('4'), UserStatus: 'DISABLED' }, account('5', '')],
    requests: [], commits: 0, rollbacks: 0,
  };
  const deps = {
    read: async args => {
      f.requests.push(args);
      const rows = f.remote.filter(u => !args.UidList || args.UidList.includes(u.Uid));
      return { UserList: rows.slice((args.PageNo - 1) * 100, args.PageNo * 100), Total: rows.length };
    },
    fetchAll: async name => structuredClone(name === 'permission_users' ? f.users : f.roles),
    db: { startTransaction: async () => {
      const pending = structuredClone(f.users);
      return {
        collection(name) {
          assert.equal(name, 'permission_users');
          return {
            doc(id) {
              const row = pending.find(x => x._id === id);
              return { get: async () => ({ data: f.race ? { ...row, username: 'changed' } : row }),
                update: async ({ data }) => Object.assign(row, data) };
            },
            add: async ({ data }) => {
              if (f.fail || pending.some(u => u._id === data._id)) throw Error('write failed');
              pending.push(data);
            },
          };
        },
        rollback: async () => { f.rollbacks++; },
        commit: async () => { f.users = pending; f.commits++; },
      };
    } },
  };
  f.preview = () => manageDirectory({ action: 'directory' }, actor, deps);
  f.sync = (selected, confirmed = true) => manageDirectory({ action: 'syncUsers', selected, confirmed }, actor, deps);
  return f;
}

test('directory excludes inactive, unnamed, WeChat and orphan assignments, reads all pages and hides contacts', async () => {
  const f = fixture();
  for (let i = 6; i <= 100; i++) f.remote.push(account(String(i)));
  const { data, conflicts } = await f.preview();
  assert.equal(conflicts, 2);
  assert.equal(data.length, 97);
  assert.equal(data.at(-1).userId, '100');
  assert.deepEqual(f.requests.map(r => r.PageNo), [1, 2]);
  assert.doesNotMatch(JSON.stringify(data), /private|local|saved/);
  assert.equal(f.commits, 0);
});

test('changes only selected UID and never uses names as identity or writes roles/contacts/WeChat', async () => {
  const f = fixture();
  const roles = structuredClone(f.roles), wx = structuredClone(f.users[1]);
  const { data } = await f.preview();
  assert.deepEqual(data.map(u => u.change), ['update', 'create']);
  const result = await f.sync(data.map(u => ({ ...u, username: 'spoof', roleId: 'admin' })));
  assert.deepEqual(result, { success: true, created: 1, updated: 1 });
  assert.deepEqual(f.requests.at(-1).UidList, ['1', '2']);
  assert.deepEqual(f.roles, roles);
  assert.deepEqual(f.users[1], wx);
  assert.equal(f.users[0].username, 'after');
  assert.equal(f.users[0]._id, 'old');
  assert.equal(f.users[0].phone, 'local');
  assert.equal(f.users[0].email, 'saved');
  assert.equal(f.users[2].username, 'before');
  assert.equal(f.users[2].identityType, 'cloudbase_uid');
  assert.equal(f.users[2].roleId, undefined);
  assert.equal((await f.sync(data)).success, false);
  assert.equal(f.commits, 1);
  assert.deepEqual((await f.preview()).data.map(r => r.change), ['same', 'same']);
});

test('no implicit import or assignment when selecting only changed users', async () => {
  const f = fixture();
  const [row] = (await f.preview()).data;
  assert.deepEqual(await f.sync([row]), { success: true, created: 0, updated: 1 });
  assert.equal(f.users.length, 2);
  assert.equal(f.roles.length, 2);
});

test('reject stale name, deactivated account, duplicate UID, forged identity, or missing confirmation', async () => {
  const f = fixture();
  const { data } = await f.preview();
  assert.equal((await f.sync(data, false)).code, 'SELECTION');
  assert.equal((await f.sync([data[0], data[0]])).code, 'SELECTION');
  assert.equal((await f.sync([{ ...data[0], userId: 'wx' }])).code, 'DIRECTORY_CHANGED');
  f.remote[0].Name = 'mismatch';
  assert.equal((await f.sync(data)).code, 'DIRECTORY_CHANGED');
  f.remote[0].Name = 'after';
  f.remote[1].UserStatus = 'DISABLED';
  assert.equal((await f.sync(data)).code, 'DIRECTORY_CHANGED');
  f.users.push({ ...f.users[0], _id: 'duplicate' });
  assert.equal((await f.preview()).data.length, 0);
  assert.equal(f.commits, 0);
});

test('transaction rolls back on concurrent change or partial failure', async () => {
  const f = fixture();
  const { data } = await f.preview();
  f.race = true;
  assert.equal((await f.sync(data)).code, 'DIRECTORY_CHANGED');
  f.race = false;
  f.fail = true;
  assert.equal((await f.sync(data)).success, false);
  assert.equal(f.users[0].username, 'before');
  assert.equal(f.rollbacks, 2);
  assert.equal(f.commits, 0);
});

test('function enforces HC role permission, mini CRUD isolation and last administrator protection', async () => {
  const records = {
    system_config: [{ _id: 'permission_system', initialized: true }],
    roles: [{ _id: 'r', name: '管理员', actionPermissions: ['*'] }, { _id: 'guest', actionPermissions: [] }],
    user_roles: [{ _id: 'a', userId: 'admin', username: 'old', roleId: 'r' }, { userId: 'guest', roleId: 'guest' }],
    permission_users: [{ _id: 'p', userId: 'admin', username: 'fresh' }],
  };
  const db = { collection(name) {
    let rows = records[name];
    return {
      where(query) { rows = rows.filter(r => Object.keys(query).every(k => r[k] === query[k])); return this; },
      limit() { return this; }, skip() { return this; }, async get() { return { data: rows }; },
      async add({ data }) { rows.push({ ...data, _id: 'mini' }); return { _id: 'mini' }; },
      doc(id) { return {
        update: async ({ data }) => Object.assign(rows.find(u => u._id === id), data),
        remove: async () => { records[name] = rows.filter(u => u._id !== id); },
      }; },
    };
  } };
  let current = null;
  const Module = require('node:module'), load = Module._load;
  Module._load = function (id, ...args) {
    if (id === 'wx-server-sdk') return { init() {}, database: () => db };
    if (id === './permissionAuth') return { getCurrentUser: async () => current };
    return load.call(this, id, ...args);
  };
  let main;
  try { main = require('./index').main; } finally { Module._load = load; }
  for (const action of ['directory', 'syncUsers']) {
    current = null;
    assert.equal((await main({ data: { action, userId: 'admin' } })).code, 'LOGIN_REQUIRED');
    current = { id: 'guest' };
    assert.equal((await main({ action, userId: 'admin' })).code, 'ACCESS_DENIED');
  }
  current = actor;
  assert.equal((await main({ action: 'list' })).data[0].username, 'fresh');
  for (const action of ['remove', 'deleteUser', 'updateUser']) {
    assert.equal((await main({ action, userId: 'admin', username: 'x' })).success, false);
  }
  assert.equal((await main({ action: 'createUser', userId: '123', username: 'fake', identityType: 'cloudbase_uid' })).success, false);
  const userId = 'o' + 'z'.repeat(27);
  assert.ok((await main({ action: 'createUser', userId, username: 'wx', identityType: 'wechat_openid' })).success);
  assert.ok((await main({ action: 'updateUser', userId, username: 'wx2' })).success);
  assert.equal(records.permission_users[1].username, 'wx2');
  assert.equal(records.permission_users[1].openid, userId);
  assert.ok((await main({ action: 'deleteUser', userId })).success);
  assert.equal(records.permission_users.length, 1);
  assert.equal(records.user_roles.length, 2);
});
