'use strict';
const crypto = require('node:crypto');
const sfProfile = require('./sfProfile');
const senderConfig = require('./senderConfig');
const parse = value => typeof value === 'string' ? JSON.parse(value) : (value || {});
function parseResult(result, action) {
  if (result.apiResultCode !== 'A1000') return { success: false, authFailed: result.apiResultCode === 'A1011', errMsg: result.apiErrorMsg || '顺丰平台请求未成功' };
  const data = parse(result.apiResultData), msg = parse(data.msgData);
  const errorCode = String(data.errorCode || '');
  if (![true, 'true'].includes(data.success) || errorCode !== 'S0000') {
    return { success: false, rejected: ['create', 'cancel'].includes(action) && !!errorCode && !['8016', 'S0000'].includes(errorCode) && !/重复|duplicate|已存在|客户订单号/i.test(data.errorMsg || data.errorMessage || ''),
      errMsg: data.errorMsg || data.errorMessage || `顺丰业务请求未成功：${errorCode}` };
  }
  if (action === 'cancel') return String(msg.resStatus || '2') === '2'
    ? { success: true } : { success: false, rejected: true, errMsg: '顺丰未确认取消成功' };
  const list = Array.isArray(msg.waybillNoInfoList) ? msg.waybillNoInfoList : [];
  const waybillNo = String(list.find(item => Number(item.waybillType) === 1)?.waybillNo || list[0]?.waybillNo || '').trim();
  return waybillNo ? { success: true, waybillNo } : { success: false, errMsg: '顺丰未返回运单号，请查询结果' };
}
function createProvider({ db, cloud, fetch: network = globalThis.fetch }) {
  const fetch = (url, options) => network(url, { ...options, signal: AbortSignal.timeout(20000) });
  const pdf = require('./pdfTransport')({ db, cloud, fetch });
  const value = name => String(sfProfile.envValue(name) || '').trim();
  function config(env) {
    const prefix = env === 'production' ? 'SF_PROD_' : 'SF_SANDBOX_';
    const partnerID = value(prefix + 'CLIENT_CODE');
    if (!partnerID) throw new Error('当前账号尚未配置顺丰 CLIENT_CODE');
    return { env, partnerID, monthlyCard: value(prefix + 'MONTHLY_CARD'),
      serviceUrl: value(prefix + 'SERVICE_URL') || (env === 'production' ? 'https://bspgw.sf-express.com/std/service' : 'https://sfapi-sbox.sf-express.com/std/service'),
      expressTypeId: Number(value('SF_EXPRESS_TYPE_ID') || 2) };
  }
  async function options() {
    const route = await sfProfile.selectRoute(db, 'active', {});
    return sfProfile.context.run(route, async () => {
      const cfg = config(route.env);
      const stored = await senderConfig.read(db, route.sfConfigProfile, route.env);
      let senderMap = stored.senderMap;
      if (!stored.initialized) {
        const prefix = route.env === 'production' ? 'SF_PROD_SENDER_' : 'SF_SANDBOX_SENDER_';
        const encoded = value(prefix + 'MAP_BASE64'), raw = value(prefix + 'MAP');
        senderMap = senderConfig.normalizeMap(encoded || raw ? JSON.parse(encoded ? Buffer.from(encoded, 'base64').toString('utf8') : raw) : {
          default: Object.fromEntries(['contact', 'tel', 'company', 'province', 'city', 'county', 'address'].map(field => [field, value(prefix + field.toUpperCase())])),
        });
      }
      return { ...route, label: sfProfile.LABELS[route.sfConfigProfile], senderMap, prepaidEnabled: !!cfg.monthlyCard, expressTypeId: cfg.expressTypeId };
    });
  }
  async function request(record, action) {
    return sfProfile.context.run(sfProfile.storedRoute(record), async () => {
      const cfg = config(record.env);
      let body;
      if (action === 'create') {
        const p = record.parcel;
        if (p.payMethod === 'prepaid' && !cfg.monthlyCard) throw new Error('寄付月结尚未配置月结卡号');
        const { sender, receiver } = record;
        body = { language: 'zh-CN', orderId: record.sfOrderId, parcelQty: 1, expressTypeId: record.expressTypeId,
          cargoDetails: [{ name: p.cargoName, count: p.cargoCount }],
          contactInfoList: [{ ...sender, contactType: 1 }, { ...receiver, country: 'CN', contactType: 2 }],
          payMethod: p.payMethod === 'prepaid' ? 1 : 2, remark: p.remark.slice(0, 100),
          ...(p.weight ? { totalWeight: p.weight } : {}), ...(p.payMethod === 'prepaid' ? { monthlyCard: cfg.monthlyCard } : {}) };
      } else if (action === 'query') body = { language: 'zh-CN', orderId: record.sfOrderId, searchType: '1' };
      else if (action === 'cancel') body = { language: 'zh-CN', orderId: record.sfOrderId, dealType: 2,
        waybillNoInfoList: [{ waybillType: 1, waybillNo: record.waybillNo }] };
      else throw new Error('不支持的顺丰动作');
      const serviceCode = { create: 'EXP_RECE_CREATE_ORDER', query: 'EXP_RECE_SEARCH_ORDER_RESP', cancel: 'EXP_RECE_UPDATE_ORDER' }[action];
      const requestID = crypto.randomUUID();
      for (let attempt = 0; attempt < 2; attempt++) {
        const accessToken = await pdf.getAccessToken(cfg, attempt === 1);
        const response = await fetch(cfg.serviceUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: new URLSearchParams({ partnerID: cfg.partnerID, requestID, serviceCode, timestamp: String(Date.now()), accessToken, msgData: JSON.stringify(body) }) });
        if (!response.ok) throw new Error(`顺丰请求 HTTP ${response.status}，请查询结果`);
        const result = parseResult(JSON.parse(await response.text()), action);
        if (!result.authFailed || attempt === 1) return result;
      }
    });
  }
  async function print(record) {
    return sfProfile.context.run(sfProfile.storedRoute(record), async () => {
      const config = pdf.getSfConfig(record.env);
      const result = await pdf.requestPrintFile({ config, requestID: crypto.randomUUID(), waybillNo: record.waybillNo, remark: record.parcel.remark.slice(0, 100) });
      if (!result.success) throw new Error(result.errMsg);
      const bytes = await pdf.downloadPdf(result.fileUrl, result.fileToken, config.maxFileBytes);
      return { fileName: pdf.buildFileName(record.waybillNo), mimeType: 'application/pdf', pdfBase64: bytes.toString('base64') };
    });
  }
  async function pluginConfig(record) {
    return sfProfile.context.run(sfProfile.storedRoute(record), async () => {
      const settings = (await db.collection('system_config').doc('sf_express').get()).data || {};
      const cfg = config(record.env);
      const prefix = record.env === 'production' ? 'SF_PROD_' : 'SF_SANDBOX_';
      return { sfConfigProfile: record.sfConfigProfile, env: record.env, partnerID: cfg.partnerID,
        pluginPrintEnabled: sfProfile.pluginFlags(settings, record.sfConfigProfile)[record.env] === true,
        templateCode: value(prefix + 'PRINT_TEMPLATE_CODE'), customTemplateCode: value(prefix + 'CUSTOM_TEMPLATE_CODE') };
    });
  }
  async function pluginPrepare(record, forceRefresh) {
    const cfg = await pluginConfig(record);
    if (!cfg.pluginPrintEnabled) throw new Error('该运单所属账号和环境未开启顺丰插件打印');
    if (!cfg.templateCode) throw new Error('该运单所属账号未配置顺丰打印模板');
    return sfProfile.context.run(sfProfile.storedRoute(record), async () => {
      const response = await cloud.callFunction({ name: 'getSfAccessToken', data: {
        forceRefresh: !!forceRefresh, sfEnv: record.env, sfConfigProfile: record.sfConfigProfile,
      } });
      if (!response.result?.success) throw new Error('获取顺丰打印凭证失败');
      const token = (await db.collection('sf_tokens').doc(sfProfile.tokenId(record.env)).get()).data;
      if (!token?.accessToken || Number(token.expiresAt) <= Date.now() + 30000) throw new Error('顺丰打印凭证已过期');
      return { ...cfg, accessToken: token.accessToken, expiresAt: Number(token.expiresAt), version: '2.0',
        documents: [pdf.buildPrintDocument(record.waybillNo, record.parcel.remark.slice(0, 100))] };
    });
  }
  return { options, request, print, pluginConfig, pluginPrepare };
}
module.exports = { createProvider, parseResult };
