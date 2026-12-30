/**
 * manageUserRoles - 用户角色分配
 *
 * CloudBase profiles and WeChat identities share role assignments by stable user ID.
 */

const cloud = require('wx-server-sdk');
const { manageDirectory, isMini } = require('./directory');
const { getCurrentUser } = require('./permissionAuth');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();

const CONFIG_COLLECTION = 'system_config';
const CONFIG_ID = 'permission_system';
const ROLE_COLLECTION = 'roles';
const USER_COLLECTION = 'permission_users';
const USER_ROLE_COLLECTION = 'user_roles';
const USER_ROLE_MANAGE_PERMISSION = 'settings:user_role_manage';
const ROLE_MANAGE_PERMISSION = 'settings:role_manage';
const LEGACY_WHITELIST_COLLECTION = 'user_whitelist';
const MINIAPP_OPERATOR_ROLE_ID = 'role_miniapp_operator';
const MINIAPP_OPERATOR_ROLE_CODE = 'miniapp_operator';
const MINIAPP_OPERATOR_PERMISSIONS = [
  'miniapp:access',
  'inbound:create',
  'outbound:create',
  'inbound:read',
  'outbound:read',
  'inbound:update',
  'inbound:delete',
  'outbound:update',
  'outbound:delete',
  'stats:read',
  'models:read',
  'logs:read',
];

function notFound(err) {
  const message = String(err && err.message || '');
  return err && (err.errCode === -1 || err.errCode === -502005 || message.includes('not exist') || message.includes('does not exist'));
}

function now() {
  return new Date().toISOString();
}

function getPayload(event) {
  return event && event.data || event || {};
}

function unique(values) {
  return Array.from(new Set((values || []).filter(Boolean).map(String)));
}

function hasPermission(actions, permission) {
  const list = actions || [];
  return list.includes('*') || list.includes(permission);
}

function isAdminRole(role) {
  const actions = role && role.actionPermissions || [];
  return actions.includes('*')
    || (actions.includes(ROLE_MANAGE_PERMISSION) && actions.includes(USER_ROLE_MANAGE_PERMISSION));
}

async function getDoc(collectionName, id) {
  try {
    const result = await db.collection(collectionName)
      .where({ _id: id })
      .limit(1)
      .get();
    return (result.data && result.data[0]) || null;
  } catch (err) {
    if (notFound(err)) return null;
    throw err;
  }
}

async function findRoleByCode(code) {
  const result = await db.collection(ROLE_COLLECTION)
    .where({ code })
    .limit(1)
    .get();
  return result.data && result.data[0] || null;
}

async function fetchAll(collectionName, where = {}) {
  const collection = Object.keys(where).length > 0
    ? db.collection(collectionName).where(where)
    : db.collection(collectionName);
  const result = [];
  const pageSize = 100;
  let skip = 0;

  while (true) {
    const page = await collection.skip(skip).limit(pageSize).get();
    const data = page.data || [];
    result.push(...data);
    if (data.length < pageSize) break;
    skip += pageSize;
  }

  return result;
}

async function loadCurrentPermission(currentUser) {
  const config = await getDoc(CONFIG_COLLECTION, CONFIG_ID);
  if (!config || !config.initialized) {
    return {
      allowed: false,
      code: 'PERMISSION_UNINITIALIZED',
      errMsg: '权限系统未初始化',
    };
  }

  const userRoles = await fetchAll(USER_ROLE_COLLECTION, { userId: currentUser.id });
  const userRole = userRoles[0];
  if (!userRole) {
    return {
      allowed: false,
      code: 'ROLE_UNASSIGNED',
      errMsg: '当前用户未分配角色',
    };
  }

  const role = await getDoc(ROLE_COLLECTION, userRole.roleId);
  if (!role) {
    return {
      allowed: false,
      code: 'ROLE_NOT_FOUND',
      errMsg: '用户关联的角色不存在',
    };
  }

  if (!hasPermission(role.actionPermissions, USER_ROLE_MANAGE_PERMISSION)) {
    return {
      allowed: false,
      code: 'ACCESS_DENIED',
      errMsg: '无权分配用户角色',
    };
  }

  return { allowed: true, role, userRole };
}

async function requireUserRoleManage(event, context) {
  const currentUser = await getCurrentUser();
  if (!currentUser) {
    return {
      allowed: false,
      code: 'LOGIN_REQUIRED',
      errMsg: '请先登录',
    };
  }

  const permission = await loadCurrentPermission(currentUser);
  return { currentUser, ...permission };
}

async function getRoleMap() {
  const roles = await fetchAll(ROLE_COLLECTION);
  return new Map(roles.map(role => [role._id, role]));
}

