const cloud = require("wx-server-sdk");
cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV,
});

const db = cloud.database();
const _ = db.command;
const { requireMiniappPermission, deniedResult } = require('./miniappAuth');
const { getCurrentUser } = require('./permissionAuth');
const { aggregateOutboundModels, replaceOrderModelsRemark } = require('./outboundModels');

const ROLE_COLLECTION = 'roles';
const USER_ROLE_COLLECTION = 'user_roles';
const PAGE_PERMISSION_FALLBACKS = {
  'inbound:update': ['/inbound'],
  'outbound:update': ['/outbound'],
};

function unique(values) {
  return Array.from(new Set((values || []).filter(Boolean).map(String)));
}

function hasPermission(actions, permission) {
  const list = unique(actions);
  return list.includes('*') || list.includes(permission);
}

function hasPagePermission(pages, permission) {
  const list = unique(pages);
  const allowedPages = PAGE_PERMISSION_FALLBACKS[permission] || [];
  return list.includes('*') || allowedPages.some(page => list.includes(page));
}

async function findOne(collectionName, condition) {
  const result = await db.collection(collectionName).where(condition).limit(1).get();
  return result.data && result.data[0] || null;
}

async function findRole(roleId) {
  if (!roleId) return null;
  try {
    const result = await db.collection(ROLE_COLLECTION).doc(roleId).get();
    return result.data || null;
  } catch (err) {
    const message = String(err && err.message || '');
    if (message.includes('not exist') || message.includes('does not exist')) return null;
    throw err;
  }
}

function getWebUserIds(currentUser) {
  if (!currentUser || typeof currentUser !== 'object') return [];
  return unique([
    currentUser.id,
    currentUser.uid,
    currentUser.userId,
    currentUser.customUserId,
    currentUser.openid,
    currentUser.openId,
  ]).map(value => String(value).trim()).filter(value => value && value !== 'anon');
}

async function findUserRoleByIds(userIds) {
  for (const userId of userIds) {
    const userRole = await findOne(USER_ROLE_COLLECTION, { userId });
    if (userRole) return userRole;
  }
  return null;
}

async function requireWebPermission(currentUser, permissions = []) {
  const userIds = getWebUserIds(currentUser);
  if (userIds.length === 0) {
    return { allowed: false, code: 'LOGIN_REQUIRED', errMsg: '请先登录' };
  }

  const userRole = await findUserRoleByIds(userIds);
  if (!userRole) {
    return { allowed: false, code: 'ROLE_UNASSIGNED', errMsg: '当前用户未分配角色，请联系管理员' };
  }

  const role = await findRole(userRole.roleId);
  if (!role) {
    return { allowed: false, code: 'ROLE_NOT_FOUND', errMsg: '用户关联的角色不存在，请联系管理员' };
  }

  const actionPermissions = unique(role.actionPermissions);
  const pagePermissions = unique(role.pagePermissions);
  const required = unique(Array.isArray(permissions) ? permissions : [permissions]);
  const missing = required.filter(permission => !hasPermission(actionPermissions, permission) && !hasPagePermission(pagePermissions, permission));
  if (missing.length > 0) {
    return { allowed: false, code: 'PERMISSION_DENIED', errMsg: '当前用户无权执行该操作' };
  }

  return { allowed: true, role, actionPermissions, operator: userRole.nickName || userRole.username || userIds[0] };
}

async function requireRecordPermission(payload, requiredPermission) {
  // 小程序调用带平台注入的可信 OPENID，走小程序鉴权
  const wxContext = (typeof cloud.getWXContext === 'function' && cloud.getWXContext()) || {};
  if (wxContext.OPENID) {
    return await requireMiniappPermission(cloud, db, [requiredPermission]);
  }
  // 网页端：身份从服务端登录态解析，绝不信任 payload.currentUser（否则可伪造身份越权）
  const currentUser = await getCurrentUser();
  return await requireWebPermission(currentUser, [requiredPermission]);
}

async function getTransactionDocument(transaction, collectionName, id) {
  try {
    const result = await transaction.collection(collectionName).doc(id).get();
    return result && result.data || null;
  } catch (_) {
    return null;
  }
}

