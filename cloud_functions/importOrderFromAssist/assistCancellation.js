// CloudBase authenticates the user's bearer and manageOrderCancellation checks the HC role.
const https = require('https');

function invokeCancellation(token, data) {
  const env = process.env.TCB_ENV || process.env.SCF_NAMESPACE;
  if (!env || !/^[a-z0-9-]+$/.test(env)) throw new Error('缺少云环境配置');
  const body = JSON.stringify({ data });
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: env + '.api.tcloudbasegateway.com',
      path: '/v1/functions/manageOrderCancellation',
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve({ success: false, errMsg:
          res.statusCode === 401 ? '插件登录已过期，请重新登录' :
          res.statusCode === 403 ? '云服务拒绝了本次请求，请核对插件账号权限' : '撤销服务暂时不可用，请重新核对' });
        try { resolve(JSON.parse(text)); } catch (error) { reject(error); }
      });
    });
    req.setTimeout(18000, () => req.destroy(new Error('撤销服务读取超时')));
    req.on('error', reject);
    req.end(body);
  });
}

async function requestCancellation(order, input, bearer, invoke = invokeCancellation) {
  if (!bearer || bearer.length > 16384 || /\s/.test(bearer)) return { success: false, errMsg: '请先登录插件 HC 账号' };
  const action = input?.action;
  let data;
  if (action === 'getOrderCancellation' && order.cancellationTaskId && input.taskId === order.cancellationTaskId) {
    data = { action, taskId: order.cancellationTaskId };
  } else if (action === 'previewOrderCancellation' && input.orderId === order._id) {
    data = { action, orderId: order._id };
  } else if (action === 'cancelOrder' && input.orderId === order._id) {
    data = { action, orderId: order._id, reason: input.reason, requestId: input.requestId, previewVersion: input.previewVersion };
  } else {
    return { success: false, errMsg: '订单状态已变化，请重新核对' };
  }
  const result = await invoke(bearer, data);
  if (!result?.success) return { success: false, errMsg: result?.errMsg || '无法读取撤销结果，请重新核对' };
  if (result.preview) {
    const { allowed, reasons, previewVersion, quantity, outboundIds } = result.preview;
    return { success: true, preview: { allowed, reasons, previewVersion, quantity, outboundCount: outboundIds.length } };
  }
  const { stage, reason, operatorName, completedAt, outboundIds } = result.task;
  return { success: true, task: { stage, reason, operatorName, completedAt, outboundCount: outboundIds.length } };
}

module.exports = { requestCancellation };
