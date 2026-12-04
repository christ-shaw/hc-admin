'use strict';
const crypto = require('node:crypto');
const SESSION_MS = 10 * 60 * 1000;
const fail = message => { throw new Error(message); };
const clean = (value, max = 128) => String(value || '').trim().slice(0, max);
function createPluginService({ db, provider, now, iso, read, transaction, COLLECTION, EVENTS }) {
  function printable(record) {
    if (!record || record.status !== 'applied' || !record.waybillNo) fail('仅已出单且未取消的直接寄件可插件打印');
  }
  async function session(tx, requestID) {
    if (!/^[a-f0-9]{32}$/.test(requestID)) fail('打印会话标识无效');
    const result = await tx.collection(EVENTS).doc('direct_plugin_' + requestID).get();
    if (!result.data || result.data.action !== 'plugin_session') fail('打印会话不存在');
    return result.data;
  }
  async function prepare(input, user) {
    if (!['print', 'preview'].includes(input.operation)) fail('打印操作无效');
    const requestID = crypto.randomUUID().replace(/-/g, '');
    const sessionId = 'direct_plugin_' + requestID;
    const record = await transaction(db, async tx => {
      const current = await read(tx, input.id); printable(current);
      if (current.leaseUntil > now()) fail('该寄件正在处理中，请稍后重试；未收到插件回调时最多等待 10 分钟');
      if (input.retryOfRequestID) {
        const previous = await session(tx, input.retryOfRequestID);
        if (previous.operatorId !== user.id || previous.shipmentId !== current._id || previous.operation !== input.operation
          || previous.status !== 'failed' || previous.callbackCode !== 12 || previous.apiResultCode !== 'A1011'
          || previous.retryUsed || previous.retryOfRequestID || previous.expiresAt <= now()) fail('该打印会话不允许再次自动重试');
        await tx.collection(EVENTS).doc(previous._id).update({ data: { retryUsed: true } });
      }
      const patch = { lease: sessionId, leaseUntil: now() + SESSION_MS };
      await tx.collection(COLLECTION).doc(current._id).update({ data: patch });
      return { ...current, ...patch };
    });
    try {
      const data = await provider.pluginPrepare(record, !!input.retryOfRequestID);
      if (data.env !== record.env || data.sfConfigProfile !== record.sfConfigProfile) fail('插件打印账号或环境不一致');
      const expiresAt = Math.min(Number(data.expiresAt), now() + SESSION_MS);
      if (!Number.isFinite(expiresAt) || expiresAt <= now() + 30000) fail('打印凭证即将过期，请重新尝试');
      await transaction(db, async tx => {
        const current = await read(tx, record._id);
        if (current?.lease !== sessionId || current.leaseUntil <= now()) fail('打印准备已超时，请重新核对');
        printable(current);
        await tx.collection(EVENTS).add({ data: { _id: sessionId, action: 'plugin_session', shipmentId: record._id,
          operatorId: user.id, operation: input.operation, sfConfigProfile: record.sfConfigProfile, env: record.env,
          waybillNo: record.waybillNo, status: 'prepared', counted: false, expiresAt,
          retryOfRequestID: input.retryOfRequestID || '', retryUsed: false, createdAt: iso() } });
        await tx.collection(COLLECTION).doc(record._id).update({ data: { leaseUntil: expiresAt } });
      });
      return { ...data, requestID, sessionExpiresAt: expiresAt };
    } catch (error) {
      await transaction(db, async tx => {
        const current = await read(tx, record._id);
        if (current?.lease === sessionId) await tx.collection(COLLECTION).doc(record._id).update({ data: { lease: '', leaseUntil: 0 } });
      });
      throw error;
    }
  }
  async function recordResult(input, user) {
    if (typeof input.code !== 'number' || !Number.isInteger(input.code)) fail('插件回调 code 无效');
    return transaction(db, async tx => {
      const entry = await session(tx, input.requestID);
      if (entry.operatorId !== user.id || entry.shipmentId !== input.id || entry.operation !== input.operation) fail('无权记录该插件打印会话');
      if (entry.status !== 'prepared') return { status: entry.status, counted: entry.counted, duplicated: true };
      const current = await read(tx, entry.shipmentId);
      const valid = entry.expiresAt > now() && current?.lease === entry._id && current.status === 'applied'
        && current.waybillNo === entry.waybillNo;
      const counted = valid && entry.operation === 'print' && input.code === 1;
      const status = !valid ? 'expired' : counted ? 'succeeded'
        : entry.operation === 'preview' && [1, 15].includes(input.code) ? 'previewed' : 'failed';
      const message = clean(input.msg, 500).replace(/(accessToken|x-auth-token|authorization)["']?\s*[:=]\s*["']?[^"'\s,;}]+/gi, '$1=[REDACTED]');
      await tx.collection(EVENTS).doc(entry._id).update({ data: { status, counted, callbackCode: input.code,
        apiResultCode: clean(input.apiResultCode, 32), message, printerName: clean(input.printerName), completedAt: iso() } });
      if (current?.lease === entry._id) {
        await tx.collection(COLLECTION).doc(current._id).update({ data: { lease: '', leaseUntil: 0,
          ...(counted ? { pluginPrintCount: (current.pluginPrintCount || 0) + 1, lastPluginPrintAt: iso(), lastPluginPrintBy: user.id } : {}), updatedAt: iso() } });
      }
      return { status, counted, duplicated: false };
    });
  }
  return async (input, user) => {
    if (typeof input.id !== 'string' || !/^direct_[a-f0-9]{32}$/.test(input.id)) fail('直接寄件记录标识无效');
    if (input.action === 'pluginRecord') return recordResult(input, user);
    const record = await read(db, input.id); printable(record);
    if (input.action === 'pluginBootstrap') {
      const { partnerID, env, sfConfigProfile, pluginPrintEnabled } = await provider.pluginConfig(record);
      return { partnerID, env, sfConfigProfile, pluginPrintEnabled };
    }
    return prepare(input, user);
  };
}
module.exports = { createPluginService };