async function syncOrderLinkedOutboundModels(recordId, operator, auth) {
  const transaction = await db.startTransaction();
  try {
    const outbound = await getTransactionDocument(transaction, 'outbound_records', recordId);
    if (!outbound) {
      await transaction.rollback();
      return { success: false, code: 'RECORD_NOT_FOUND', errMsg: '出库记录不存在' };
    }
    if (outbound.outboundStatus === 'cancelled' || outbound.cancellationTaskId) throw new Error('已作废出库单不能修改');
    if (outbound.source !== 'order' || !Array.isArray(outbound.orderIds) || outbound.orderIds.length === 0) {
      await transaction.rollback();
      return { success: false, code: 'NOT_ORDER_LINKED', errMsg: '该出库记录没有关联订单' };
    }
    // 临时允许已完成出库的历史记录从关联订单重新同步，用于修正历史数据。
    // 历史数据修正完成后，应在此恢复 outboundStatus === 'pending' 的限制。

    const orderIds = unique(outbound.orderIds).map(value => String(value).trim()).filter(Boolean);
    const orders = [];
    const missingOrderIds = [];
    for (const orderId of orderIds) {
      const order = await getTransactionDocument(transaction, 'orders', orderId);
      if (order) orders.push(order);
      else missingOrderIds.push(orderId);
    }
    if (missingOrderIds.length > 0) {
      await transaction.rollback();
      return {
        success: false,
        code: 'LINKED_ORDER_NOT_FOUND',
        errMsg: `有 ${missingOrderIds.length} 个关联订单已不存在，未执行同步`,
      };
    }

    if (outbound.outboundStatus !== 'pending' && orders.some(order => order.afterSaleCaseId || order.afterSaleHasCases)) throw new Error('关联售后的已完成出库快照不能重新同步');
    const phoneModels = aggregateOutboundModels(orders);
    if (phoneModels.length === 0) {
      await transaction.rollback();
      return { success: false, code: 'NO_ORDER_PRODUCTS', errMsg: '关联订单中没有可同步的货品' };
    }
    const remark = replaceOrderModelsRemark(outbound.remark, phoneModels);
    const changes = [];
    if (JSON.stringify(outbound.phoneModels || []) !== JSON.stringify(phoneModels)) {
      changes.push({ field: 'phoneModels', oldValue: outbound.phoneModels || [], newValue: phoneModels });
    }
    if (String(outbound.remark || '') !== remark) {
      changes.push({ field: 'remark', oldValue: outbound.remark || '', newValue: remark });
    }

    await transaction.collection('outbound_records').doc(recordId).update({
      data: { phoneModels, orderLines: orders.map(order => ({ orderId: order._id, products: order.products?.length ? order.products : [order] })), remark, updateTime: db.serverDate() },
    });
    if (changes.length > 0) {
      await transaction.collection('record_history').add({
        data: {
          recordId,
          recordType: 'outbound',
          modifiedBy: operator || '未知用户',
          modifiedByOpenid: auth.openid || '',
          modifiedAt: db.serverDate(),
          changes,
        },
      });
    }
    await transaction.commit();
    return {
      success: true,
      errMsg: changes.length > 0 ? '已从关联订单同步型号和数量' : '型号和数量已是最新',
      data: { recordId, phoneModels, remark, changed: changes.length > 0 },
    };
  } catch (error) {
    try { await transaction.rollback(); } catch (_) { /* ignore rollback error */ }
    throw error;
  }
}