async function findLocalUser(userId) {
  const result = await db.collection(USER_COLLECTION)
    .where({ userId })
    .limit(1)
    .get();
  return result.data && result.data[0] || null;
}

async function findUserRole(userId) {
  const result = await db.collection(USER_ROLE_COLLECTION)
    .where({ userId })
    .limit(1)
    .get();
  return result.data && result.data[0] || null;
}

async function countAdminUsersAfterChange(targetUserId, replacementRoleId) {
  const [roleMap, userRoles] = await Promise.all([
    getRoleMap(),
    fetchAll(USER_ROLE_COLLECTION),
  ]);
  const seenTarget = userRoles.some(userRole => userRole.userId === targetUserId);
  let count = 0;

  userRoles.forEach(userRole => {
    const roleId = userRole.userId === targetUserId ? replacementRoleId : userRole.roleId;
    if (!roleId) return;
    if (isAdminRole(roleMap.get(roleId))) count += 1;
  });

  if (!seenTarget && replacementRoleId && isAdminRole(roleMap.get(replacementRoleId))) {
    count += 1;
  }

  return count;
}

async function listUserRoles() {
  const [roleMap, localUsers, userRoles] = await Promise.all([
    getRoleMap(),
    fetchAll(USER_COLLECTION),
    fetchAll(USER_ROLE_COLLECTION),
  ]);
  const userRoleMap = new Map(userRoles.map(record => [record.userId, record]));

  return localUsers
    .map(user => {
      const record = userRoleMap.get(user.userId);
      if (!record) {
        return {
          userId: user.userId,
          openid: user.openid || '',
          identityType: isMini(user) ? 'wechat_openid' : user.identityType || 'cloudbase_uid',
          platforms: user.platforms || [],
          username: user.username,
          nickName: user.nickName,
          email: user.email,
          phone: user.phone,
          roleId: '',
          roleName: '',
          roleCode: '',
          assigned: false,
        };
      }
      const role = roleMap.get(record.roleId);
      return {
        ...record,
        openid: user.openid || '',
        identityType: isMini(user) ? 'wechat_openid' : user.identityType || 'cloudbase_uid',
        platforms: user.platforms || [],
        username: user.username ?? record.username,
        nickName: user.nickName ?? record.nickName,
        email: user.email,
        phone: user.phone,
        roleName: role && role.name || '',
        roleCode: role && role.code || '',
        assigned: true,
      };
    })
    .sort((a, b) => String(a.username || a.nickName || a.userId).localeCompare(String(b.username || b.nickName || b.userId), 'zh-Hans-CN'));
}

async function assignUserRole(payload, currentUser) {
  const userId = String(payload.userId || '').trim();
  const roleId = String(payload.roleId || '').trim();
  if (!userId) return { success: false, errMsg: '缺少用户ID' };
  if (!roleId) return { success: false, errMsg: '缺少角色ID' };

  const role = await getDoc(ROLE_COLLECTION, roleId);
  if (!role) return { success: false, errMsg: '目标角色不存在' };

  const localUser = await findLocalUser(userId);
  if (!localUser) {
    return {
      success: false,
      code: 'LOCAL_USER_NOT_FOUND',
      errMsg: '目标用户不在本地用户列表中，请先从 CloudBase 同步用户',
    };
  }

  const adminCountAfterChange = await countAdminUsersAfterChange(userId, roleId);
  if (adminCountAfterChange < 1) {
    return { success: false, errMsg: '不能让系统失去最后一个管理员' };
  }

  const existing = await findUserRole(userId);
  const record = {
    userId,
    username: String(localUser.username || '').trim(),
    nickName: String(localUser.nickName || '').trim(),
    roleId,
    assignedBy: currentUser.id,
    updatedAt: now(),
  };

  if (existing) {
    await db.collection(USER_ROLE_COLLECTION).doc(existing._id).update({ data: record });
    return { success: true, data: { _id: existing._id, ...record } };
  }

  const result = await db.collection(USER_ROLE_COLLECTION).add({
    data: {
      ...record,
      createdAt: now(),
    },
  });
  return { success: true, data: { _id: result._id, ...record } };
}

async function removeUserRole(payload) {
  const userId = String(payload.userId || '').trim();
  if (!userId) return { success: false, errMsg: '缺少用户ID' };

  const localUser = await findLocalUser(userId);
  if (!localUser) {
    return {
      success: false,
      code: 'LOCAL_USER_NOT_FOUND',
      errMsg: '目标用户不在本地用户列表中，请先从 CloudBase 同步用户',
    };
  }

  const existing = await findUserRole(userId);
  if (!existing) return { success: true, removed: 0 };

  const adminCountAfterChange = await countAdminUsersAfterChange(userId, null);
  if (adminCountAfterChange < 1) {
    return { success: false, errMsg: '不能移除最后一个管理员的角色' };
  }

  const result = await db.collection(USER_ROLE_COLLECTION).doc(existing._id).remove();
  return { success: true, removed: result.stats && result.stats.removed || 0 };
}

