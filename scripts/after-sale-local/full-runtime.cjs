const { fixture, endpoint } = require('./runtime.cjs');
const clone = value => structuredClone(value);
async function createFullRuntime() {
  const app = fixture();
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  app.db.serverDate = () => new Date().toISOString();
  const base = { ...app.tables.orders.source, date: today, orderSource: 'new', orderType: 'newBusiness', salesperson: '本地测试销售', channelCategory: 'platform',
    needsOutbound: true, customerRemark: '本地测试数据，用于原单退货登记与分批核对', consignee: '本地测试客户', consigneePhone: '13800000000', consigneeAddress: '本地模拟地址', shippingFee: 'prepaid',
    products: [{ brand: '苹果', productName: 'iPhone 15', specification: '128G', quantity: 10, unitPrice: 2000, amount: 20000 }],
    createTime: new Date().toISOString(), returnStatus: '', returnTrackingNumbers: '', attachments: [], customerName: '本地测试客户A', trackingNumber: 'LOCAL-SHIPPED-001' };
  app.tables.orders = {
    source: { ...base, _id: 'source', serialNumber: 1, onlineOrderNumber: 'LOCAL-001' },
    source2: { ...base, _id: 'source2', serialNumber: 2, onlineOrderNumber: 'LOCAL-002', orderAttribute: 'rental2', customerName: '本地测试客户B', trackingNumber: 'LOCAL-SHIPPED-002' },
  };
  app.tables.inbound_records = Object.fromEntries([2, 1, 1].map((quantity, index) => {
    const id = 'return-inbound-' + index;
    return [id, { _id: id, customerName: app.tables.orders.source2.customerName, inboundDate: today,
      trackingNumber: 'LOCAL-RETURN-00' + (index + 1), phoneModels: [{ model: index === 2 ? '苹果 / iPhone 15 / 256G' : '苹果 / iPhone 15 / 128G', quantity }] }];
  }));
  app.tables.outbound_records = {};
  for (const order of Object.values(app.tables.orders)) {
    const id = `original-${order._id}`;
    order.outboundRecordId = id;
    app.tables.outbound_records[id] = { _id: id, source: 'order', orderIds: [order._id], outboundStatus: 'completed',
      customerName: order.customerName, outboundDate: today, completedAt: new Date().toISOString(), createTime: new Date().toISOString(),
      completedBy: '本地测试仓库', trackingNumber: order.trackingNumber, phoneModels: [{ model: '苹果 / iPhone 15 / 128G', quantity: 10 }] };
  }
  app.tables.roles.role.pagePermissions = ['/orders'];
  const names = ['manageOrderCancellation', 'manageAfterSaleOrders', 'saveOrders', 'updateOrder', 'deleteOrder', 'updateRecord', 'deleteInboundRecord', 'deleteOutboundRecord', 'generateOutboundFromOrders', 'completeOutbound', 'importOrderFromAssist'];
  const handlers = Object.fromEntries(names.map(name => [name, endpoint(name, app)]));
  const queryRecords = endpoint('queryRecords', app);
  const queryOrders = endpoint('queryOrders', app);
  const pages = ['/', '/orders', '/inbound', '/outbound', '/inventory', '/stats', '/logs', '/models', '/customers', '/sf-express', '/purchases', '/invoices', '/companies', '/settings'];
  function paginate(rows, data) {
    const offset = Math.max(0, Number(data.cursor) || 0), limit = Math.min(1000, Math.max(1, Number(data.limit) || 20));
    const result = rows.slice(offset, offset + limit), hasMore = offset + result.length < rows.length;
    return { success: true, data: clone(result), total: rows.length, hasMore, cursor: hasMore ? String(offset + result.length) : null };
  }
  function records(data) {
    const inbound = data.type === 'inbound', dateField = inbound ? 'inboundDate' : 'outboundDate';
    let rows = Object.values(app.tables[inbound ? 'inbound_records' : 'outbound_records'] || {});
    rows = rows.filter(row => (!data.recordId || row._id === data.recordId) && (!data.customerName || row.customerName.includes(data.customerName))
      && (!data.trackingNumber || (row.trackingNumber || '').includes(data.trackingNumber))
      && (!data.outboundStatus || row.outboundStatus === data.outboundStatus)
      && (!data.startDate || row[dateField] >= data.startDate) && (!data.endDate || row[dateField] <= data.endDate));
    return paginate(rows.reverse(), data);
  }
  async function invoke(name, payload = {}) {
    const data = payload.data || payload;
    if (handlers[name]) return handlers[name]({ ...payload, data });
    if (name === 'getUserRole') return { success: true, initialized: true, status: 'ready', data: { roleId: 'role', roleName: '本地测试管理员', roleCode: 'local', pagePermissions: pages, actionPermissions: ['*'] } };
    if (name === 'getDictionaries') return { success: true, groups: [], data: {} };
    if (name === 'manageProductModels' && data.action === 'getProductTree') {
      return {
        success: true,
        data: [
          {
            brand: '苹果',
            enabled: true,
            products: [
              { name: 'iPhone 15', enabled: true, specs: [{ name: '128G', enabled: true }, { name: '256G', enabled: true }] },
              { name: 'iPhone 16 Pro', enabled: true, specs: [{ name: '256G', enabled: true }, { name: '512G', enabled: true }] },
            ],
          },
          {
            brand: '华为',
            enabled: true,
            products: [
              { name: 'Mate 60', enabled: true, specs: [{ name: '256G', enabled: true }, { name: '512G', enabled: true }] },
            ],
          },
        ],
      };
    }
    if (name === 'queryOrders') {
      if (data.outboundRecordId) return queryOrders({ data });
      let rows = Object.values(app.tables.orders);
      if (!data.orderId && data.cancellationState !== 'all') {
        rows = rows.filter(row => ['cancelled', 'cancelling'].includes(data.cancellationState)
          ? row.cancellationState === data.cancellationState : row.cancellationState !== 'cancelled');
      }
      if (data.action === 'dynamicMessages') {
        const pending = rows.filter(row => row.returnStatus === 'notReturned' && !row.afterSaleCaseId && row.importSource !== 'manual-after-sale');
        return { success: true, data: { unreturned: { total: pending.length, orders: clone(pending) }, unreceived: { total: 0, orders: [] } } };
      }
      const allOrders = Object.values(app.tables.orders);
      rows = rows.filter(row => (!data.orderId || row._id === data.orderId) && (!data.serialNumber || row.serialNumber === Number(data.serialNumber))
        && (!data.customerName || row.customerName.includes(data.customerName)) && (!data.onlineOrderNumber || (row.onlineOrderNumber || '').includes(data.onlineOrderNumber))
        && (!data.startDate || row.date >= data.startDate) && (!data.endDate || row.date <= data.endDate)
        && ['orderAttribute', 'orderType', 'orderSource', 'status', 'returnStatus', 'salesChannel', 'salesperson', 'outboundRecordId'].every(key => !data[key] || row[key] === data[key]));
      const enriched = rows.sort((a, b) => b.serialNumber - a.serialNumber).map(row => {
        if (!['rental2', '租赁2'].includes(row.orderAttribute) || !['newBusiness', '新增业务', '新业务'].includes(row.orderType) || row.afterSaleSourceOrderId) return row;
        const childIds = allOrders.filter(item => item.afterSaleSourceOrderId === row._id).map(item => item._id);
        return childIds.length ? { ...row, afterSaleReshipOrderIds: Array.from(new Set([...(row.afterSaleReshipOrderIds || []), ...childIds])) } : row;
      });
      return paginate(enriched, data);
    }
    if (name === 'queryRecords') return data.action === 'customerReconciliation' ? queryRecords({ data }) : records(data);
    if (name === 'getAndIncrementCounter') {
      const counter = app.tables.system_counters.orderSerialNumber; counter.value++;
      return { success: true, value: counter.value, data: { value: counter.value } };
    }
    if (name === 'queryRecordHistory') return { success: true, data: [] };
    if (name === 'saveOperationLog') { const result = await app.db.collection('operation_logs').add({ data }); return { success: true, _id: result._id }; }
    if (name === 'queryOperationLogs') return paginate(Object.values(app.tables.operation_logs || {}), data);
    if (name === 'manageAnnouncements' && ['list', 'listActive', 'getActive', 'getLatest'].includes(data.action)) return { success: true, data: [], records: [] };
    // Unimplemented integrations fail explicitly; never fall through to a production API.
    return { success: false, code: 'LOCAL_UNSUPPORTED', errMsg: `本地售后联调暂未接入 ${name}，不会调用生产服务` };
  }
  return { invoke, app };
}
module.exports = { createFullRuntime };
