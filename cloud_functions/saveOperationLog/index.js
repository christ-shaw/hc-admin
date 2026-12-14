const cloud = require('wx-server-sdk');
const { getCurrentUser } = require('./permissionAuth');
const { requireMiniappPermission, deniedResult, hasPermission } = require('./miniappAuth');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

async function authorizeWeb(logType, operationType) {
  const user = await getCurrentUser();
  const ids = new Set([user?.id, user?.uid, user?.customUserId, user?.openId]
    .map(value => String(value || '').trim()).filter(id => id && id !== 'anon'));
  if (!ids.size) return { allowed: false, code: 'LOGIN_REQUIRED', errMsg: '请先登录' };

  let assignment;
  for (const userId of ids) {
    const result = await db.collection('user_roles').where({ userId }).limit(1).get();
    assignment = result.data[0];
    if (assignment) break;
  }
  if (!assignment?.roleId) return { allowed: false, code: 'ROLE_UNASSIGNED', errMsg: '当前用户未分配角色' };

  const { data: role } = await db.collection('roles').doc(assignment.roleId).get();
  // 与 updateRecord 和出入库删除函数的页面权限回退一致。
  const pageAllowed = operationType !== 'create' && hasPermission(role?.pagePermissions, '/' + logType);
  if (!pageAllowed && !hasPermission(role?.actionPermissions, logType + ':' + operationType)) {
    return { allowed: false, code: 'PERMISSION_DENIED', errMsg: '无权记录该出入库操作' };
  }
  return {
    allowed: true,
    operator: assignment.nickName || assignment.username || assignment.userId,
    operatorId: assignment.userId,
  };
}

exports.main = async (event = {}) => {
  try {
    const { operationType, logType, logId, operationContent } = event;
    if (!['create', 'update', 'delete'].includes(operationType)) {
      return { success: false, errMsg: '操作类型无效' };
    }
    if (!['inbound', 'outbound'].includes(logType)) {
      return { success: false, errMsg: '日志类型无效' };
    }

    const isMiniapp = Boolean(cloud.getWXContext()?.OPENID);
    const auth = isMiniapp
      ? await requireMiniappPermission(cloud, db)
      : await authorizeWeb(logType, operationType);
    if (!auth.allowed) return deniedResult(auth);

    const operator = isMiniapp ? event.operator : auth.operator;
    if (!logId || !operationContent || !operator) return { success: false, errMsg: '缺少必要参数' };
    if (!isMiniapp && (typeof logId !== 'string' || typeof operationContent !== 'string')) {
      return { success: false, errMsg: '操作记录参数无效' };
    }
    const now = new Date().toISOString();
    const result = await db.collection('operation_logs').add({
      data: {
        operationType, logType, logId, operationContent, operator,
        ...(isMiniapp ? { operatorOpenid: event.operatorOpenid || auth.openid } : { operatorId: auth.operatorId }),
        operationTime: isMiniapp && event.operationTime || now,
        createTime: db.serverDate(),
      },
    });
    return { success: true, _id: result._id, errMsg: '保存操作记录成功' };
  } catch (error) {
    console.error('保存操作记录失败:', error);
    return { success: false, errMsg: error.message || '保存操作记录失败' };
  }
};
