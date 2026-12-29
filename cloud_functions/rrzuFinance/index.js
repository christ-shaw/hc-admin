'use strict';
const sdk = require('@cloudbase/node-sdk');
const { adapter } = require('./storage');
const { config, authorize, manage } = require('./report');
const { runTimer } = require('./worker');

const messages = {
  RANGE: '日期范围或页码无效',
  STALE: '数据已更新，请刷新汇总',
  DENIED: '未授权或不支持此操作',
  DISABLED: '人人租财务尚未启用',
};
exports.main = async (event) => {
  try {
    const scopes = config(process.env);
    const app = sdk.init({ env: process.env.SCF_NAMESPACE });
    const db = app.database(),
      store = adapter(db);
    // Trusted SCF runtime marker only. Web callers cannot dispatch a worker.
    if (process.env.TRIGGER_SRC === 'timer') {
      if (event?.Type !== 'Timer' || event.TriggerName !== 'rrzuFinancePending') throw Error('trigger');
      return { success: true, processed: await runTimer(store, scopes) };
    }
    const allowed = await authorize(db, app.auth().getUserInfo(), scopes);
    return { success: true, data: await manage(store, allowed, event) };
  } catch (e) {
    return { success: false, errMsg: messages[e.reason] || '人人租财务暂不可用，请稍后重试' };
  }
};