exports.main = async (event, context) => {
  try {
    const payload = event.data || {};
    const { recordId, type, updateData, operator } = payload;
    const syncFromOrders = payload.syncFromOrders === true;

    // 参数校验
    if (!recordId) {
      return {
        success: false,
        errMsg: '记录ID不能为空'
      };
    }

    if (!type || (type !== 'inbound' && type !== 'outbound')) {
      return {
        success: false,
        errMsg: '记录类型必须为 inbound 或 outbound'
      };
    }

    const requiredPermission = type === 'inbound' ? 'inbound:update' : 'outbound:update';
    const auth = await requireRecordPermission(payload, requiredPermission);
    if (!auth.allowed) return deniedResult(auth);

    if (syncFromOrders) {
      if (type !== 'outbound') {
        return { success: false, code: 'INVALID_SYNC_TYPE', errMsg: '仅出库记录支持从订单同步' };
      }
      return await syncOrderLinkedOutboundModels(recordId, operator, auth);
    }

    if (!updateData || Object.keys(updateData).length === 0) {
      return {
        success: false,
        errMsg: '更新数据不能为空'
      };
    }

    // 根据类型选择集合
    const collectionName = type === 'inbound' ? 'inbound_records' : 'outbound_records';
    if (Object.keys(updateData).some(key => /^(phonePhotos|packagePhotos)(\.|\[)/.test(key))) {
      throw new Error('请提交完整的照片列表');
    }
    if (type === 'outbound' && Object.hasOwn(updateData, 'packagePhotos')) throw new Error('出库记录不支持包裹照片');
    const photoChanges = [
      { field: 'phonePhotos', label: type === 'inbound' ? '手机照片' : '出库照片', expected: payload.expectedPhonePhotos },
      { field: 'packagePhotos', label: '包裹照片', expected: payload.expectedPackagePhotos },
    ].filter(({ field }) => Object.hasOwn(updateData, field));
    const editsPhotos = photoChanges.length > 0;

    if (Object.keys(updateData).some(key => ['orderLines', 'completedAt', 'completedDate'].includes(key.split('.')[0]))) throw new Error('出库快照和完成时间只能由出库流程写入');
    if (Object.keys(updateData).some(key => key.split('.')[0] === 'reconciliationAssignment')) throw new Error('请通过客户出入库核对管理入库单归属');
    if (Object.keys(updateData).some(key => key.startsWith('afterSale'))) throw new Error('售后关联字段不能直接修改');

    // 检查记录是否存在
    const existingRecord = await db.collection(collectionName).doc(recordId).get();

    if (!existingRecord.data) {
      return {
        success: false,
        errMsg: '记录不存在'
      };
    }

    const editsOrderLinkedModels = type === 'outbound'
      && existingRecord.data.source === 'order'
      && Array.isArray(existingRecord.data.orderIds)
      && existingRecord.data.orderIds.length > 0
      && Object.prototype.hasOwnProperty.call(updateData, 'phoneModels');
    if (editsOrderLinkedModels) {
      return {
        success: false,
        code: 'LINKED_MODELS_READ_ONLY',
        errMsg: existingRecord.data.outboundStatus === 'pending'
          ? '订单关联的待出库型号请在订单中修改，系统会自动同步'
          : '已完成出库的型号是历史快照，不能直接修改',
      };
    }

    // 构建更新数据
    const dataToUpdate = {
      ...updateData,
      updateTime: new Date().toISOString()
    };

    const historyFor = current => ({
      recordId, recordType: type,
      modifiedBy: (editsPhotos && auth.operator) || operator || '未知用户',
      modifiedByOpenid: auth.openid || '',
      modifiedAt: db.serverDate(),
      changes: Object.entries(updateData)
        .filter(([field, value]) => JSON.stringify(current[field]) !== JSON.stringify(value))
        .map(([field, newValue]) => ({ field, oldValue: current[field] ?? null, newValue })),
    });

    // 更新记录
    let result;
    const tx = await db.startTransaction();
    try {
      const current = (await tx.collection(collectionName).doc(recordId).get()).data;
      if (!current) throw new Error(type === 'inbound' ? '入库记录不存在' : '出库记录不存在');
      if (type === 'inbound') {
        if (current.afterSaleCaseId || current.afterSaleLinked || Object.keys(current.afterSaleAllocated || {}).length) {
          const fields = ['phoneModels', 'customerName', 'inboundDate', 'trackingNumber', 'type'];
          if (Object.keys(updateData).some(key => fields.includes(key.split('.')[0]) && JSON.stringify(updateData[key]) !== JSON.stringify(current[key]))) throw new Error('已关联售后的入库事实不能直接修改，请先核实售后收货');
        }
      } else {
        if (current.outboundStatus === 'cancelled' || current.cancellationTaskId) throw new Error('已作废出库单不能修改');
        if (Object.keys(updateData).some(key => /^(cancell|priorTrackingNumber|orderId|linkedOrder|sfExpressOrderRecordId|outboundStatus|source)/.test(key) && JSON.stringify(updateData[key]) !== JSON.stringify(current[key]))) throw new Error('出库关联与状态只能由业务流程修改');
        if (current.trackingNumber && Object.hasOwn(updateData, 'trackingNumber') && current.trackingNumber !== updateData.trackingNumber) dataToUpdate.priorTrackingNumber = current.trackingNumber;
        let linked = current.afterSaleCaseId || current.afterSaleLinked;
        for (const id of current.orderIds || []) {
          const order = await getTransactionDocument(tx, 'orders', id);
          if (order && (order.afterSaleCaseId || order.afterSaleHasCases)) linked = true;
        }
        if (linked) {
          const fields = ['phoneModels', 'orderIds', 'orderLines', 'source', 'outboundStatus', 'outboundDate', 'completedAt', 'completedDate'];
          if (Object.keys(updateData).some(key => fields.includes(key.split('.')[0]) && JSON.stringify(updateData[key]) !== JSON.stringify(current[key]))) throw new Error('售后关联的出库事实不能直接改写，请使用正式出库流程');
        }
      }

      // 只比较本次改动的照片组，允许另一组独立更新。
      for (const { field, label, expected } of photoChanges) {
        const previous = current[field] ?? [];
        const photos = updateData[field];
        if (expected !== undefined && JSON.stringify(previous) !== JSON.stringify(expected)) {
          throw new Error(label + '已被其他人修改，请刷新后重新编辑');
        }
        if (!Array.isArray(previous) || !Array.isArray(photos) || photos.length > Math.max(9, previous.length)
          || photos.some(id => typeof id !== 'string' || !id || (!previous.includes(id) && !/^cloud:\/\/[^/\s]+\/[^\s]+$/.test(id)))) {
          throw new Error(label + '列表无效，请使用云存储图片，最多 9 张');
        }
      }
      result = await tx.collection(collectionName).doc(recordId).update({ data: dataToUpdate });
      if (editsPhotos) {
        const history = historyFor(current);
        if (history.changes.length) await tx.collection('record_history').add({ data: history });
      }
      await tx.commit();
    } catch (error) { await tx.rollback().catch(() => {}); throw error; }

    // 写入修改历史
    if (!editsPhotos) {
      try {
        const history = historyFor(existingRecord.data);
        if (history.changes.length) await db.collection('record_history').add({ data: history });
      } catch (historyErr) {
        // 修改历史记录失败不影响主流程
        console.error('记录修改历史失败:', historyErr);
      }
    }

    return {
      success: true,
      errMsg: '更新成功',
      data: {
        _id: result._id,
        recordId: recordId,
        ...dataToUpdate
      }
    };
  } catch (e) {
    console.error('更新记录失败:', e);
    return {
      success: false,
      errMsg: e.message || '更新记录失败'
    };
  }
};
