const assert = require('node:assert/strict');
const test = require('node:test');
const { fixture, endpoint } = require('./runtime.cjs');

const model = '苹果 / iPhone 15 / 128G';
const date = '2026-12-03';
const phones = quantity => [{ model, quantity }];
const product = quantity => ({ brand: '苹果', productName: 'iPhone 15', specification: '128G', quantity });

function setup(permissions) {
  const app = fixture(permissions);
  app.tables.orders = {};
  const call = endpoint('queryRecords', app);
  const put = (table, id, data) => {
    (app.tables[table] ||= {})[id] = { _id: id, ...data };
  };
  return { app, put,
    order: (id, name, fields = {}) => put('orders', id, { customerName: name, ...fields }),
    outbound: (id, fields) => put('outbound_records', id, { outboundDate: date, phoneModels: phones(8), customerName: '代收人', ...fields }),
    inbound: (id, name, quantity, fields = {}) => put('inbound_records', id, { inboundDate: date, customerName: name, phoneModels: phones(quantity), ...fields }),
    report: (fields = {}) => call({ data: { action: 'customerReconciliation', customerName: '张三', ...fields } }),
  };
}

test('按订单找实出，合单去重，改入库姓名后重算；旧明细提示重新生成', async () => {
  const s = setup();
  s.order('a', '张三', { outboundRecordId: 'x', onlineOrderNumber: 'T001' });
  s.order('b', '张三', { outboundRecordId: 'x', onlineOrderNumber: 'T002' });
  s.outbound('x', { orderIds: ['a', 'b'], outboundStatus: 'completed' });
  s.outbound('p', { orderIds: ['a'], outboundStatus: 'pending' });
  s.outbound('c', { orderId: 'a', outboundStatus: 'cancelled' });
  s.outbound('manual', { customerName: '张三' });
  s.inbound('in', '张三', 3);
  s.inbound('rename', '代寄人', 1);
  s.inbound('similar', '张三丰', 100);
  const sheet = await s.report();
  assert.equal(sheet.success, true, sheet.errMsg);
  const row = sheet.rows[0];
  assert.deepEqual([row.inbound, row.outbound, row.difference], [3, 8, 5]);
  const drill = { view: 'outbound', modelKey: row.key, version: sheet.version };
  const items = await s.report(drill);
  assert.equal(items.total, 1);
  assert.deepEqual(items.details[0].orderNumbers, ['T001', 'T002']);
  assert.equal(items.details[0].quantity, 8);
  const edit = await endpoint('updateRecord', s.app)({ data: { type: 'inbound', recordId: 'rename', updateData: { customerName: '张三' } } });
  assert.equal(edit.success, true, edit.errMsg);
  assert.match((await s.report(drill)).errMsg, /重新生成/);
  assert.equal((await s.report()).rows[0].difference, 4);
});

test('不同下单人合单按核平的快照拆分；快照不平或仅有外部关联转待核对', async () => {
  const s = setup();
  s.order('a', '张三', { linkedOutboundId: 'hidden' });
  s.order('b', '李四', { outboundRecordId: 'hidden' });
  const lines = [{ orderId: 'a', products: [product(3)] }, { orderId: 'b', products: [product(5)] }];
  s.outbound('shared', { orderLines: lines });
  s.outbound('bad', { orderIds: ['a', 'b'], orderLines: lines, phoneModels: phones(7) });
  s.outbound('hidden', {});
  s.outbound('lost', { orderIds: ['a', 'missing'] });
  const sheet = await s.report();
  assert.equal(sheet.rows[0].outbound, 3);
  assert.equal((await s.report({ customerName: '李四' })).rows[0].outbound, 5);
  assert.equal(sheet.issues, 3);
  const details = await s.report({ view: 'issues', version: sheet.version });
  assert.deepEqual(details.details.map(d => d.id), ['bad', 'hidden', 'lost']);
});

test('兼容旧单号、旧订单链接和单边型号；日期按单据筛选', async () => {
  const s = setup();
  s.order('a', '张三', { linkedOutboundNumber: 'CK-001', date: '2020-01-01' });
  s.outbound('number-only', { outboundNumber: 'CK-001' });
  s.outbound('legacy', { linkedOrderId: 'a', phoneModels: [{ name: '型号B', quantity: '2' }] });
  s.inbound('prior', '张三', 4, { inboundDate: '2026/12/2' });
  s.inbound('extra', '张三', 1, { phoneModels: [{ model: '型号C', quantity: 1 }] });
  const result = await s.report({ startDate: date, endDate: date });
  assert.deepEqual(result.rows.map(r => r.difference), [8, 2, -1]);
});

