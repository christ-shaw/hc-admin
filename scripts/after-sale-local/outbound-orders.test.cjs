const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, endpoint } = require('./runtime.cjs');

function setup() {
  const app = fixture();
  const records = [
    { _id: 'a', outboundRecordId: 'out', status: 'shipped' },
    { _id: 'b', linkedOutboundId: 'out', status: 'shipped' },
    { _id: 'c', linkedOutboundNumber: 'legacy-no' },
    { _id: 'd' }, { _id: 'e' }, { _id: 'f' },
    { _id: 'g', cancellationState: 'cancelled' },
    { _id: 'other', outboundRecordId: 'another', customerName: '同名', trackingNumber: 'shared' },
  ];
  app.tables.orders = Object.fromEntries(records.map(row => [row._id, row]));
  app.tables.outbound_records = {
    out: { _id: 'out', outboundNumber: 'legacy-no', orderIds: ['a', 'd', ' d ', ''],
      orderLines: [null, { orderId: 'e' }, { orderId: 'd' }], linkedOrderId: 'f', orderId: 'g',
      customerName: '同名', trackingNumber: 'shared' },
    empty: { _id: 'empty', trackingNumber: 'shared', customerName: '同名', orderLines: [{}] },
  };
  const main = endpoint('queryOrders', app);
  return data => main({data: {outboundRecordId: 'out', cancellationState: 'all', ...data}});
}

test('按出库单双向反查，兼容历史字段、合并单与撤销记录，分页无重复', async () => {
  const query = setup();
  const first = await query({limit: 3});
  assert.equal(first.total, 7);
  assert.equal(first.hasMore, true);
  const rest = await query({cursor:first.cursor});
  assert.equal(rest.hasMore, false);
  assert.deepEqual([...first.data, ...rest.data].map(r => r._id).sort(), ['a','b','c','d','e','f','g']);
});

test('额外筛选仍有效，收件人同名或运单共用不建立关联', async () => {
  const query = setup();
  assert.equal((await query({status: 'shipped'})).total, 2);
  assert.equal((await query({cancellationState:'current'})).total, 6);
  assert.equal((await query({cancellationState:'cancelled'})).total, 1);
  assert.equal((await query({outboundRecordId:'empty'})).total, 0);
  assert.equal((await query({outboundRecordId:'  '})).success, false);
  assert.equal((await query({outboundRecordId:undefined})).total, 8);
});
