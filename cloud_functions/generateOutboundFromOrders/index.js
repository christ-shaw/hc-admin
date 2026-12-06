/**
 * generateOutboundFromOrders - 由订单生成待出库单
 *
 * 单/多订单 → 一张 outbound_records(outboundStatus='pending', source='order')，
 * 并回写每个订单的 outboundRecordId。用于订单页「生成出库单 / 合并生成」。
 * 设计见 docs/order-outbound-linkage-design.md §8.3
 */

const cloud = require('wx-server-sdk');
const { getCurrentUser } = require('./permissionAuth');
const { requireMiniappPermission } = require('./miniappAuth');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();

const ORDERS = 'orders';
const OUTBOUND = 'outbound_records';
const ROLE_COLLECTION = 'roles';
const USER_ROLE_COLLECTION = 'user_roles';

const CREATE_PERMISSION = 'outbound:create';

// ============ 鉴权（与记录类函数一致：OPENID 走小程序，否则服务端登录态） ============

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

function isPendingShipment(status) {
  const s = String(status || '').trim();
  return s === 'unknown' || s === '--' || s === '' || s === 'unshipped';
}

function planInitialOutboundTracking(orders) {
  const trackingNumbers = unique(
    (orders || []).map(order => String(order && order.trackingNumber || '').trim())
  );
  if (trackingNumbers.length > 1) {
    return {
      action: 'conflict',
      trackingNumbers,
    };
  }
  return {
    action: 'set',
    trackingNumber: trackingNumbers[0] || '',
  };
}

// 读取订单货品明细：新结构 products 数组，旧扁平字段回退为单货品
function getOrderProducts(order) {
  if (Array.isArray(order.products) && order.products.length > 0) return order.products;
  if (order.brand || order.productName || order.quantity) {
    return [{
      brand: order.brand || '',
      productName: order.productName || '',
      specification: order.specification || '',
      quantity: Number(order.quantity) || 0,
    }];
  }
  return [];
}

// 货品条目 → model 字符串（与小程序拼法一致：规格非"默认"时带规格）
function buildModel(item) {
  const brand = String(item.brand || '').trim();
  const product = String(item.productName || '').trim();
  const spec = String(item.specification || '').trim();
  const base = [brand, product].filter(Boolean).join(' / ');
  if (!base) return '';
  return spec && spec !== '默认' ? `${base} / ${spec}` : base;
}

// 聚合多订单货品：相同 model 累加数量，不同 model 各保留一条
function aggregatePhoneModels(orders) {
  const map = new Map();
  const order = [];
  for (const o of orders) {
    for (const item of getOrderProducts(o)) {
      const model = buildModel(item);
      if (!model) continue;
      const qty = Number(item.quantity) || 0;
      if (map.has(model)) {
        map.set(model, map.get(model) + qty);
      } else {
        map.set(model, qty);
        order.push(model);
      }
    }
  }
  return order.map(model => ({ model, quantity: map.get(model) }));
}

function buildPhoneModelsRemark(phoneModels) {
  const summary = (phoneModels || [])
    .map(item => {
      const model = String(item && item.model || '').trim();
      if (!model) return '';
      const quantity = Number(item && item.quantity || 0);
      return `${model}×${Number.isFinite(quantity) && quantity > 0 ? quantity : 0}`;
    })
    .filter(Boolean)
    .join('，');
  return summary ? `客户下单：${summary}` : '';
}

function mergeRemarkParts(parts) {
  const merged = [];
  for (const value of parts || []) {
    const text = String(value || '').trim();
    if (!text) continue;
    const containedIndex = merged.findIndex(existing => text.includes(existing));
    if (containedIndex >= 0) {
      merged[containedIndex] = text;
      continue;
    }
    if (merged.some(existing => existing.includes(text))) continue;
    merged.push(text);
  }
  return merged.join('；');
}

