const assert = require('node:assert/strict');
const test = require('node:test');
const { fixture, endpoint } = require('./after-sale-local/runtime.cjs');

const box = 'cloud://bucket/box.jpg';
const phone = 'cloud://bucket/phone.jpg';
const added = 'cloud://bucket/inbound/in/packagePhotos/new.png';

function setup(permissions = ['inbound:update']) {
  const app = fixture(permissions);
  app.tables.inbound_records = { in: {
    _id: 'in', afterSaleLinked: true, customerName: '客户', trackingNumber: 'SF1',
    packagePhotos: [box], phonePhotos: [phone],
  } };
  const update = endpoint('updateRecord', app);
  const save = (updateData, expected = {}) => update({ data: {
    type: 'inbound', recordId: 'in', updateData, ...expected,
  } });
  return { app, save };
}

test('入库同时替换包裹、清空手机照片，保留售后事实和修改历史', async () => {
  const { app, save } = setup();
  const before = structuredClone(app.tables.inbound_records.in);
  const changes = { packagePhotos: [added], phonePhotos: [] };
  assert.equal((await save(changes, { expectedPackagePhotos: [box], expectedPhonePhotos: [phone] })).success, true);
  const { updateTime, ...record } = app.tables.inbound_records.in;
  assert.deepEqual(record, { ...before, ...changes });
  const [history] = Object.values(app.tables.record_history);
  assert.equal(history.modifiedBy, 'user');
  assert.equal(history.recordType, 'inbound');
  assert.deepEqual(history.changes, [
    { field: 'packagePhotos', oldValue: [box], newValue: [added] },
    { field: 'phonePhotos', oldValue: [phone], newValue: [] },
  ]);
});

test('两组可分别更新，一组存在冲突时整次保存回滚', async () => {
  const { app, save } = setup();
  assert.equal((await save({ phonePhotos: [] }, { expectedPhonePhotos: [phone] })).success, true);
  const before = structuredClone(app.tables);
  const stale = await save({ packagePhotos: [added], phonePhotos: [phone, added] },
    { expectedPackagePhotos: [box], expectedPhonePhotos: [phone] });
  assert.match(stale.errMsg, /手机照片已被其他人修改/);
  assert.deepEqual(app.tables, before);
  assert.equal((await save({ packagePhotos: [added] }, { expectedPackagePhotos: [box] })).success, true);
  assert.deepEqual(app.tables.inbound_records.in.phonePhotos, []);
  assert.deepEqual(app.tables.inbound_records.in.packagePhotos, [added]);
});

test('无历史照片可首次补图，每组各自允许 9 张', async () => {
  const { app, save } = setup();
  delete app.tables.inbound_records.in.packagePhotos;
  delete app.tables.inbound_records.in.phonePhotos;
  const photos = field => Array.from({ length: 9 }, (_, i) => 'cloud://bucket/' + field + i + '.png');
  const result = await save({ packagePhotos: photos('box'), phonePhotos: photos('phone') },
    { expectedPackagePhotos: [], expectedPhonePhotos: [] });
  assert.equal(result.success, true);
  assert.equal(app.tables.inbound_records.in.phonePhotos.length, 9);
  assert.equal(app.tables.inbound_records.in.packagePhotos.length, 9);
});

test('两组均拒绝越权、超量、非法值、局部更新和篡改售后事实', async () => {
  for (const field of ['packagePhotos', 'phonePhotos']) {
    for (const [changes, permissions] of [
      [{ [field]: [added] }, []], [{ [field]: Array(10).fill(added) }],
      [{ [field]: ['https://example.invalid/new.jpg'] }], [{ [field]: [null] }],
      [{ [field]: 'bad' }], [{ [field + '.0']: added }], [{ [field + '[0]']: added }],
      [{ [field]: [added], customerName: '其他人' }],
    ]) {
      const { app, save } = setup(permissions);
      const before = structuredClone(app.tables);
      assert.equal((await save(changes)).success, false);
      assert.deepEqual(app.tables, before);
    }
  }
});
