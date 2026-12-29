const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { readFileSync } = require('node:fs');
const { buildBuyoutOrder, getBuyoutContext } = require('./buyoutOrder');

const phone = { brand: '苹果', productName: '苹果7P', specification: '默认', paidRent: 19.2, paidPeriod: 2 };
const order = {
  sourceOrderNo: 'MEFIXTURE', sourceStatus: '待归还', salesChannel: 'yuntu', responsiblePerson: 'tester',
  customerName: '测试客户', sourceId: 'r1', goodsQuantity: 5, remaining: 5, mode: 'partial',
  quantity: 3, unitPrice: 10.01, paymentAccount: '测试收款', phones: [phone], buyoutRequestId: 'request-1',
};
const source = {
  _id: 'r1', serialNumber: 29, salesChannel: 'yuntu', onlineOrderNumber: order.sourceOrderNo, customerName: '测试客户',
  orderAttribute: 'rental1', orderType: 'newBusiness', products: [{ ...phone, quantity: 5 }],
};
const channels = new Set(['yuntu']);
const catalog = {
  brands: [{ brand: '苹果', enabled: true, products: [{ name: '苹果7P', specs: [{ name: '默认' }, { name: '黑色' }] }] }],
  people: [{ value: 'tester' }], accounts: [{ value: '测试收款' }],
};
function build(input = {}, rows = [source]) {
  const data = { ...order, ...input };
  return buildBuyoutOrder(data, getBuyoutContext(rows, data, channels), catalog, 30, 'now', '2026-01-01');
}

test('部分买断关联租赁1，虚拟单金额与多组已付租金分开保存', () => {
  const phones = [phone, { ...phone, specification: '黑色', paidRent: 0 }];
  const doc = build({ phones });
  assert.equal(doc.rental2TransferSourceOrderId, 'r1');
  assert.equal(doc.rental2TransferSourceSerialNumber, 29);
  assert.equal(doc.rental2TransferMode, 'partial');
  assert.equal(doc.orderAttribute, 'rental2');
  assert.equal(doc.status, 'noShip');
  assert.equal(doc.needsOutbound, false);
  assert.deepEqual(doc.products, [{ brand: '虚拟产品', productName: '部分转租赁2', specification: '默认', quantity: 3, unitPrice: 10.01, amount: 30.03 }]);
  assert.deepEqual(doc.paymentSplits, [{ account: '测试收款', amount: 30.03 }]);
  assert.deepEqual(JSON.parse(doc.transferItems), phones);
  assert.equal(doc.transferProductName, phone.productName);
  assert.equal(doc.paidRent, 19.2);
  assert.equal(doc.paidPeriod, 2);
});

test('已逾期可无原单录入，撤销记录不计，剩余全部买断后不能重复', () => {
  const partial = build({ sourceId: '', sourceStatus: '已逾期' }, []);
  assert.equal(partial.rental2TransferSourceOrderId, undefined);
  const full = build({ mode: 'full', quantity: 2, remaining: 2 }, [source, partial, { ...partial, cancellationState: 'cancelled' }]);
  assert.equal(full.products[0].productName, '全部转租赁2');
  assert.throws(() => build({}, [source, full]), /已全部/);
  assert.throws(() => build({}, [source, partial]), /已变化/);
});

test('拒绝错误原单、非法数量、金额、账户、非实体 SKU 与其他状态', () => {
  for (const invalid of [{ sourceId: '' }, { sourceId: 'other' }, { customerName: '其他' }, { mode: 'other' },
    { mode: 'full' }, { quantity: 5 }, { quantity: 1.5 }, { quantity: 0 }, { unitPrice: 0 },
    { unitPrice: 1.001 }, { paymentAccount: '错' }, { phones: [] }, { phones: [{ ...phone, paidRent: -1 }] },
    { phones: [{ ...phone, paidRent: null }] }, { phones: [{ ...phone, brand: '虚拟产品' }] },
    { phones: [{ ...phone, specification: '错误' }] }, { sourceStatus: '已完成' }]) {
    assert.throws(() => build(invalid), { name: 'Error' });
  }
});

test('通过云函数入口核对预览、提交、重试与过期余量校验', async () => {
  const rows = {
    orders: [{ ...source, customerId: 'test-customer' }], system_counters: [{ _id: 'orderSerialNumber', value: 29 }],
    customers: [{ _id: 'test-customer', status: 'active' }], customer_operation_audits: [], system_config: [],
    product_models: catalog.brands, dict_items: [
      { groupCode: 'salesperson', value: 'tester', enabled: true },
      { groupCode: 'payment_account', value: '测试收款', enabled: true },
    ],
  };
  const db = {
    serverDate: () => 'now',
    startTransaction: async () => ({ ...db, commit: async () => {}, rollback: async () => {} }),
    collection: key => ({
      where(condition) {
        return {
          limit() { return this; }, orderBy() { return this; },
          get: async () => ({ data: rows[key].filter(row => Object.entries(condition).every(([k, v]) => row[k] === v)) }),
        };
      },
      doc(id) {
        const row = rows[key]?.find(r => r._id === id);
        return {
          get: async () => ({ data: row }),
          update: async ({ data }) => Object.assign(row, data),
          set: async ({ data }) => rows[key].push({ _id: id, ...data }),
        };
      },
      add: async ({ data }) => { rows[key].push(data); return { _id: data._id }; },
    }),
  };
  const file = require.resolve('./index.js');
  const localRequire = createRequire(file);
  const api = {};
  const load = name => name === 'wx-server-sdk' ? { init() {}, database: () => db } : localRequire(name);
  const { compileFunction } = require('node:vm');
  compileFunction(readFileSync(file, 'utf8'), ['require', 'exports', 'process'])(load, api, { env: { HC_ORDER_ASSIST_TOKEN: 'fixture' } });
  const call = async (action, input = order) => JSON.parse((await api.main({
    apiToken: 'fixture', source: 'zanchenzu', action, order: input,
  })).body);
  const preview = await call('getBuyoutContext');
  assert.equal(preview.data.sources[0].id, 'r1');
  assert.equal(rows.orders.length, 1);
  const created = await call('createBuyoutOrder');
  assert.equal(created.code, 'CREATED', created.message);
  assert.equal(created.data.serialNumber, 30);
  assert.equal(rows.orders[1].rental2TransferSourceOrderId, 'r1');
  assert.equal(rows.orders[1].customerId, 'test-customer');
  assert.equal(rows.orders[1].customerLinkMethod, 'inherited');
  assert.equal((await call('createBuyoutOrder')).code, 'DUPLICATED');
  assert.equal((await call('createBuyoutOrder', { ...order, unitPrice: 40 })).code, 'INVALID_BUYOUT');
  assert.equal((await call('createBuyoutOrder', { ...order, buyoutRequestId: 'request-2' })).code, 'INVALID_BUYOUT');
  assert.equal(rows.orders.length, 2);
  assert.equal((await call('getBuyoutContext')).data.remaining, 2);
});
