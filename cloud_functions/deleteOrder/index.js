/**
 * deleteOrder - 删除订单记录
 * 
 * 根据 _id 删除 orders 集合中的订单记录
 */

const cloud = require('wx-server-sdk');

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV
});

const db = cloud.database();

exports.main = async (event, context) => {
  const { _id } = event.data || {};

  if (!_id) {
    return {
      success: false,
      errMsg: '缺少订单ID',
    };
  }

  try {
    const transaction = await db.startTransaction();
    let result;
    try {
      const ref = transaction.collection('orders').doc(_id);
      const order = (await ref.get()).data;
      if (order?.afterSaleReturns?.length) throw new Error('该原单已有退货登记，不能直接删除');
      result = await ref.remove();
      await transaction.commit();
    } catch (error) {
      await transaction.rollback().catch(() => {});
      throw error;
    }

    if (result.stats && result.stats.removed > 0) {
      return {
        success: true,
        removed: result.stats.removed,
        errMsg: '删除成功',
      };
    } else {
      return {
        success: false,
        errMsg: '订单不存在或已删除',
      };
    }
  } catch (error) {
    console.error('删除订单失败:', error);
    return {
      success: false,
      errMsg: error.message || '删除订单失败',
    };
  }
};
