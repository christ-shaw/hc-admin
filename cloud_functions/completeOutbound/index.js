/**
 * completeOutbound - 完成发货
 *
 * 出库单录入快递单号/照片后置 outboundStatus='completed'，并把物流单号
 * 回填到关联订单。订单已有相同运单号时保留该单号并标记已发货；已有其他
 * 运单号时拒绝完成，防止出库记录与订单物流信息不一致。主要由小程序完成发货调用。
 * 设计见 docs/order-outbound-linkage-design.md §8.3
 *
 * 权限：仅要求 outbound:update（订单回填为该动作的系统副作用，不再单独要 orders:update，
 *       避免只有库存权限的仓管用户被拦）。
 */

const cloud = require('wx-server-sdk');
const { getCurrentUser } = require('./permissionAuth');
const { requireMiniappPermission } = require('./miniappAuth');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();

const ORDERS = 'orders';
const OUTBOUND = 'outbound_records';
const SF_ORDERS = 'sf_express_orders';
const ROLE_COLLECTION = 'roles';
const USER_ROLE_COLLECTION = 'user_roles';

const UPDATE_PERMISSION = 'outbound:update';

// ============ 鉴权（OPENID 走小程序，否则服务端登录态） ============

function unique(values) {
  return Array.from(new Set((values || []).filter(Boolean).map(String)));
}

function hasPermission(actions, permission) {
  const list = unique(actions);
  return list.includes('*') || list.includes(permission);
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
    currentUser.id, currentUser.uid, currentUser.userId,
    currentUser.customUserId, currentUser.openid, currentUser.openId,
  ]).map(value => String(value).trim()).filter(value => value && value !== 'anon');
}

async function requireWebPermission(currentUser, permission) {
  const userIds = getWebUserIds(currentUser);
  if (userIds.length === 0) return { allowed: false, code: 'LOGIN_REQUIRED', errMsg: '请先登录' };
  let userRole = null;
  for (const userId of userIds) {
    userRole = await findOne(USER_ROLE_COLLECTION, { userId });
    if (userRole) break;
  }
  if (!userRole) return { allowed: false, code: 'ROLE_UNASSIGNED', errMsg: '当前用户未分配角色，请联系管理员' };
  const role = await findRole(userRole.roleId);
  if (!role) return { allowed: false, code: 'ROLE_NOT_FOUND', errMsg: '用户关联的角色不存在，请联系管理员' };
  if (!hasPermission(role.actionPermissions, permission)) {
    return { allowed: false, code: 'PERMISSION_DENIED', errMsg: '当前用户无权执行该操作' };
  }
  return { allowed: true };
}

async function requirePermission(permission) {
  const wxContext = (typeof cloud.getWXContext === 'function' && cloud.getWXContext()) || {};
  if (wxContext.OPENID) {
    const auth = await requireMiniappPermission(cloud, db, [permission]);
    return auth.allowed ? { allowed: true } : { allowed: false, code: auth.code, errMsg: auth.errMsg };
  }
  const currentUser = await getCurrentUser();
  return requireWebPermission(currentUser, permission);
}

// ============ 业务 ============

function todayInBeijing() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

function planOrderShipmentUpdate(order, trackingNumber, shippingMethod) {
  const status = String(order && order.status || '').trim();
  const existingTrackingNumber = String(order && order.trackingNumber || '').trim();
  if (status === 'shipped') return { action: 'skip' };
  if (existingTrackingNumber && existingTrackingNumber !== trackingNumber) {
    return {
      action: 'conflict',
      existingTrackingNumber,
    };
  }
  const update = {
    trackingNumber: existingTrackingNumber || trackingNumber,
    status: 'shipped',
  };
  if (shippingMethod) update.shippingFee = shippingMethod;
  return { action: 'update', update };
}

function planOutboundCompletionTracking(outbound, submittedTrackingNumber) {
  const existingTrackingNumber = String(outbound && outbound.trackingNumber || '').trim();
  const submitted = String(submittedTrackingNumber || '').trim();
  if (existingTrackingNumber && submitted && existingTrackingNumber !== submitted) {
    return {
      action: 'conflict',
      existingTrackingNumber,
      submittedTrackingNumber: submitted,
    };
  }
  const trackingNumber = existingTrackingNumber || submitted;
  if (!trackingNumber) return { action: 'missing' };
  return {
    action: 'complete',
    trackingNumber,
    source: existingTrackingNumber ? 'outbound' : 'submitted',
  };
}

