const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { memory } = require('./memory.cjs');
function fixture(permissions = ['*']) {
  return memory({
    user_roles: { assigned: { _id: 'assigned', userId: 'user', roleId: 'role' } },
    roles: { role: { _id: 'role', actionPermissions: permissions } },
    system_counters: { orderSerialNumber: { _id: 'orderSerialNumber', value: 10 } },
    orders: { source: { _id: 'source', serialNumber: 1, customerName: '客户', salesChannel: 'aRrz', onlineOrderNumber: '123', orderAttribute: 'rental1', status: 'shipped', products: [{ brand: 'Apple', productName: 'iPhone', specification: '128G', quantity: 10 }] } },
  });
}
function endpoint(name, app, opts = {}) {
  const filename = path.resolve(__dirname, '../../cloud_functions', name, 'index.js');
  const realRequire = createRequire(filename), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    exports: module.exports, module, Buffer, process: { env: { HC_ORDER_ASSIST_TOKEN: 'test-token' } }, console: { log() {}, warn() {}, error() {} },
    require(id) {
      if (id === 'wx-server-sdk') return { init() {}, DYNAMIC_CURRENT_ENV: 'test', database: () => app.db, getWXContext: () => ({}) };
      if (id === './permissionAuth') return { getCurrentUser: async () => opts.anonymous ? null : ({ id: 'user' }) };
      if (id === './customer/orderIngestion') return { ...realRequire(id), createOrderIngestion: () => ({ prepareOrder: async order => order, recordPreparedLink: async () => {}, ingestOrder: async () => { if (opts.ingestFail) throw new Error('customer unavailable'); } }), stripLinkFields: data => ({ ...data }) };
      if (id === './customer/orderPermission') return { requireOrderPermission: async () => ({ id: 'user' }) };
      if (id === './customerSelection') return { applyCustomerSelection: async () => ({}) };
      return realRequire(id);
    },
  }, { filename });
  return module.exports.main;
}

module.exports = { fixture, endpoint };