test('完整读取多页，型号明细分页加总与汇总一致', async () => {
  const s = setup();
  for (let i = 0; i < 123; i++) {
    const id = String(i).padStart(3, '0');
    s.order(id, '张三');
    s.outbound('out-' + id, { orderIds: [id], phoneModels: phones(1) });
    s.inbound('in-' + id, '张三', 1);
  }
  const result = await s.report();
  assert.equal(result.rows[0].inbound, 123);
  assert.equal(result.rows[0].outbound, 123);
  const ids = [];
  for (const offset of [0, 50, 100]) {
    const page = await s.report({ version: result.version, modelKey: result.rows[0].key, view: 'inbound', offset });
    assert.equal(page.total, 123);
    ids.push(...page.details.map(d => d.id));
  }
  assert.equal(new Set(ids).size, 123);
});

test('核对需要读取订单及两侧单据的权限', async () => {
  for (const missing of ['orders:read', 'outbound:read', 'inbound:read']) {
    const s = setup(['orders:read', 'outbound:read', 'inbound:read'].filter(p => p !== missing));
    assert.equal((await s.report()).code, 'PERMISSION_DENIED');
  }
});

test('手工映射优先于原姓名，支持搜索、批量确认和撤销，保持原单姓名', async () => {
  const s = setup();
  s.order('o', '张三');
  s.inbound('i1', '李四', 3, { trackingNumber: 'SF001' });
  s.inbound('i2', '李四', 2, { trackingNumber: 'SF002' });
  s.inbound('auto', '张三', 1);
  const search = await s.report({ mappingAction: 'search', keyword: 'sf00' });
  assert.equal(search.records.length, 2);
  const assign = { mappingAction: 'assign', items: search.records };
  assert.equal((await s.report(assign)).success, true);
  assert.equal((await s.report(assign)).success, false);
  assert.equal((await s.report()).rows[0].inbound, 6);
  assert.equal((await s.report({ customerName: '李四' })).rows.length, 0);
  assert.equal(s.app.tables.inbound_records.i1.customerName, '李四');
  const mapped = (await s.report({ mappingAction: 'assigned' })).records;
  assert.ok(mapped.every(r => r.owner === '张三' && r.operator && r.time));
  assert.equal((await s.report({ mappingAction: 'revoke', items: [mapped[0]] })).success, true);
  assert.equal((await s.report()).rows[0].inbound, 3);
  assert.equal((await s.report({ customerName: '李四' })).rows[0].inbound, 3);
  assert.equal(Object.keys(s.app.tables.record_history).length, 3);
});

test('查找和已映射列表按入库日期降序翻页，同日单据不重不漏', async () => {
  const s = setup();
  for (let i = 0; i < 26; i++) {
    s.inbound('same-' + String(i).padStart(2, '0'), '代寄', 1, {
      inboundDate: '2026/9/2', reconciliationAssignment: { customerName: '张三' },
    });
  }
  s.inbound('z-new', '代寄', 1, { inboundDate: '2026-11-01', reconciliationAssignment: { customerName: '张三' } });
  s.inbound('a-old', '代寄', 1, { inboundDate: '', reconciliationAssignment: { customerName: '张三' } });
  for (const mappingAction of ['search', 'assigned']) {
    const query = { mappingAction, keyword: '代寄' };
    const first = await s.report(query);
    assert.equal(first.records.length, 25);
    assert.equal(first.records[0].id, 'z-new');
    const second = await s.report({ ...query, cursor: first.next });
    assert.deepEqual(second.records.map(r => r.id), ['same-24', 'same-25', 'a-old']);
    assert.equal(second.next, '');
    assert.equal(new Set([...first.records, ...second.records].map(r => r.id)).size, 28);
  }
});

test('更新权限、预览过期回滚和同时认领', async () => {
  const read = setup(['orders:read', 'outbound:read', 'inbound:read']);
  read.app.tables.roles.role.pagePermissions = ['*'];
  assert.equal((await read.report({ mappingAction: 'assign', items: [] })).code, 'PERMISSION_DENIED');
  const s = setup();
  s.order('a', '张三');
  s.order('b', '王五');
  s.inbound('a', '代寄', 1);
  s.inbound('b', '代寄', 2);
  const { records } = await s.report({ mappingAction: 'search', keyword: '代寄' });
  s.app.tables.inbound_records.b.phoneModels = phones(10);
  assert.equal((await s.report({ mappingAction: 'assign', items: records })).success, false);
  assert.equal(s.app.tables.inbound_records.a.reconciliationAssignment, undefined);
  const args = { mappingAction: 'assign', items: [records[0]] };
  const results = await Promise.all([s.report(args), s.report({ ...args, customerName: '王五' })]);
  assert.equal(results.filter(r => r.success).length, 1);
});
