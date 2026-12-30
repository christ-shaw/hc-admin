'use strict';
const crypto = require('node:crypto');
const { createPluginService } = require('./pluginService');
const COLLECTION = 'sf_direct_shipments';
const EVENTS = 'sf_direct_events';
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = message => { throw new Error(message); };
function text(value, label, max, optional = false) {
  if (typeof value !== 'string') { if (optional && value == null) return ''; fail(`${label}格式无效`); }
  const result = value.trim();
  if ((!optional && !result) || result.length > max) fail(`请填写${label}（最多 ${max} 字）`);
  return result;
}
function normalize(input) {
  const receiver = input.receiver || {}, parcel = input.parcel || {};
  const tel = text(receiver.tel, '收件电话', 20).replace(/[\s-]/g, '');
  if (!/^\d{6,20}$/.test(tel)) fail('收件电话应为 6–20 位数字');
  if (!['prepaid', 'cod'].includes(parcel.payMethod)) fail('请选择寄付月结或到付');
  const cargoCount = Number(parcel.cargoCount), weight = Number(parcel.weight || 0);
  if (!Number.isSafeInteger(cargoCount) || cargoCount < 1 || cargoCount > 999) fail('物品数量应为 1–999 的整数');
  if (!Number.isFinite(weight) || weight < 0 || weight > 999) fail('重量应在 0–999 千克之间');
  return { senderKey: text(input.senderKey, '寄件人', 60).toLowerCase(), optionsFingerprint: text(input.optionsFingerprint, '配置版本', 64),
    receiver: { contact: text(receiver.contact, '收件人', 60), tel, address: text(receiver.address, '完整收件地址', 250) },
    parcel: { payMethod: parcel.payMethod, cargoName: text(parcel.cargoName, '物品名称', 60), cargoCount, weight, remark: text(parcel.remark, '备注', 100, true) } };
}
async function read(db, id) {
  try { return (await db.collection(COLLECTION).doc(id).get()).data || null; }
  catch (error) { if (/document.*(?:not exist|not found)|DOCUMENT_NOT_FOUND/i.test(error.message || '')) return null; throw error; }
}
async function transaction(db, fn) {
  const tx = await db.startTransaction();
  try { const result = await fn(tx); await tx.commit(); return result; }
  catch (error) { try { await tx.rollback(); } catch (_) {} throw error; }
}
function createService({ db, provider, getUser, now = () => Date.now() }) {
  const iso = () => new Date(now()).toISOString();
  const LEASE_MS = 180000; // Exceeds the deployed function timeout, including token and PDF calls.
  async function authorize(action) {
    const user = await getUser();
    if (!user) fail('请先登录');
    let mapping;
    for (const userId of user.ids || [user.id]) {
      mapping = (await db.collection('user_roles').where({ userId }).limit(1).get()).data?.[0];
      if (mapping) break;
    }
    const role = mapping && (await db.collection('roles').doc(mapping.roleId).get()).data;
    const actions = role?.actionPermissions || [], pages = role?.pagePermissions || [];
    const required = { options: 'create', create: 'create', list: 'read', get: 'read', query: 'read', print: 'print', cancel: 'cancel', pluginBootstrap: 'print', pluginPrepare: 'print', pluginRecord: 'print' }[action];
    if (!required) fail('不支持的直接寄件操作');
    if (!actions.includes('*') && !(pages.includes('/direct-shipping') && actions.includes('directSf:read') && actions.includes(`directSf:${required}`))) fail('无权执行此直接寄件操作');
    return user;
  }
  async function options() {
    const config = await provider.options();
    return { ...config, optionsFingerprint: hash(config) };
  }
  async function log(tx, record, user, action, result) {
    await tx.collection(EVENTS).add({ data: { shipmentId: record._id, operatorId: user.id, action, result, createdAt: iso() } });
  }
  const shipmentId = (user, requestId) => 'direct_' + hash([user.id, requestId]).slice(0, 32);
  async function create(input, user) {
    let mayHaveReserved = false;
    try {
      const requestId = text(input.requestId, '请求标识', 80);
      if (!/^[a-zA-Z0-9_-]{16,80}$/.test(requestId)) fail('请求标识无效');
      const normalized = normalize(input), digest = hash(normalized);
      const id = shipmentId(user, requestId);
      const existing = await read(db, id);
      if (existing) {
        mayHaveReserved = true;
        if (existing.payloadDigest !== digest) fail('同一请求不能更改寄件内容，请先核对原记录');
        return existing; // Never re-send a create, even after a timeout or route change.
      }
      const config = await options();
      if (config.optionsFingerprint !== normalized.optionsFingerprint) fail('顺丰账号或寄件配置已变更，请刷新寄件表单后重新确认');
      if (!Object.hasOwn(config.senderMap, normalized.senderKey)) fail('寄件人配置不存在');
      if (normalized.parcel.payMethod === 'prepaid' && !config.prepaidEnabled) fail('当前账号未配置寄付月结');
      const lease = crypto.randomUUID();
      const record = { _id: id, sfOrderId: 'DIRECT' + hash([user.id, requestId]).slice(0, 32), payloadDigest: digest,
        sfConfigProfile: config.sfConfigProfile, env: config.env, expressTypeId: config.expressTypeId,
        senderKey: normalized.senderKey, sender: config.senderMap[normalized.senderKey], receiver: normalized.receiver, parcel: normalized.parcel,
        status: 'pending', waybillNo: '', pdfCount: 0, createdAt: iso(), updatedAt: iso(), createdBy: user.id,
        lease, leaseUntil: now() + LEASE_MS, lastError: '' };
      mayHaveReserved = true;
      const reserved = await transaction(db, async tx => {
        const old = await read(tx, id);
        if (old) { if (old.payloadDigest !== digest) fail('请求内容不一致'); return old; }
        await tx.collection(COLLECTION).add({ data: record });
        await log(tx, record, user, 'create', 'pending');
        return record;
      });
      if (reserved.lease !== lease) return reserved;
      return await perform(record, 'create', user);
    } catch (error) {
      if (!mayHaveReserved) error.code = 'DIRECT_SF_NOT_SUBMITTED';
      throw error;
    }
  }
  async function perform(record, action, user) {
    let result;
    try { result = action === 'print' ? { success: true, ...await provider.print(record) } : await provider.request(record, action); }
    catch (error) { result = { success: false, errMsg: action === 'print' ? '面单下载失败，请重试' : '顺丰请求未确认，请查询或重试取消', detail: error.message }; }
    const patch = { lease: '', leaseUntil: 0, updatedAt: iso(), lastError: result.success ? '' : String(result.errMsg || '顺丰请求未确认').slice(0, 300) };
    if (action === 'create' || action === 'query') {
      patch.status = result.success ? 'applied' : (action === 'create' && result.rejected ? 'failed' : 'unknown');
      if (result.success) patch.waybillNo = result.waybillNo;
    } else if (action === 'cancel') {
      patch.status = result.success ? 'cancelled' : (result.rejected && !record.cancelPreviouslyUncertain ? 'applied' : 'cancel_unknown');
      if (result.success) { patch.cancelledAt = iso(); patch.cancelledBy = user.id; }
    } else if (result.success) { patch.pdfCount = (record.pdfCount || 0) + 1; patch.lastPdfAt = iso(); patch.lastPdfBy = user.id; }
    const updated = await transaction(db, async tx => {
      const current = await read(tx, record._id);
      if (!current || current.lease !== record.lease) fail('操作已被更新，请刷新列表核对结果');
      await tx.collection(COLLECTION).doc(record._id).update({ data: patch });
      await log(tx, record, user, action, result.success ? 'success' : patch.lastError);
      return { ...current, ...patch };
    });
    return action === 'print' ? { record: updated, ...result, detail: undefined } : updated;
  }
  async function operate(input, action, user) {
    const id = text(input.id, '寄件记录', 64);
    const reserved = await transaction(db, async tx => {
      const record = await read(tx, id);
      if (!record) fail('直接寄件记录不存在');
      if (record.leaseUntil > now()) fail(String(record.lease || '').startsWith('direct_plugin_')
        ? '插件打印结果尚未确认，请先核对打印机；会话最多 10 分钟后解锁'
        : '该寄件正在处理中，请稍后刷新；请求中断后约 3 分钟可查询恢复');
      if (action === 'query' && !['pending', 'unknown'].includes(record.status)) return { skip: record };
      if (action === 'cancel' && record.status === 'cancelled') return { skip: record };
      if (action === 'cancel' && !['applied', 'cancel_unknown'].includes(record.status)) fail('请先查询确认运单号，再取消寄件');
      if (action === 'print' && record.status !== 'applied') fail('仅已出单且未取消的寄件可下载面单');
      const patch = { lease: crypto.randomUUID(), leaseUntil: now() + LEASE_MS,
        ...(action === 'cancel' ? { status: 'cancel_unknown', cancelPreviouslyUncertain: record.status === 'cancel_unknown' } : {}) };
      await tx.collection(COLLECTION).doc(id).update({ data: patch });
      return { ...record, ...patch };
    });
    if (reserved.skip) return reserved.skip;
    return perform(reserved, action, user);
  }
  async function list(input) {
    const where = {};
    if (input.status) {
      if (!['pending', 'unknown', 'applied', 'failed', 'cancel_unknown', 'cancelled'].includes(input.status)) fail('状态无效');
      where.status = input.status;
    }
    const field = { name: 'receiver.contact', phone: 'receiver.tel', waybill: 'waybillNo' }[input.searchField || 'name'];
    if (!field) fail('查询字段无效');
    if (input.keyword) where[field] = db.RegExp({ regexp: text(input.keyword, '查询内容', 80).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), options: 'i' });
    const page = Number(input.page || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) fail('页码无效');
    const data = (await db.collection(COLLECTION).where(where).orderBy('createdAt', 'desc').orderBy('_id', 'desc').skip((page - 1) * 20).limit(21).get()).data || [];
    return { items: data.slice(0, 20), hasMore: data.length > 20, page };
  }
  const plugin = createPluginService({ db, provider, now, iso, read, transaction, COLLECTION, EVENTS });
  return async (event = {}) => {
    try {
      const input = event.data || event, action = input.action || 'list', user = await authorize(action);
      let data;
      if (['pluginBootstrap', 'pluginPrepare', 'pluginRecord'].includes(action)) data = await plugin(input, user);
      else if (action === 'options') data = await options();
      else if (action === 'create') data = await create(input, user);
      else if (action === 'list') data = await list(input);
      else if (action === 'get') {
        const id = input.requestId ? shipmentId(user, text(input.requestId, '请求标识', 80)) : text(input.id, '寄件记录', 64);
        data = await read(db, id);
        if (!data) fail('直接寄件记录不存在');
      } else data = await operate(input, action, user);
      if (action === 'print' && !data.success) return { success: false, errMsg: data.errMsg };
      return { success: true, data };
    } catch (error) { return { success: false, code: error.code || 'DIRECT_SF_FAILED', errMsg: error.message || '直接寄件操作失败' }; }
  };
}
module.exports = { createService, normalize, COLLECTION, EVENTS };
