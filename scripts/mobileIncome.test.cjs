'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readOrders, groupOrders, offlineDay, channel } = require('../cloud_functions/mobileIncomeDashboard/offline');
const { zanchenDay, rrzuDay, mergeDay, periodIncome } = require('../cloud_functions/mobileIncomeDashboard/income');
const { merchants } = require('../cloud_functions/zanchenFinanceCalculate/worker');
const scope = {
  companyId: 'hongchenggzj',
  id: 'hongchenggzj',
  merchant: '42',
  roleIds: [],
  detail: true,
  includeOffline: true,
};
const day = '2026-12-27',
  now = Date.parse('2026-12-28T08:10:00+08:00');
const order = (n, extra = {}) => ({
  _id: String(n).padStart(4, '0'),
  serialNumber: n,
  date: day,
  salesChannel: channel,
  productName: '续期租金',
  amount: 300,
  onlineOrderNumber: 'A',
  paymentAccount: '已收',
  ...extra,
});
const rr = {
  day,
  version: 'a'.repeat(64),
  companyId: scope.companyId,
  merchant: scope.merchant,
  summary: {
    inflow: 380799,
    refund: 0,
    settled: 380799,
    share: 77799,
    returned: 0,
    netShare: 77799,
    beforeCoupon: 303000,
    coupon: 0,
    net: 303000,
    ledgerCount: 1,
    billCount: 51,
    orderCount: 9,
    excludedCount: 0,
    noPeriod: 0,
  },
};
const zc = {
  bizDate: day,
  status: 'published',
  isComplete: true,
  activeVersion: 'v',
  sourceChecks: { hc: { version: 'v', totals: { includedCount: 2, offlineRentCents: 30000 } } },
  summary: {
    platformRentCents: 774256,
    paymentCostCents: 6178,
    bigOrderCostCents: 2711,
    offlineRentCents: 30000,
    actualRentCents: 795367,
  },
};
test('线上线下拆分统一，赞晨既有实收、人人租券/净分账和账单快照均不重复加减', () => {
  const z = zanchenDay(day, zc);
  const r = rrzuDay(day, rr, offlineDay(day, [], [], now).totals, 'published');
  assert.equal(z.onlineNetCents, 765367);
  const total = mergeDay(z, r);
  assert.equal(total.actualRentCents, 1098367);
  assert.equal(total.costCents, 86688);
  assert.equal(total.offlineRentCents, 30000);
  assert.equal(
    mergeDay(
      z,
      rrzuDay(
        day,
        {
          ...rr,
          summary: {
            inflow: 0,
            refund: 5000,
            share: 0,
            returned: 1000,
            settled: -5000,
            netShare: -1000,
            coupon: 100,
            net: -3900,
          },
        },
        offlineDay(day, [order(1)], [], now).totals,
        'published',
      ),
    ).actualRentCents,
    821467,
  );
  assert.throws(() => mergeDay(z, z), /PLATFORM/);
  assert.throws(() => periodIncome([total, total]), /DUPLICATE_DAY/);
  assert.throws(() => zanchenDay(day, { ...zc, activeVersion: 'other' }), /STALE/);
  assert.throws(
    () => zanchenDay(day, { ...zc, summary: { ...zc.summary, actualRentCents: 825367 } }),
    /AMOUNT/,
  );
  const warning = zanchenDay(day, {
    ...zc,
    sourceChecks: {
      hc: { version: 'v', totals: { ...zc.sourceChecks.hc.totals, overlapCount: 1, overlapCents: 30000 } },
    },
  });
  assert.equal(mergeDay(warning, r).actualRentCents, null);
  assert.equal(mergeDay(warning, r).state, 'review');
  assert.equal(mergeDay(warning, r).knownNetCents, 1098367);
});

