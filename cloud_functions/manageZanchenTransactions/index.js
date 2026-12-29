const cloud = require('wx-server-sdk');
const sdk = require('@cloudbase/node-sdk');
const { storage } = require('./financeBinding');
const { authorize, manage } = require('./management');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const auth = (sdk.default || sdk).init({ env: process.env.TCB_ENV || process.env.SCF_NAMESPACE }).auth();

exports.main = async event => {
  try {
    const scopes = JSON.parse(process.env.ZANCHEN_REPORT_SCOPES || '[]');
    const user = await authorize(db, auth.getUserInfo(), scopes);
    return await manage(event, user, storage(db));
  } catch {
    return { success: false, errMsg: '租金收支暂不可用，请检查云端配置' };
  }
};