exports.main = async (event) => {
  const payload = (event && event.data) || event || {};

  const perm = await requirePermission(CREATE_PERMISSION);
  if (!perm.allowed) return { success: false, code: perm.code, errMsg: perm.errMsg };

  const orderIds = Array.isArray(payload.orderIds) ? unique(payload.orderIds) : [];
  const shippingMethod = String(payload.shippingMethod || '').trim();
  const remark = String(payload.remark || '');

  if (orderIds.length === 0) return { success: false, code: 'MISSING_FIELDS', errMsg: '缺少 orderIds' };
  if (!shippingMethod) return { success: false, code: 'MISSING_FIELDS', errMsg: '缺少快递方式 shippingMethod' };

  const transaction = await db.startTransaction();
  try {
    // 1. 载入并校验订单
    const orders = [];
    for (const id of orderIds) {
      let res = null;
      try { res = await transaction.collection(ORDERS).doc(id).get(); } catch (_) { res = null; }
      if (!res || !res.data) {
        await transaction.rollback();
        return { success: false, code: 'ORDER_NOT_FOUND', errMsg: `订单不存在: ${id}` };
      }
      orders.push({ _id: id, ...res.data });
    }

    for (const o of orders) {
      if (o?.cancellationState && o.cancellationState !== 'active') throw new Error('订单正在撤销或已撤销');
      if (o.outboundRecordId) {
        await transaction.rollback();
        return { success: false, code: 'ALREADY_GENERATED', errMsg: `订单已生成过出库单: ${o._id}` };
      }
      if (o.needsOutbound === false) {
        await transaction.rollback();
        return { success: false, code: 'NOT_NEED_OUTBOUND', errMsg: `订单标记为无需出库: ${o._id}` };
      }
      if (!isPendingShipment(o.status)) {
        await transaction.rollback();
        return { success: false, code: 'INVALID_STATUS', errMsg: `仅待发货订单可生成出库单: ${o._id}` };
      }
    }

    // 2. 同一收件信息校验
    const first = orders[0];
    const consignee = String(first.consignee || '').trim();
    const recipientKey = [first.consignee, first.consigneePhone, first.consigneeAddress]
      .map(value => String(value || '').trim()).join('|');
    if (!orders.every(o => [o.consignee, o.consigneePhone, o.consigneeAddress]
      .map(value => String(value || '').trim()).join('|') === recipientKey)) {
      await transaction.rollback();
      return { success: false, code: 'MIXED_RECIPIENT', errMsg: '合并的订单必须使用相同的收件人、电话和地址' };
    }

    const trackingPlan = planInitialOutboundTracking(orders);
    if (trackingPlan.action === 'conflict') {
      await transaction.rollback();
      return {
        success: false,
        code: 'TRACKING_NUMBER_CONFLICT',
        errMsg: `合并订单存在不同快递单号：${trackingPlan.trackingNumbers.join('、')}`,
      };
    }

    const sfRecordIds = unique(orders.map(order => String(order.sfExpressOrderRecordId || '').trim()).filter(Boolean));
    let sfRecord = null;
    if (sfRecordIds.length) {
      if (sfRecordIds.length !== 1 || orders.some(order => order.sfExpressOrderRecordId !== sfRecordIds[0])) {
        throw new Error('不同顺丰包裹的订单不能合并生成出库单');
      }
      sfRecord = (await transaction.collection('sf_express_orders').doc(sfRecordIds[0]).get()).data;
      if (sfRecord && sfRecord.status === 'cancelled' && !trackingPlan.trackingNumber) sfRecord = null;
      else if (!sfRecord || !sfRecord.isCurrent || sfRecord.status !== 'applied'
        || !['packing', 'sealed'].includes(sfRecord.shipmentStatus)
        || sfRecord.waybillNo !== trackingPlan.trackingNumber) throw new Error('请先确认顺丰运单申请成功且尚未交接');
    }

    // 3. 聚合货品并建出库单；备注包含客户下单型号数量，并带入出库备注/客服备注
    const phoneModels = aggregatePhoneModels(orders);
    const now = db.serverDate();
    const customerRemark = Array.from(new Set(
      orders.map(o => String(o.customerRemark || '').trim()).filter(Boolean)
    )).join('；');
    const effectiveRemark = mergeRemarkParts([
      buildPhoneModelsRemark(phoneModels),
      remark || customerRemark,
    ]);
    const addRes = await transaction.collection(OUTBOUND).add({
      data: {
        // 出库记录的主名称展示收件人；无收件人的历史兼容场景才回退订单人。
        customerName: consignee || String(first.customerName || '').trim(),
        outboundStatus: 'pending',
        source: 'order',
        orderIds,
        orderLines: orders.map(order => ({ orderId: order._id, products: order.products?.length ? order.products : [order] })),
        ...(orders.some(order => order.afterSaleCaseId) ? { afterSaleLinked: true } : {}),
        shippingMethod,
        remark: effectiveRemark,
        salesperson: first.salesperson || '',
        consignee,
        consigneePhone: first.consigneePhone || '',
        consigneeAddress: first.consigneeAddress || '',
        phoneModels,
        outboundDate: todayInBeijing(),
        trackingNumber: trackingPlan.trackingNumber,
        ...(sfRecord ? { sfExpressOrderRecordId: sfRecord._id } : {}),
        phonePhotos: [],
        createTime: now,
      },
    });
    const outboundId = addRes._id;

    if (sfRecord) {
      await transaction.collection('sf_express_orders').doc(sfRecord._id).update({ data: {
        linkedOutboundIds: unique([...(sfRecord.linkedOutboundIds || []), outboundId]),
        shipmentStatus: 'packing',
        shipmentVersion: Number(sfRecord.shipmentVersion || 1) + 1,
        updatedAt: new Date().toISOString(),
      } });
    }

    // 4. 回写订单 outboundRecordId
    for (const id of orderIds) {
      await transaction.collection(ORDERS).doc(id).update({
        data: { outboundRecordId: outboundId, shippingFee: shippingMethod },
      });
    }

    await transaction.commit();
    return {
      success: true,
      outboundId,
      orderIds,
      trackingNumber: trackingPlan.trackingNumber,
    };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) {}
    console.error('[generateOutboundFromOrders] 失败:', err);
    return { success: false, code: 'INTERNAL_ERROR', errMsg: err.message || '生成出库单失败' };
  }
};

exports.__test__ = {
  planInitialOutboundTracking,
  buildPhoneModelsRemark,
  mergeRemarkParts,
};
