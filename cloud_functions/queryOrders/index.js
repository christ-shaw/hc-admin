/**
 * queryOrders - 查询订单记录
 * 
 * 支持游标分页和多条件筛选
 * 数据库集合: orders
 */

const cloud = require('wx-server-sdk');
const { queryDynamicMessages } = require('./dynamicMessages');

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV
});

const db = cloud.database();
const _ = db.command;

// 历史单可能只在一侧记录关联。仅使用业务关联字段，不按姓名或共用运单号推断。
async function outboundOrdersCondition(id) {
  if (!id) throw new Error('缺少出库记录编号');
  const result = await db.collection('outbound_records').where({ _id: id })
    .field({ orderIds: true, orderLines: true, orderId: true, linkedOrderId: true, outboundNumber: true })
    .limit(1).get();
  const record = result.data[0] || {};
  const ids = new Set([
    ...(Array.isArray(record.orderIds) ? record.orderIds : []),
    ...(Array.isArray(record.orderLines) ? record.orderLines.map(line => line?.orderId) : []),
    record.orderId, record.linkedOrderId,
  ].filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean));
  const links = [{ outboundRecordId: id }, { linkedOutboundId: id }];
  if (ids.size) links.push({ _id: _.in([...ids]) });
  if (typeof record.outboundNumber === 'string' && record.outboundNumber.trim()) {
    links.push({ linkedOutboundNumber: record.outboundNumber.trim() });
  }
  return _.or(links);
}

