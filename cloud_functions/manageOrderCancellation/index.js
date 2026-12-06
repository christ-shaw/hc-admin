const cloud = require('wx-server-sdk');
const { getCurrentUser } = require('./permissionAuth');
const { execute } = require('./cancellation');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
exports.main = async event => {
  try {
    return await execute(cloud.database(), event.data || {}, await getCurrentUser());
  } catch (error) {
    return { success: false, code: error.code || 'CANCELLATION_FAILED', errMsg: error.message || '撤销处理失败' };
  }
};
