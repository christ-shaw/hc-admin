/**
 * saveOrders - 批量保存订单记录
 * 
 * 支持批量导入订单到 orders 集合
 * 每条记录自动添加 createTime 字段
 */

const cloud = require('wx-server-sdk');
const { createHash } = require('crypto');

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  })).digest('hex');
}
const { getCurrentUser } = require('./permissionAuth');
const { requireOrderPermission } = require('./customer/orderPermission');
const { createOrderIngestion, isRental2Renewal } = require('./customer/orderIngestion');
const { claimFinancialSources, validateOrderDiscounts } = require('./orderFinance');
const { createOrderArchive } = require('./customer/orderArchive');

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV
});

const db = cloud.database();
async function getDocument(store, collection, id) {
  if (!id) return null;
  try { const result = await store.collection(collection).doc(id).get(); return result.data || null; }
  catch (error) {
    if (/document.*(not exist|does not exist|not found)|DATABASE_DOCUMENT_NOT_EXIST/i.test(error.message || '')) return null;
    throw error;
  }
}
const customerOrders = createOrderIngestion(db);
const archiveOrder = createOrderArchive(db);

exports.main = async (event, context) => {
  const { orders, draftId } = event.data || {};

  if (!orders || !Array.isArray(orders) || orders.length === 0) {
    return {
      success: false,
      savedCount: 0,
      errMsg: '缺少订单数据或数据为空',
    };
  }

  try {
    const actor = await requireOrderPermission(db, getCurrentUser, 'orders:create');
    // Manual creation only. File imports retain their per-row partial-success semantics.
    if (draftId !== undefined && (orders.length !== 1 || typeof draftId !== 'string'
        || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(draftId))) {
      return { success: false, savedCount: 0, errMsg: '订单草稿标识无效' };
    }
    const draftOrderId = draftId ? digest(['manual', actor.id, draftId]).slice(0, 32) : '';
    const now = db.serverDate();
    let savedCount = 0;
    const savedIds = [];
    const customerArchives = [];
    const errors = [];

    // 逐条插入，支持大批量数据
    for (let i = 0; i < orders.length; i++) {
      const order = orders[i];
      try {
        const transaction = await db.startTransaction();
        let addRes;
        let archiveRequested = false;
        try {
          const input = Object.fromEntries(Object.entries(order).filter(([key]) => !key.startsWith('afterSale') || ['afterSaleSourceOrderId', 'afterSaleSourceSerialNumber'].includes(key)));
          delete input.creationDigest;
          const creationDigest = draftOrderId && digest(input);
          if (draftOrderId) {
            const saved = await getDocument(transaction, 'orders', draftOrderId);
            if (saved) {
              if (saved.creationDigest !== creationDigest) {
                throw new Error('该草稿已保存，当前修改未写入。请在订单列表核对后编辑原单。');
              }
              await transaction.rollback();
              return { success: true, replayed: true, savedCount: 1, savedIds: [draftOrderId], failedCount: 0 };
            }
          }
          if (isRental2Renewal(input)) throw new Error('租赁2不支持续租');
          for (const key of Object.keys(input)) {
            if (/^(cancell|importBatch|priorTrackingNumber)/.test(key)) delete input[key];
          }
          for (const id of [input.renewalSourceOrderId, input.rental2TransferSourceOrderId, input.afterSaleSourceOrderId].filter(Boolean)) {
            const source = await getDocument(transaction, 'orders', id);
            if (!source) continue; // Preserve imported historical references to missing orders.
            if (id === input.renewalSourceOrderId && ['rental2', '租赁2'].includes(source.orderAttribute)) throw new Error('租赁2不支持续租');
            if (source?.cancellationState && source.cancellationState !== 'active') throw new Error('订单正在撤销或已撤销');
            await transaction.collection('orders').doc(id).update({ data: { updateTime: now } });
          }
          if (input.outboundRecordId || input.linkedOutboundId || input.sfExpressOrderRecordId) throw new Error('请在订单创建后通过业务流程关联出库或运单');
          const orderData = await customerOrders.prepareOrder(input, actor, transaction);
          // Only new rental orders can request deferred archive creation. The caller
          // cannot inject the persisted marker or use it for derived orders.
          archiveRequested = order.createCustomerArchive === true && !orderData.customerId
            && ['rental1', 'rental2', '租赁1', '租赁2'].includes(orderData.orderAttribute)
            && !order.renewalSourceOrderId && !order.rental2TransferSourceOrderId && !order.afterSaleSourceOrderId;
          delete orderData.createCustomerArchive;
          delete orderData.customerArchiveRequested;
          if (archiveRequested) orderData.customerArchiveRequested = true;
          if (archiveRequested && order.customerArchiveCheckId) orderData.customerArchiveCheckId = order.customerArchiveCheckId;
          if (draftOrderId) {
            orderData._id = draftOrderId;
            orderData.creationDigest = creationDigest;
          }
          orderData.createTime = now;
          validateOrderDiscounts(orderData);
          await claimFinancialSources(db, transaction, orderData);
          addRes = await transaction.collection('orders').add({ data: orderData });
          await customerOrders.recordPreparedLink(addRes._id, orderData, actor, transaction);
          await transaction.commit();
        } catch (error) { await transaction.rollback().catch(() => {}); throw error; }
        savedIds.push(addRes._id);
        savedCount++;
        // Archive failures are reported separately; the order is already committed.
        if (archiveRequested) {
          try {
            await requireOrderPermission(db, getCurrentUser, 'customers:write');
            customerArchives.push({ orderId: addRes._id, ...await archiveOrder(addRes._id, actor) });
          } catch (error) {
            customerArchives.push({ orderId: addRes._id, status: 'pending', code: error.code || 'CUSTOMER_ARCHIVE_FAILED',
              message: '客户档案待补建，可重试建档' });
          }
        } else await customerOrders.ingestOrder(addRes._id, actor);
      } catch (err) {
        console.error('订单保存失败', { index: i, code: err.code || 'ORDER_SAVE_FAILED' });
        errors.push({
          index: i,
          serialNumber: order.serialNumber,
          customerName: order.customerName,
          error: err.message,
        });
      }
    }

    return {
      success: savedCount > 0,
      savedCount,
      savedIds,
      customerArchives,
      failedCount: orders.length - savedCount,
      errors: errors.length > 0 ? errors : undefined,
      errMsg: savedCount === orders.length 
        ? `成功保存 ${savedCount} 条订单` 
        : `保存 ${savedCount}/${orders.length} 条订单，${orders.length - savedCount} 条失败`,
    };
  } catch (error) {
    console.error('批量保存订单失败:', error);
    return {
      success: false,
      savedCount: 0,
      code: error.code || 'ORDER_SAVE_FAILED',
      errMsg: error.message || '批量保存订单失败',
    };
  }
};