exports.main = async (event, context) => {
  const data = event.data || {};
  const {
    limit = 20,
    cursor,
    orderId,
    serialNumber,
    customerName,
    salesperson,
    salesChannel,
    orderType,
    orderSource,
    orderAttribute,
    status,
    onlineOrderNumber,
    outboundRecordId,
    startDate,
    endDate,
    abnormalStatus,
  } = data;

  const maxLimit = Math.min(limit, 100);

  try {
    if (data.action === 'dynamicMessages') return await queryDynamicMessages(db);
    // 出库记录等关联业务直接按数据库 ID 定位，不受分页和排序影响。
    if (orderId && String(orderId).trim()) {
      try {
        const orderResult = await db.collection('orders').doc(String(orderId).trim()).get();
        const order = orderResult && orderResult.data || null;
        return {
          success: true,
          data: order ? [order] : [],
          cursor: null,
          hasMore: false,
          total: order ? 1 : 0,
          errMsg: order ? '查询成功' : '订单不存在',
        };
      } catch (error) {
        const message = String(error && error.message || '').toLowerCase();
        if (message.includes('not exist') || message.includes('does not exist')) {
          return { success: true, data: [], cursor: null, hasMore: false, total: 0, errMsg: '订单不存在' };
        }
        throw error;
      }
    }

    // 构建查询条件
    const conditions = {};
    if (['cancelled', 'cancelling'].includes(data.cancellationState)) conditions.cancellationState = data.cancellationState;
    else if (data.cancellationState !== 'all') conditions.cancellationState = _.neq('cancelled');

    if (serialNumber !== undefined && serialNumber !== null && String(serialNumber).trim() !== '') {
      const parsedSerialNumber = Number(String(serialNumber).trim());
      if (!Number.isSafeInteger(parsedSerialNumber) || parsedSerialNumber < 0) {
        throw new Error('序号必须为非负整数');
      }
      conditions.serialNumber = parsedSerialNumber;
    }

    if (customerName) {
      conditions.customerName = db.RegExp({
        regexp: customerName,
        options: 'i',
      });
    }

    if (salesperson) {
      conditions.salesperson = salesperson;
    }

    if (salesChannel) {
      conditions.salesChannel = salesChannel;
    }

    if (orderType) {
      conditions.orderType = orderType;
    }

    if (orderSource) {
      conditions.orderSource = orderSource;
    }

    if (orderAttribute) {
      conditions.orderAttribute = orderAttribute;
    }

    if (status) {
      conditions.status = status;
    }

    if (onlineOrderNumber) {
      conditions.onlineOrderNumber = db.RegExp({
        regexp: onlineOrderNumber,
        options: 'i',
      });
    }

    // 日期范围筛选
    if (startDate || endDate) {
      const dateCondition = {};
      if (startDate) dateCondition['>='] = startDate;
      if (endDate) dateCondition['<='] = endDate;
      conditions.date = _.and(
        startDate ? _.gte(startDate) : _.gt(''),
        endDate ? _.lte(endDate) : _.lt('9999-12-31')
      );
    }

    // 异常状态筛选：未退回入库 / 未收款
    let finalCondition = conditions;
    if (abnormalStatus === 'unreturned') {
      conditions.returnStatus = _.in(['notReturned', 'inTransit']);
      conditions.importSource = _.neq('manual-after-sale');
    } else if (abnormalStatus === 'unreceived') {
      // 收款为订单级字段，旧数据可能在货品级；paymentSplits 为 JSON 字符串的极旧数据无法在库端匹配（前端红行仍会标出）
      finalCondition = _.and([
        conditions,
        _.or([
          { paymentAccount: '未收款' },
          { 'paymentSplits.account': '未收款' },
          { 'products.paymentAccount': '未收款' },
          { 'products.paymentSplits.account': '未收款' },
        ]),
      ]);
    }

    if (outboundRecordId) {
      const linked = await outboundOrdersCondition(String(outboundRecordId).trim());
      finalCondition = Object.keys(conditions).length || abnormalStatus === 'unreceived'
        ? _.and([finalCondition, linked]) : linked;
    }

    // 构建查询
    let query = db.collection('orders').where(finalCondition);

    // 游标分页：使用 skip 实现
    let skipCount = 0;
    if (cursor) {
      try {
        skipCount = parseInt(cursor, 10) || 0;
      } catch (e) {
        skipCount = 0;
      }
    }

    // 先获取总数
    const countResult = await db.collection('orders').where(finalCondition).count();
    const total = countResult.total;

    // 查询数据
    // 关联出库单为精确定位，结果量小且不需要复合排序索引。
    let resultQuery = query;
    if (!outboundRecordId) {
      resultQuery = resultQuery.orderBy('date', 'desc').orderBy('serialNumber', 'desc');
    }
    const result = await resultQuery.skip(skipCount).limit(maxLimit).get();

    const records = result.data;
    const rental2SourceIds = records
      .filter(item => ['rental2', '租赁2'].includes(item.orderAttribute)
        && ['newBusiness', '新增业务', '新业务'].includes(item.orderType)
        && !item.afterSaleSourceOrderId)
      .map(item => item._id)
      .filter(Boolean);
    if (rental2SourceIds.length > 0) {
      const childMap = new Map();
      for (let offset = 0; offset < 10000; offset += 100) {
        const childPage = (await db.collection('orders')
          .where({ afterSaleSourceOrderId: _.in(rental2SourceIds) })
          .field({ _id: true, afterSaleSourceOrderId: true })
          .skip(offset)
          .limit(100)
          .get()).data || [];
        for (const child of childPage) {
          if (!child.afterSaleSourceOrderId || !child._id) continue;
          if (!childMap.has(child.afterSaleSourceOrderId)) childMap.set(child.afterSaleSourceOrderId, []);
          childMap.get(child.afterSaleSourceOrderId).push(child._id);
        }
        if (childPage.length < 100) break;
      }
      for (const record of records) {
        const discovered = childMap.get(record._id);
        if (discovered && discovered.length > 0) {
          record.afterSaleReshipOrderIds = Array.from(new Set([...(record.afterSaleReshipOrderIds || []), ...discovered]));
        }
      }
    }
    const nextSkip = skipCount + records.length;
    const hasMore = nextSkip < total;

    return {
      success: true,
      data: records,
      cursor: hasMore ? String(nextSkip) : null,
      hasMore,
      total,
      errMsg: '查询成功',
    };
  } catch (error) {
    console.error('查询订单失败:', error);
    return {
      success: false,
      data: [],
      cursor: null,
      hasMore: false,
      total: 0,
      errMsg: error.message || '查询订单失败',
    };
  }
};