async function createUserRecord(payload, currentUser) {
  const userId = String(payload.userId || '').trim();
  const username = String(payload.username || '').trim();
  if (!userId) return { success: false, errMsg: '请填写用户唯一 ID' };
  if (!username) return { success: false, errMsg: '请填写用户名' };

  const existing = await findLocalUser(userId);
  if (existing) {
    return { success: false, errMsg: '该用户 ID 已存在，请直接编辑' };
  }

  if (payload.identityType !== 'wechat_openid' || !/^o[\w-]{27}$/.test(userId)) {
    return { success: false, errMsg: '仅支持手工添加微信小程序 openid。后台账号请从 CloudBase 目录选择。' };
  }
  const identityType = 'wechat_openid';
  const openid = userId;
  const platforms = ['miniapp'];

  const data = {
    userId,
    openid,
    identityType,
    platforms,
    username,
    nickName: String(payload.nickName || '').trim(),
    email: String(payload.email || '').trim(),
    phone: String(payload.phone || '').trim(),
    source: 'manual',
    lastSyncedAt: now(),
    createdAt: now(),
    createdBy: currentUser.id,
    updatedAt: now(),
    updatedBy: currentUser.id,
  };

  const result = await db.collection(USER_COLLECTION).add({ data });
  return { success: true, data: { _id: result._id, ...data } };
}

async function updateUserRecord(payload, currentUser) {
  const userId = String(payload.userId || '').trim();
  if (!userId) return { success: false, errMsg: '缺少用户 ID' };

  const existing = await findLocalUser(userId);
  if (!existing) {
    return { success: false, code: 'LOCAL_USER_NOT_FOUND', errMsg: '用户不存在' };
  }

  if (!isMini(existing) || (payload.identityType && payload.identityType !== 'wechat_openid')) {
    return { success: false, errMsg: '后台账号资料请从 CloudBase 同步。' };
  }
  const data = {
    updatedAt: now(),
    updatedBy: currentUser.id,
  };
  if (payload.username !== undefined) data.username = String(payload.username || '').trim();
  if (payload.nickName !== undefined) data.nickName = String(payload.nickName || '').trim();
  if (payload.email !== undefined) data.email = String(payload.email || '').trim();
  if (payload.phone !== undefined) data.phone = String(payload.phone || '').trim();
  await db.collection(USER_COLLECTION).doc(existing._id).update({ data });
  return { success: true };
}

async function deleteUserRecord(payload) {
  const userId = String(payload.userId || '').trim();
  if (!userId) return { success: false, errMsg: '缺少用户 ID' };

  const existing = await findLocalUser(userId);
  if (!existing) return { success: true, removed: 0 };

  if (!isMini(existing)) return { success: false, errMsg: '后台账号请使用移除角色，保留账号资料。' };
  // 同时移除该用户的角色映射
  const userRole = await findUserRole(userId);
  if (userRole) {
    const adminCountAfterChange = await countAdminUsersAfterChange(userId, null);
    if (adminCountAfterChange < 1) {
      return { success: false, errMsg: '不能移除最后一个管理员' };
    }
    await db.collection(USER_ROLE_COLLECTION).doc(userRole._id).remove();
  }

  await db.collection(USER_COLLECTION).doc(existing._id).remove();
  return { success: true };
}

async function ensureMiniappOperatorRole() {
  const existingById = await getDoc(ROLE_COLLECTION, MINIAPP_OPERATOR_ROLE_ID);
  if (existingById) {
    const mergedPermissions = unique([...(existingById.actionPermissions || []), ...MINIAPP_OPERATOR_PERMISSIONS]);
    if (mergedPermissions.length !== (existingById.actionPermissions || []).length) {
      await db.collection(ROLE_COLLECTION).doc(existingById._id).update({
        data: {
          actionPermissions: mergedPermissions,
          updatedAt: now(),
        },
      });
      return { ...existingById, actionPermissions: mergedPermissions };
    }
    return existingById;
  }

  const existingByCode = await findRoleByCode(MINIAPP_OPERATOR_ROLE_CODE);
  if (existingByCode) {
    const mergedPermissions = unique([...(existingByCode.actionPermissions || []), ...MINIAPP_OPERATOR_PERMISSIONS]);
    if (mergedPermissions.length !== (existingByCode.actionPermissions || []).length) {
      await db.collection(ROLE_COLLECTION).doc(existingByCode._id).update({
        data: {
          actionPermissions: mergedPermissions,
          updatedAt: now(),
        },
      });
      return { ...existingByCode, actionPermissions: mergedPermissions };
    }
    return existingByCode;
  }

  const role = {
    name: '小程序操作员',
    code: MINIAPP_OPERATOR_ROLE_CODE,
    description: '由旧小程序白名单迁移创建，可登录小程序并执行常用出入库操作',
    pagePermissions: [],
    actionPermissions: MINIAPP_OPERATOR_PERMISSIONS,
    systemRole: false,
    createdAt: now(),
    updatedAt: now(),
  };

  await db.collection(ROLE_COLLECTION).doc(MINIAPP_OPERATOR_ROLE_ID).set({
    data: role,
  });

  return {
    _id: MINIAPP_OPERATOR_ROLE_ID,
    ...role,
  };
}

