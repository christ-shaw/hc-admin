const assert = require('node:assert/strict');
const test = require('node:test');
const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');

const old = 'cloud://bucket/old.jpg';
const added = 'cloud://bucket/outbound/out/new.png';
function setup(status = 'completed', permissions = ['outbound:update']) {
  const app = fixture(permissions);
  app.tables.outbound_records = { out: {
    _id: 'out', outboundStatus: status, trackingNumber: 'SF1', source: 'order',
    orderIds: ['source'], afterSaleLinked: true, phonePhotos: [old],
  } };
  const update = endpoint('updateRecord', app);
  const save = (photos, expectedPhonePhotos = [old]) => update({ data: {
    type: 'outbound', recordId: 'out', expectedPhonePhotos, updateData: { phonePhotos: photos },
  } });
  return { app, save };
}

test('待出库、已出库和历史记录修改照片，仅改变照片和更新时间，保留修改人和旧值', async () => {
  for (const status of ['pending', 'completed', null]) {
    const { app, save } = setup(status);
    if (!status) delete app.tables.outbound_records.out.outboundStatus;
    const before = structuredClone(app.tables);
    assert.equal((await save([added])).success, true);
    const { updateTime, ...record } = app.tables.outbound_records.out;
    assert.deepEqual(record, { ...before.outbound_records.out, phonePhotos: [added] });
    assert.deepEqual(app.tables.orders, before.orders);
    const [history] = Object.values(app.tables.record_history);
    assert.equal(history.modifiedBy, 'user');
    assert.deepEqual(history.changes, [{ field: 'phonePhotos', oldValue: [old], newValue: [added] }]);
    assert.equal((await save([], [added])).success, true);
    assert.deepEqual(app.tables.outbound_records.out.phonePhotos, []);
  }
});

test('拒绝过期照片、已作废出库单、缺少权限和无效照片列表', async () => {
  for (const [status, perms, photos, expected] of [
    ['completed', undefined, [added], []], ['cancelled', undefined, [added]], ['pending', [], [added]],
    ['pending', undefined, ['https://example.invalid/foo.jpg']], ['pending', undefined, [null]],
    ['pending', undefined, Array(10).fill(added)], ['pending', undefined, 'invalid'],
  ]) {
    const { app, save } = setup(status, perms);
    const before = structuredClone(app.tables);
    assert.equal((await save(photos, expected)).success, false);
    assert.deepEqual(app.tables, before);
  }
});

test('并发保存照片只能成功一次，旧版本不覆盖新照片', async () => {
  const { app, save } = setup();
  const results = await Promise.all([save([added]), save([])]);
  assert.equal(results.filter(r => r.success).length, 1);
  assert.equal(Object.keys(app.tables.record_history).length, 1);
});
