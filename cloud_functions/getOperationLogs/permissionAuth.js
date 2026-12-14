const tcbSdk = require('@cloudbase/node-sdk');

const tcb = tcbSdk.default || tcbSdk;
const ENV_ID = process.env.TCB_ENV
  || process.env.SCF_NAMESPACE
  || process.env.CLOUDBASE_ENV_ID
  || 'cloud1-8gvbotkt966e5e19';

const app = tcb.init({ env: ENV_ID });
const auth = app.auth();

function firstNonEmpty(values) {
  return values.find(value => value !== undefined && value !== null && String(value).trim() !== '') || '';
}

async function getCurrentUser() {
  let identity = {};
  try {
    identity = auth.getUserInfo() || {};
  } catch (error) {
    console.warn('读取 CloudBase 当前调用用户失败:', error.message || error);
  }

  const canonicalId = firstNonEmpty([
    identity.uid,
    identity.customUserId,
    identity.openId,
  ]);
  if (!canonicalId) return null;

  return {
    id: String(canonicalId),
    uid: identity.uid || '',
    customUserId: identity.customUserId || '',
    openId: identity.openId || '',
  };
}

const { hasPermission, requireMiniappPermission } = require('./miniappAuth');

async function authorizeRead(cloud, db, scopes, miniappPermissions = []) {
  if (cloud.getWXContext()?.OPENID) {
    return requireMiniappPermission(cloud, db, miniappPermissions);
  }

  const user = await getCurrentUser();
  const ids = new Set([user?.id, user?.uid, user?.customUserId, user?.openId]
    .map(value => String(value || '').trim()).filter(id => id && id !== 'anon'));
  if (!ids.size) return { allowed: false, code: 'LOGIN_REQUIRED', errMsg: '请先登录' };

  for (const userId of ids) {
    const assignment = await db.collection('user_roles').where({ userId }).limit(1).get();
    const roleId = assignment.data[0]?.roleId;
    if (!roleId) continue;
    const { data: role } = await db.collection('roles').doc(roleId).get();
    const readable = scopes.filter(scope =>
      hasPermission(role?.actionPermissions, scope + ':read') || hasPermission(role?.pagePermissions, '/' + scope)
    );
    if (!readable.length) return { allowed: false, code: 'PERMISSION_DENIED', errMsg: '当前角色无权查看该数据' };
    return { allowed: true, readable };
  }
  return { allowed: false, code: 'ROLE_UNASSIGNED', errMsg: '当前用户未分配角色' };
}

module.exports = { authorizeRead };
