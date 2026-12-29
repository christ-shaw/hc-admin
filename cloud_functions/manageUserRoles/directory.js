'use strict';

const { createHash } = require('node:crypto');
const { CommonClient } = require('tencentcloud-sdk-nodejs-common');
const USERS = 'permission_users';
const PAGE = 100;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = (code, errMsg) => ({ success: false, code, errMsg });
const stale = () => invalid('DIRECTORY_CHANGED', '用户资料已变化，请重新打开目录并核对。');
const isMini = user => user.identityType === 'wechat_openid' || !!user.openid ||
  user.platforms?.includes('miniapp') || user.source === 'legacy_whitelist';
const isWeb = user => !isMini(user) && (!user.identityType || user.identityType === 'cloudbase_uid') &&
  (!user.platforms?.length || user.platforms.includes('admin'));
const clean = text => typeof text === 'string' ? text.trim().replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '') : '';

async function lookup(params) {
  const { SCF_NAMESPACE, TCB_ENV, TENCENTCLOUD_SECRETID: secretId,
    TENCENTCLOUD_SECRETKEY: secretKey, TENCENTCLOUD_SESSIONTOKEN: token } = process.env;
  const EnvId = SCF_NAMESPACE || TCB_ENV;
  if (!EnvId || !secretId || !secretKey || !token) throw Error('DIRECTORY_CONFIG');
  const client = new CommonClient('tcb.tencentcloudapi.com', '2018-06-08', {
    credential: { secretId, secretKey, token }, region: 'ap-shanghai',
    profile: { httpProfile: { reqTimeout: 5 } },
  });
  const { Data } = await client.request('DescribeUserList', { ...params, EnvId });
  return Data;
}

async function accounts(read, ids) {
  const users = new Map();
  for (let page = 1; ; page++) {
    const data = await read({ PageNo: page, PageSize: PAGE, ...(ids ? { UidList: ids } : {}) });
    if (!Array.isArray(data?.UserList) || !Number.isSafeInteger(data.Total) || data.Total < 0) throw Error('DIRECTORY');
    for (const item of data.UserList) {
      const userId = item.Uid;
      if (item.UserStatus !== 'ACTIVE' || !clean(item.Name) || typeof userId !== 'string' ||
          !/^[\w:@.-]{1,128}$/.test(userId) || (ids && !ids.includes(userId))) continue;
      if (users.has(userId)) throw Error('DUPLICATE_UID');
      users.set(userId, { userId, username: clean(item.Name), nickName: clean(item.NickName) });
    }
    if (ids || page * PAGE >= data.Total) return users;
    if (!data.UserList.length) throw Error('DIRECTORY');
  }
}

// An untyped historical record is a web profile only when its exact UID occurs in the directory.
function preview(remote, local, assigned) {
  const matches = local.filter(u => u.userId === remote.userId);
  const old = matches[0];
  if (matches.length > 1 || (old && !isWeb(old)) || (!old && assigned.has(remote.userId))) return null;
  const before = old && { username: old.username || '', nickName: old.nickName || '' };
  const change = !old ? 'create' :
    before.username !== remote.username || before.nickName !== remote.nickName ? 'update' : 'same';
  return { ...remote, before, change, version: hash([remote, old?._id, before, change]) };
}

async function manageDirectory(payload, actor, { db, fetchAll, read = lookup }) {
  const sync = payload.action === 'syncUsers';
  const selected = payload.selected;
  if (sync && (payload.confirmed !== true || !Array.isArray(selected) || !selected.length ||
      selected.length > 50 || selected.some(x => typeof x?.userId !== 'string' ||
      !/^[\w:@.-]{1,128}$/.test(x.userId) || typeof x.version !== 'string') ||
      new Set(selected.map(x => x.userId)).size !== selected.length)) {
    return invalid('SELECTION', '请选择并确认 1 至 50 个后台账号。');
  }
  let tx;
  try {
    const [users, local, bindings] = await Promise.all([
      accounts(read, sync ? selected.map(x => x.userId) : null),
      fetchAll(USERS), fetchAll('user_roles'),
    ]);
    const assigned = new Set(bindings.map(x => x.userId));
    const rows = [...users.values()].map(user => preview(user, local, assigned)).filter(Boolean);
    if (!sync) return { success: true, data: rows, conflicts: users.size - rows.length };
    const changes = selected.map(item => rows.find(r => r.userId === item.userId && r.version === item.version));
    if (changes.some(x => !x || x.change === 'same')) return stale();
    const now = new Date().toISOString();
    tx = await db.startTransaction();
    const collection = tx.collection(USERS);
    const pending = [];
    for (const row of changes) {
      const { userId, username, nickName } = row;
      const fields = { username, nickName, lastSyncedAt: now, updatedAt: now, updatedBy: actor.id };
      if (row.change === 'create') {
        // Deterministic ID prevents concurrent imports from creating two profiles for one UID.
        pending.push(() => collection.add({ data: { _id: 'cb_' + hash(userId).slice(0, 28),
          userId, identityType: 'cloudbase_uid', platforms: ['admin'], source: 'cloudbase',
          createdAt: now, createdBy: actor.id, ...fields } }));
      } else {
        const doc = collection.doc(local.find(u => u.userId === userId)._id);
        const { data } = await doc.get();
        if (!data || data.userId !== userId || !isWeb(data) ||
            (data.username || '') !== row.before.username || (data.nickName || '') !== row.before.nickName) {
          await tx.rollback();
          return stale();
        }
        pending.push(() => doc.update({ data: fields }));
      }
    }
    for (const write of pending) await write();
    await tx.commit();
    const created = changes.filter(r => r.change === 'create').length;
    return { success: true, created, updated: changes.length - created };
  } catch (error) {
    if (tx) await tx.rollback().catch(() => {});
    console.warn('HC user directory', /^[A-Za-z.]{1,64}$/.test(error?.code) ? error.code : 'UNAVAILABLE');
    return invalid('DIRECTORY', sync ? '同步未确认，请刷新用户列表后再试。' : '暂时无法读取 CloudBase 用户目录，请稍后重试。');
  }
}
module.exports = { manageDirectory, isMini };