function uniqueStrings(values) {
  return Array.from(new Set(
    (Array.isArray(values) ? values : [])
      .map(value => String(value || '').trim())
      .filter(Boolean)
  ));
}

function planSfShipmentAfterOutboundCompleted(record, completedOutboundId, linkedOutbounds) {
  if (!record || record.status !== 'applied' || record.isCurrent !== true) {
    return { action: 'skip' };
  }
  if (!Array.isArray(record.linkedOutboundIds) || !String(record.shipmentStatus || '').trim()) {
    return { action: 'skip' };
  }
  if (!['packing', 'sealed'].includes(String(record.shipmentStatus || '').trim())) {
    return { action: 'skip' };
  }

  const linkedOutboundIds = uniqueStrings(record.linkedOutboundIds);
  if (!linkedOutboundIds.includes(String(completedOutboundId || '').trim())) {
    return { action: 'skip' };
  }
  const outboundById = new Map(
    (Array.isArray(linkedOutbounds) ? linkedOutbounds : [])
      .filter(Boolean)
      .map(outbound => [String(outbound._id || '').trim(), outbound])
  );
  const allCompleted = linkedOutboundIds.every(outboundId => {
    if (outboundId === String(completedOutboundId || '').trim()) return true;
    return String(outboundById.get(outboundId)?.outboundStatus || '').trim() === 'completed';
  });
  return allCompleted
    ? { action: 'seal', linkedOutboundIds }
    : { action: 'wait', linkedOutboundIds };
}