async function migrateLegacyWhitelist(currentUser) {
  let legacyUsers = [];
  try {
    legacyUsers = await fetchAll(LEGACY_WHITELIST_COLLECTION);
  } catch (error) {
    if (!notFound(error)) throw error;
  }

  const role = await ensureMiniappOperatorRole();
  let createdUsers = 0;
  let skippedUsers = 0;
  let assignedRoles = 0;
  let skippedRoles = 0;

  for (const legacyUser of legacyUsers) {
    const openid = String(legacyUser.openid || '').trim();
    if (!openid) continue;

    const existingUser = await findLocalUser(openid);
    if (existingUser && !isMini(existingUser)) {
      skippedUsers++;
      skippedRoles++;
      continue;
    }
    if (!existingUser) {
      await db.collection(USER_COLLECTION).add({
        data: {
          userId: openid,
          openid,
          identityType: 'wechat_openid',
          platforms: ['miniapp'],
          username: String(legacyUser.nickname || legacyUser.remark || openid).trim(),
          nickName: String(legacyUser.nickname || '').trim(),
          avatarUrl: String(legacyUser.avatarUrl || '').trim(),
          email: '',
          phone: '',
          source: 'legacy_whitelist',
          lastSyncedAt: now(),
          createdAt: now(),
          createdBy: currentUser.id,
          updatedAt: now(),
          updatedBy: currentUser.id,
        },
      });
      createdUsers += 1;
    } else {
      skippedUsers += 1;
    }

    const existingRole = await findUserRole(openid);
    if (!existingRole) {
      await db.collection(USER_ROLE_COLLECTION).add({
        data: {
          userId: openid,
          username: String(legacyUser.nickname || legacyUser.remark || openid).trim(),
          nickName: String(legacyUser.nickname || '').trim(),
          roleId: role._id,
          assignedBy: currentUser.id,
          createdAt: now(),
          updatedAt: now(),
        },
      });
      assignedRoles += 1;
    } else {
      skippedRoles += 1;
    }
  }

  return {
    success: true,
    total: legacyUsers.length,
    createdUsers,
    skippedUsers,
    assignedRoles,
    skippedRoles,
    roleId: role._id,
    errMsg: '旧白名单迁移完成',
  };
}

exports.main = async (event, context) => {
  const payload = getPayload(event);
  const action = payload.action || 'list';

  try {
    const auth = await requireUserRoleManage(event, context);
    if (!auth.allowed) {
      return {
        success: false,
        code: auth.code,
        errMsg: auth.errMsg,
      };
    }

    if (action === 'list') {
      return { success: true, data: await listUserRoles() };
    }

    // 角色分配只需要选项，不返回角色权限配置。
    if (action === 'roleOptions') {
      const roles = await fetchAll(ROLE_COLLECTION);
      const data = roles.map(({ _id, name }) => ({ _id, name }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'));
      return { success: true, data };
    }

    if (action === 'directory' || action === 'syncUsers') {
      return await manageDirectory(payload, auth.currentUser, { db, fetchAll });
    }
    if (action === 'createUser') return createUserRecord(payload, auth.currentUser);
    if (action === 'updateUser') return updateUserRecord(payload, auth.currentUser);
    if (action === 'deleteUser') return deleteUserRecord(payload);
    if (action === 'assign') return assignUserRole(payload, auth.currentUser);
    if (action === 'remove') return removeUserRole(payload);
    if (action === 'migrateLegacyWhitelist') return migrateLegacyWhitelist(auth.currentUser);

    return { success: false, errMsg: '不支持的操作类型' };
  } catch (error) {
    console.error('管理用户角色失败:', error);
    const message = String(error && error.message || '');
    if (message.includes('not exist') || message.includes('collection')) {
      return {
        success: false,
        code: 'COLLECTION_NOT_EXIST',
        errMsg: '数据库集合不存在，请先在 CloudBase 控制台创建 roles、user_roles、permission_users、system_config 集合',
      };
    }
    return {
      success: false,
      code: 'USER_ROLE_MANAGE_FAILED',
      errMsg: error.message || '管理用户角色失败',
    };
  }
};
