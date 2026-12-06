// Read-only reconciliation of order, outbound and carrier references.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { owners } = require('../cloud_functions/manageOrderCancellation/cancellation');
const fields = {
  orders: ['outboundRecordId', 'linkedOutboundId', 'linkedOutboundNumber', 'sfExpressOrderRecordId'],
  outbound_records: ['orderIds', 'linkedOrderId', 'orderId', 'orderLines.orderId', 'outboundNumber', 'source', 'sfExpressOrderRecordId'],
  sf_express_orders: ['sourceOrderId', 'linkedOrderIds', 'linkedOutboundIds', 'status', 'waybillNo', 'isCurrent'],
};
function readLive(env) {
  const data = {};
  for (const [name, keys] of Object.entries(fields)) {
    const rows = [];
    let cursor = '';
    for (;;) {
      const find = { find: name, filter: cursor ? { _id: { $gt: cursor } } : {}, sort: { _id: 1 }, limit: 100,
        projection: Object.fromEntries(['_id', ...keys].map(key => [key, 1])) };
      const command = [{ TableName: name, CommandType: 'QUERY', Command: JSON.stringify(find) }];
      const stdout = execFileSync('cloudbase', ['-e', env, 'db', 'nosql', 'execute', '--command', JSON.stringify(command), '--json'], { encoding: 'utf8' });
      const result = JSON.parse(stdout.slice(stdout.search(/^\s*\{/m)));
      const page = result.data?.results?.[0];
      if (result.error || !Array.isArray(page)) throw new Error('无法读取 ' + name);
      rows.push(...page);
      if (page.length < 100) break;
      const next = page.at(-1)._id;
      if (typeof next !== 'string' || next <= cursor) throw new Error('巡检游标异常');
      cursor = next;
    }
    data[name] = rows;
  }
  return data;
}
function audit(data) {
  const index = name => {
    if (!Array.isArray(data[name])) throw new Error('缺少完整集合 ' + name);
    return new Map(data[name].map(row => [row._id, row]));
  };
  const orders = index('orders'), outs = index('outbound_records'), shipments = index('sf_express_orders');
  const findings = [];
  const report = (reason, ids) => findings.push({ reason, ...ids });
  for (const order of orders.values()) {
    const refs = [...new Set([order.outboundRecordId, order.linkedOutboundId].filter(Boolean))];
    if (refs.length > 1 || (!refs.length && order.linkedOutboundNumber)) report('订单出库指针不一致', { orderId: order._id, outboundIds: refs });
    for (const ref of refs) {
      const out = outs.get(ref);
      if (!out || !owners(out).includes(order._id) || (order.linkedOutboundNumber && order.linkedOutboundNumber !== out.outboundNumber)) report('出库单缺失或反向关联不符', { orderId: order._id, outboundId: ref });
    }
    if (order.sfExpressOrderRecordId) {
      const sf = shipments.get(order.sfExpressOrderRecordId);
      if (!sf || ![sf.sourceOrderId, ...(sf.linkedOrderIds || [])].includes(order._id)) report('订单的顺丰关联异常', { orderId: order._id, sfId: order.sfExpressOrderRecordId });
    }
  }
  for (const out of outs.values()) {
    const ids = owners(out);
    if (out.source === 'order' && !ids.length) report('出库单缺少来源订单', { outboundId: out._id });
    for (const id of ids) {
      const order = orders.get(id);
      if (!order || ![order.outboundRecordId, order.linkedOutboundId].includes(out._id)) report('原订单缺失或出库关联矛盾', { outboundId: out._id, orderId: id });
    }
    if (out.sfExpressOrderRecordId && !shipments.has(out.sfExpressOrderRecordId)) report('出库单引用的顺丰记录缺失', { outboundId: out._id, sfId: out.sfExpressOrderRecordId });
  }
  for (const sf of shipments.values()) {
    if (sf.status === 'cancelled') continue;
    if (!sf.sourceOrderId || !orders.has(sf.sourceOrderId)) report('有效或待核实运单缺少原订单', { sfId: sf._id, orderId: sf.sourceOrderId || '', waybillNo: sf.waybillNo || '' });
    for (const id of sf.linkedOrderIds || []) {
      const order = orders.get(id);
      if (!order || (sf.isCurrent && order.sfExpressOrderRecordId !== sf._id)) report('顺丰关联订单缺失或矛盾', { sfId: sf._id, orderId: id });
    }
    for (const id of sf.linkedOutboundIds || []) {
      const out = outs.get(id);
      if (!out || (sf.isCurrent && out.sfExpressOrderRecordId !== sf._id)) report('顺丰关联出库单缺失或矛盾', { sfId: sf._id, outboundId: id });
    }
  }
  return { scanned: { orders: orders.size, outbounds: outs.size, shipments: shipments.size }, findings };
}
if (require.main === module) {
  const [mode, value, ...extra] = process.argv.slice(2);
  if (!['--env', '--input'].includes(mode) || !value || extra.length) throw new Error('请指定 --env 环境 ID 或 --input 本地 JSON');
  const data = mode === '--env' ? readLive(value) : JSON.parse(fs.readFileSync(value, 'utf8'));
  console.log(JSON.stringify(audit(data), null, 2));
}
module.exports = { audit };