exports.main = async (event) => {
  const payload = (event && event.data) || event || {};

  const perm = await requirePermission(UPDATE_PERMISSION);
  if (!perm.allowed) return { success: false, code: perm.code, errMsg: perm.errMsg };

  const outboundId = String(payload.outboundId || '').trim();
  const submittedTrackingNumber = String(payload.trackingNumber || '').trim();
  const hasPhotos = Array.isArray(payload.phonePhotos); // 未传则不改动出库单原照片
  const phonePhotos = hasPhotos ? payload.phonePhotos : [];
  const hasRemark = payload.remark !== undefined && payload.remark !== null;
  const remark = hasRemark ? String(payload.remark) : '';
  const completedBy = payload.completedBy != null ? String(payload.completedBy) : '';

  if (!outboundId) return { success: false, code: 'MISSING_FIELDS', errMsg: '缺少 outboundId' };

  const transaction = await db.startTransaction();
  try {
    // 1. 载入出库单，校验待出库
    let outRes = null;
    try { outRes = await transaction.collection(OUTBOUND).doc(outboundId).get(); } catch (_) { outRes = null; }
    if (!outRes || !outRes.data) {
      await transaction.rollback();
      return { success: false, code: 'OUTBOUND_NOT_FOUND', errMsg: '出库单不存在' };
    }
    const outbound = outRes.data;
    if (outbound.outboundStatus === 'completed') {
      await transaction.rollback();
      return { success: false, code: 'ALREADY_COMPLETED', errMsg: '该出库单已完成发货' };
    }
    if (outbound.outboundStatus !== 'pending') throw new Error('仅待出库单可完成发货');
    const trackingPlan = planOutboundCompletionTracking(outbound, submittedTrackingNumber);
    if (trackingPlan.action === 'conflict') {
      await transaction.rollback();
      return {
        success: false,
        code: 'TRACKING_NUMBER_CONFLICT',
        errMsg: `待出库记录已有快递单号 ${trackingPlan.existingTrackingNumber}，不能改为 ${trackingPlan.submittedTrackingNumber}`,
      };
    }
    if (trackingPlan.action === 'missing') {
      await transaction.rollback();
      return { success: false, code: 'MISSING_FIELDS', errMsg: '该出库记录尚无快递单号，请先生成顺丰单或录入其他快递单号' };
    }
    const trackingNumber = trackingPlan.trackingNumber;

    // 2. 置已出库
    const outboundUpdate = {
      outboundStatus: 'completed',
      completedAt: db.serverDate(),
      trackingNumber,
      outboundDate: todayInBeijing(),
    };
    if (hasPhotos) outboundUpdate.phonePhotos = phonePhotos; // 未传照片则保留原值
    if (hasRemark) outboundUpdate.remark = remark;
    if (completedBy) outboundUpdate.completedBy = completedBy;
    await transaction.collection(OUTBOUND).doc(outboundId).update({ data: outboundUpdate });

    // 3. 回填订单：已有相同顺丰单号时确认发货；不同单号时整单回滚。
    const orderIds = uniqueStrings([...(outbound.orderIds || []), outbound.linkedOrderId, outbound.orderId]);
    if (!orderIds.length && outbound.source === 'order') throw new Error('出库单缺少订单关联，请核实');
    const shippingMethod = String(outbound.shippingMethod || '').trim();
    const backfilled = [];
    const skipped = [];
    for (const oid of orderIds) {
      let oRes = null;
      try { oRes = await transaction.collection(ORDERS).doc(oid).get(); } catch (_) { oRes = null; }
      if (!oRes?.data) throw new Error('关联订单不存在，请核实：' + oid);
      if (oRes.data?.cancellationState && oRes.data.cancellationState !== 'active') throw new Error('订单正在撤销或已撤销');
      const o = oRes.data;
      const plan = planOrderShipmentUpdate(o, trackingNumber, shippingMethod);
      if (plan.action === 'skip') { skipped.push(oid); continue; }
      if (plan.action === 'conflict') {
        await transaction.rollback();
        return {
          success: false,
          code: 'TRACKING_NUMBER_CONFLICT',
          errMsg: `订单 ${oid} 已有其他快递单号 ${plan.existingTrackingNumber}，无法完成发货`,
        };
      }
      await transaction.collection(ORDERS).doc(oid).update({ data: plan.update });
      backfilled.push(oid);
    }

    // 4. 顺丰包裹的全部关联出库单完成后自动标记为已封箱。
    // 普通包裹无需人工确认交接，但仍可在顺丰实际揽收前主动“开放追加”。
    const sfExpressOrderRecordId = String(outbound.sfExpressOrderRecordId || '').trim();
    let sfShipmentSync = 'not_linked';
    if (sfExpressOrderRecordId) {
      let sfRes = null;
      try {
        sfRes = await transaction.collection(SF_ORDERS).doc(sfExpressOrderRecordId).get();
      } catch (_) {
        sfRes = null;
      }
      const sfRecord = sfRes && sfRes.data;
      if (sfRecord) {
        const linkedOutbounds = [];
        for (const linkedOutboundId of uniqueStrings(sfRecord.linkedOutboundIds)) {
          if (linkedOutboundId === outboundId) {
            linkedOutbounds.push({ ...outbound, ...outboundUpdate, _id: outboundId });
            continue;
          }
          let linkedRes = null;
          try {
            linkedRes = await transaction.collection(OUTBOUND).doc(linkedOutboundId).get();
          } catch (_) {
            linkedRes = null;
          }
          if (linkedRes && linkedRes.data) linkedOutbounds.push(linkedRes.data);
        }
        const shipmentPlan = planSfShipmentAfterOutboundCompleted(
          sfRecord,
          outboundId,
          linkedOutbounds,
        );
        sfShipmentSync = shipmentPlan.action;
        if (shipmentPlan.action === 'seal') {
          const now = new Date().toISOString();
          const history = Array.isArray(sfRecord.shipmentHistory)
            ? sfRecord.shipmentHistory.slice(-49)
            : [];
          await transaction.collection(SF_ORDERS).doc(sfExpressOrderRecordId).update({
            data: {
              shipmentStatus: 'sealed',
              shipmentVersion: Math.max(1, Number(sfRecord.shipmentVersion || 1)) + 1,
              shipmentHistory: [...history, {
                action: 'all_outbounds_completed',
                outboundRecordId: outboundId,
                time: now,
              }],
              updatedAt: now,
            },
          });
        }
      }
    }

    await transaction.commit();
    return { success: true, outboundId, backfilled, skipped, sfShipmentSync };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) {}
    console.error('[completeOutbound] 失败:', err);
    return { success: false, code: 'INTERNAL_ERROR', errMsg: err.message || '完成发货失败' };
  }
};

exports.__test__ = {
  planOrderShipmentUpdate,
  planOutboundCompletionTracking,
  planSfShipmentAfterOutboundCompleted,
};
