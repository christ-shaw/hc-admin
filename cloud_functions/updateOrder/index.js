/**
 * updateOrder - 更新订单记录
 * 
 * 根据 _id 更新 orders 集合中的订单记录
 * 自动添加 updateTime 字段
 */

const cloud = require('wx-server-sdk');
const { getCurrentUser } = require('./permissionAuth');
const { requireOrderPermission } = require('./customer/orderPermission');
const { stripLinkFields, isRental2Renewal } = require('./customer/orderIngestion');
const { claimFinancialSources } = require('./orderFinance');
const { applyCustomerSelection } = require('./customerSelection');
const {
  aggregateOutboundModels,
  isOrderLinkedPendingOutbound,
  replaceOrderModelsRemark,
} = require('./outboundModels');

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV
});

const db = cloud.database();

const ORDERS = 'orders';
const OUTBOUND = 'outbound_records';

async function getDocument(transaction, collectionName, id) {
  try {
    const result = await transaction.collection(collectionName).doc(id).get();
    return result && result.data || null;
  } catch (_) {
    return null;
  }
}

exports.main = async (event, context) => {
  const { _id, updateData } = event.data || {};

  if (!_id) {
    return {
      success: false,
      errMsg: '缺少订单ID',
    };
  }

  if (!updateData || typeof updateData !== 'object' || Object.keys(updateData).length === 0) {
    return {
      success: false,
      errMsg: '缺少更新数据',
    };
  }

  try {
    const actor = await requireOrderPermission(db, getCurrentUser, 'orders:update');
    // Ignore raw linkage fields; only an explicit selection can change ownership.
    // 不允许更新的字段
    const forbiddenFields = ['_id', 'createTime', 'customerLinkExpected'];
    const cleanData = stripLinkFields(updateData, true);
    for (const field of forbiddenFields) {
      delete cleanData[field];
    }
    for (const field of Object.keys(cleanData)) {
      if (/^(cancell|importBatch|importSource|sourceOrderItemNo|outboundRecordId|linkedOutbound|sfExpressOrderRecordId|sharedWaybill|priorTrackingNumber)/.test(field)) delete cleanData[field];
      if (field.startsWith('afterSale')) delete cleanData[field];
      if (field.startsWith('customerLinkExpected.')) delete cleanData[field];
    }

    const transaction = await db.startTransaction();
    try {
      const existingOrder = await getDocument(transaction, ORDERS, _id);
      if (!existingOrder) {
        await transaction.rollback();
        return { success: false, errMsg: '订单不存在' };
      }

      if (existingOrder?.cancellationState && existingOrder.cancellationState !== 'active') throw new Error('订单正在撤销或已撤销');
      if (existingOrder.afterSaleReshipCancellationTaskId) {
        const fixed = ['status', 'needsOutbound', 'trackingNumber', 'returnStatus', 'returnTrackingNumbers', 'orderType'];
        if (Object.keys(cleanData).some(key => fixed.includes(key.split('.')[0]) && cleanData[key] !== existingOrder[key])) {
          throw new Error('补发已取消，请保留原入库和履约状态');
        }
      }
      if (isRental2Renewal({ ...existingOrder, ...cleanData }) && !isRental2Renewal(existingOrder)) throw new Error('租赁2不支持续租');
      if (existingOrder.afterSaleReturns?.length) {
        const next = { ...existingOrder, ...cleanData };
        const goods = order => (order.products?.length ? order.products : [order])
          .map(p => [p.brand, p.productName, p.specification, Number(p.quantity)]);
        if (['orderType', 'orderAttribute', 'renewalSourceOrderId'].some(key => next[key] !== existingOrder[key])
          || Object.keys(cleanData).some(key => key.startsWith('products.'))
          || JSON.stringify(goods(existingOrder)) !== JSON.stringify(goods(next))) {
          throw new Error('该原单已有退货登记，请保留原订单类型、货品和数量');
        }
      }
      if (existingOrder.afterSaleCaseId || existingOrder.afterSaleHasCases) {
        const protectedFields = ['customerName', 'salesChannel', 'onlineOrderNumber', 'orderAttribute', 'orderSource', 'orderType', 'returnStatus', 'returnTrackingNumbers', 'outboundRecordId'];
        const linkedOutbound = existingOrder.outboundRecordId ? await getDocument(transaction, OUTBOUND, existingOrder.outboundRecordId) : null;
        const physicalShipmentDone = ['shipped', '已发货'].includes(existingOrder.status) || (linkedOutbound && linkedOutbound.outboundStatus !== 'pending');
        if (existingOrder.afterSaleHasCases || physicalShipmentDone) protectedFields.push('products', 'brand', 'productName', 'specification', 'quantity');
        for (const key of Object.keys(cleanData)) {
          if (protectedFields.includes(key.split('.')[0]) && JSON.stringify(cleanData[key]) !== JSON.stringify(existingOrder[key])) {
            throw new Error('该订单已关联统一售后，来源货品和归还信息不能直接覆盖，请核对原单退货记录');
          }
        }
      }

      if (existingOrder.trackingNumber && Object.hasOwn(cleanData, 'trackingNumber') && cleanData.trackingNumber !== existingOrder.trackingNumber) {
        cleanData.priorTrackingNumber = existingOrder.trackingNumber;
      }

      // 添加更新时间。先保留纯数据用于重新聚合，避免服务端时间占位符进入快照。
      const linkPatch = await applyCustomerSelection(db, transaction, existingOrder, updateData, { ...existingOrder, ...cleanData }, actor);
      Object.assign(cleanData, linkPatch);
      const nextOrder = { ...existingOrder, ...cleanData };
      const financeFields = new Set(['onlineOrderNumber', 'salesChannel', 'orderType', 'paymentAccount', 'paymentSplits', 'products', 'paidRent', 'paidPeriod']);
      if (Object.keys(cleanData).some(key => financeFields.has(key) && JSON.stringify(cleanData[key]) !== JSON.stringify(existingOrder[key]))) {
        await claimFinancialSources(db, transaction, nextOrder);
      }
      cleanData.updateTime = db.serverDate();

      await transaction.collection(ORDERS).doc(_id).update({ data: cleanData });

      // 只同步“订单生成 + 待出库”记录。已出库和手工出库的历史快照保持不变。
      const outboundId = String(nextOrder.outboundRecordId || '').trim();
      let outboundSynced = false;
      if (outboundId) {
        const outbound = await getDocument(transaction, OUTBOUND, outboundId);
        if (isOrderLinkedPendingOutbound(outbound)) {
          const linkedOrders = [];
          const linkedOrderIds = Array.from(new Set([
            ...outbound.orderIds.map(orderId => String(orderId || '').trim()).filter(Boolean),
            String(_id),
          ]));
          for (const orderId of linkedOrderIds) {
            const normalizedId = String(orderId || '').trim();
            if (!normalizedId) continue;
            if (normalizedId === String(_id)) {
              linkedOrders.push(nextOrder);
              continue;
            }
            const linkedOrder = await getDocument(transaction, ORDERS, normalizedId);
            if (linkedOrder) linkedOrders.push(linkedOrder);
          }
          const phoneModels = aggregateOutboundModels(linkedOrders);
          await transaction.collection(OUTBOUND).doc(outboundId).update({
            data: {
              phoneModels,
              orderLines: linkedOrders.map(order => ({ orderId: order._id, products: order.products?.length ? order.products : [order] })),
              remark: replaceOrderModelsRemark(outbound.remark, phoneModels),
              updateTime: db.serverDate(),
            },
          });
          outboundSynced = true;
        }
      }

      await transaction.commit();
      return {
        success: true,
        data: {
          ...linkPatch,
          _id,
          updateTime: new Date().toISOString(),
          outboundSynced,
        },
        errMsg: outboundSynced ? '订单及待出库型号已同步' : '更新成功',
      };
    } catch (transactionError) {
      try { await transaction.rollback(); } catch (_) { /* ignore rollback error */ }
      throw transactionError;
    }
  } catch (error) {
    console.error('更新订单失败:', error);
    return {
      success: false,
      errMsg: error.message || '更新订单失败',
    };
  }
};