test('R企业租排他归属，已撤销、未收款、部分收款与旧单、多明细、折扣沿用 HC 规则', () => {
  assert.equal(channel, 'qiyezu');
  assert.ok(!merchants.includes(channel));
  for (const salesChannel of [...merchants, 'aRrz', 'gRrz', 'jRrz', 'lRrz', 'fRrz']) {
    assert.throws(() => groupOrders([order(1, { salesChannel })]), /HC_SCOPE/);
  }
  assert.throws(() => groupOrders([order(1), order(1)]), /HC_SCOPE/);
  assert.throws(() => groupOrders([order(1, { productName: '手机' })]), /HC_SCOPE/);
  const item = { productName: '平台租金', amount: 35 };
  const result = offlineDay(
    day,
    [
      order(1, { amount: 20 }),
      order(2, { products: [item, item], discounts: [{ amount: 1 }] }),
      order(3, { status: '已作废' }),
      order(4, { paymentAccount: '未收款' }),
      order(5, { cancellationState: 'cancelling' }),
      order(6, {
        paymentSplits: [
          { account: '已收', amount: 250 },
          { account: '未收款', amount: 50 },
        ],
      }),
      order(7, { products: [item, { productName: '充电器', amount: 5 }] }),
    ],
    [],
    now,
  );
  assert.equal(result.totals.offlineRentCents, 8900);
  assert.equal(result.totals.includedCount, 2);
  assert.equal(result.totals.excludedCount, 3);
  assert.equal(result.totals.reviewCount, 2);
  assert.equal(offlineDay(day, [order(9), order(10, { serialNumber: 9 })], [], now).totals.reviewCount, 2);
});

test('R企业租读取按日期渠道过滤，分页稳定性、空集双读、错渠道及失效字典保护', async () => {
  function fixture(changes) {
    let count = 0;
    const command = {
      gte: (v) => ({ and: (x) => ({ gte: v, ...x }) }),
      lte: (v) => ({ lte: v }),
      in: (v) => ({ in: v }),
      gt: (v) => ({ gt: v }),
      and: (v) => ({ and: v }),
      or: (v) => ({ or: v }),
    };
    return {
      command,
      reads: () => count,
      collection: (name) => ({
        where(filter) {
          if (name === 'dict_items') {
            assert.deepEqual(filter, { groupCode: 'sales_channel', enabled: true, value: 'qiyezu' });
            return {
              field: () => ({
                limit: () => ({ get: async () => ({ data: changes === null ? [] : [{ value: 'qiyezu' }] }) }),
              }),
            };
          }
          assert.equal(name, 'orders');
          const after = filter.and[1]._id?.gt;
          const [where, products] = (after ? filter.and[0] : filter).and;
          assert.deepEqual(where, { salesChannel: 'qiyezu', date: { gte: day, lte: day } });
          assert.equal(products.or.length, 2);
          const load = () => changes[Math.min(Math.floor(count / 2), changes.length - 1)];
          const q = {
            count: async () => {
              const total = load().length;
              count++;
              return { total };
            },
            field: () => q,
            orderBy: () => q,
            limit: (n) => ({
              get: async () => ({
                data: load()
                  .filter((r) => !after || r._id > after)
                  .slice(0, n),
              }),
            }),
          };
          return q;
        },
      }),
    };
  }
  const all = Array.from({ length: 101 }, (_, i) => order(i + 1));
  const read = (db) => readOrders(db, scope, day, day);
  assert.equal((await read(fixture([all]))).length, 101);
  const empty = fixture([[]]);
  assert.deepEqual(await read(empty), []);
  assert.equal(empty.reads(), 4);
  await assert.rejects(read(fixture(null)), /HC_SCOPE/);
  await assert.rejects(read(fixture([[order(1, { salesChannel: 'aRrz' })]])), /HC_SCOPE/);
  await assert.rejects(read(fixture([[order(1)], [order(2)], [order(3)]])), /HC_UNSTABLE/);
});

test('收入合并拒绝不同账日、未生效版本及不平衡的收入和费用', () => {
  const z = zanchenDay(day, zc);
  const offline = offlineDay(day, [], [], now).totals;
  const r = rrzuDay(day, rr, offline, 'published');
  assert.throws(() => mergeDay(z, { ...r, day: '2026-12-26' }), /RANGE/);
  assert.throws(() => zanchenDay(day, { ...zc, status: 'review' }), /STALE/);
  assert.throws(
    () => zanchenDay(day, { ...zc, summary: { ...zc.summary, rentReceivedCents: 1, rentRefundCents: 1 } }),
    /AMOUNT/,
  );
  assert.throws(
    () => rrzuDay(day, { ...rr, summary: { ...rr.summary, share: 0 } }, offline, 'published'),
    /AMOUNT/,
  );
  const pending = rrzuDay(day, rr, offline, 'retry');
  assert.equal(pending.state, 'partial');
  assert.equal(mergeDay(z, pending).actualRentCents, null);
  assert.equal(mergeDay(z, pending).knownNetCents, 1098367);
  assert.equal(mergeDay(zanchenDay(day, null), r).actualRentCents, null);
});
