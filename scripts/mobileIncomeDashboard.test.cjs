'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const filename = require.resolve('../cloud_functions/mobileIncomeDashboard/index');
const local = createRequire(filename);
const { tables: T, digest, headId } = require('../cloud_functions/rrzuFinance/contract');
const { scopeKey, detailKey } = require('../cloud_functions/rrzuFinance/worker');
const { siteId, dayId, rawDayId, calc, days } = require('../cloud_functions/zanchenFinanceCalculate/binding');
const { summary } = local('./report');
const companyId = 'hongchenggzj',
  merchant = '12345';
const scope = { companyId, id: companyId, merchant, label: '人人租' };
const env = {
  SCF_NAMESPACE: 'fixture',
  MOBILE_INCOME_ENV: 'fixture',
  MOBILE_INCOME_ENABLED: '1',
  SCF_FUNCTIONNAME: 'mobileIncomeDashboard',
  RRZU_FINANCE_SCOPES: JSON.stringify([scope]),
  ZANCHEN_REPORT_SCOPES: JSON.stringify([{ companyId }]),
  ZANCHEN_FINANCE_V2_COMPANIES: JSON.stringify([companyId]),
};
const day = '2026-12-27';
const query = { action: 'summary', companyId, start: day, end: day, granularity: 'day' };
const order = (id, date, amount) => ({
  _id: id,
  serialNumber: id,
  date,
  salesChannel: 'qiyezu',
  amount,
  productName: '平台租金',
  paymentAccount: '已收',
  onlineOrderNumber: 'sensitive-ref',
});

function dataset(dates = [day]) {
  const data = {
    system_config: [{ _id: 'permission_system', initialized: true }],
    user_roles: [{ userId: 'user', roleId: 'admin' }],
    roles: [{ _id: 'admin', actionPermissions: ['*'] }],
    dict_items: [{ groupCode: 'sales_channel', value: 'qiyezu', enabled: true }],
    orders: [],
    zanchen_finance_hc_snapshots: [],
    [days]: [],
    [calc.heads]: [],
    [calc.pending]: [],
    [T.days]: [],
    [T.inbox]: [],
    [T.details]: [],
  };
  for (const date of dates) {
    const z = { companyId, siteId, bizDate: date },
      rawVersion = digest(['raw', date]),
      activeVersion = digest(['calc', date]).slice(0, 32);
    const rr = { companyId, merchant, day: date, version: digest(['rr', date]) };
    data[days].push({
      ...z,
      _id: dayId(z),
      rawVersion,
      activeVersion,
      status: 'published',
      sequence: 1,
      isComplete: true,
      sourceChecks: { hc: { version: activeVersion, totals: { includedCount: 2, offlineRentCents: 30000 } } },
      summary: {
        platformRentCents: 774256,
        paymentCostCents: 6178,
        bigOrderCostCents: 2711,
        offlineRentCents: 30000,
        actualRentCents: 795367,
      },
    });
    data[calc.heads].push({ ...z, _id: rawDayId(z), rawVersion, scopeVersion: 1 });
    data[calc.pending].push({
      ...z,
      _id: rawVersion.slice(0, 32),
      rawVersion,
      scopeVersion: 1,
      status: 'published',
      calculationId: activeVersion,
    });
    data[T.days].push({
      ...rr,
      _id: scopeKey(scope, date),
      summary: {
        inflow: 380799,
        refund: 0,
        settled: 380799,
        share: 77799,
        returned: 0,
        netShare: 77799,
        coupon: 0,
        net: 303000,
        ledgerCount: 0,
      },
    });
    data[T.inbox].push({ ...rr, _id: headId(merchant, date), status: 'published' });
  }
  return data;
}

// Only read methods exist. Resolve all selectors, including the SDK's nested order predicate.
const matches = (row, filter) =>
  typeof filter === 'function'
    ? filter(row)
    : Object.entries(filter).every(([key, v]) => (typeof v === 'function' ? v(row[key]) : row[key] === v));
const command = {
  gte: (lo) => ({ and: (hi) => (value) => value >= lo && hi(value) }),
  lte: (hi) => (value) => value <= hi,
  gt: (lo) => (value) => value > lo,
  in: (list) => (value) => list.includes(value),
  and: (parts) => (row) => parts.every((p) => matches(row, p)),
  or: (parts) => (row) => parts.some((p) => matches(row, p)),
};
function client(data, { config = {}, user = { uid: 'user', isAnonymous: false }, onRead = () => {} } = {}) {
  const reads = [];
  const db = {
    command,
    collection(name) {
      assert.ok(Object.hasOwn(data, name), 'unexpected read ' + name);
      return {
        where(filter) {
          let limit, projection, sort;
          const select = () => data[name].filter((row) => matches(row, filter));
          return {
            field(v) {
              projection = v;
              return this;
            },
            orderBy(k, d) {
              assert.equal(d, 'asc');
              sort = k;
              return this;
            },
            limit(n) {
              limit = n;
              return this;
            },
            async count() {
              assert.equal(name, 'orders');
              return { total: select().length };
            },
            async get() {
              reads.push(name);
              onRead(name, reads.filter((n) => n === name).length);
              if (name === 'roles') assert.ok(projection.actionPermissions && !projection.code);
              assert.ok(limit && limit <= 100);
              const rows = select();
              if (sort) rows.sort((a, b) => (a[sort] < b[sort] ? -1 : 1));
              return { data: structuredClone(rows.slice(0, limit)) };
            },
          };
        },
      };
    },
  };
  const sdk = { init: () => ({ database: () => db, auth: () => ({ getUserInfo: () => user }) }) };
  const entry = {};
  new Function('exports', 'require', 'process', fs.readFileSync(filename, 'utf8'))(
    entry,
    (name) => (name === '@cloudbase/node-sdk' ? sdk : local(name)),
    { env: { ...env, ...config } },
  );
  return { reads, run: entry.main };
}
const ok = async (api, input = {}) => {
  const result = await api.run({ ...query, ...input });
  assert.equal(result.success, true, result.errMsg);
  return result.data;
};

test('独立只读函数忽略请求中伪造的身份，默认关闭', async () => {
  assert.equal(
    require('../cloudbaserc.json').functions.find((f) => f.name === env.SCF_FUNCTIONNAME).triggers,
    undefined,
  );
  for (const config of [
    { MOBILE_INCOME_ENABLED: '' },
    { MOBILE_INCOME_ENV: 'other' },
    { SCF_FUNCTIONNAME: 'rrzuFinance' },
    { TRIGGER_SRC: 'timer' },
    { ZANCHEN_REPORT_SCOPES: '[]' },
    { ZANCHEN_FINANCE_V2_COMPANIES: '[]' },
    { RRZU_FINANCE_SCOPES: '[]' },
    { RRZU_FINANCE_SCOPES: JSON.stringify([scope, { ...scope, id: 'extra', merchant: '678' }]) },
  ]) {
    const api = client(dataset(), { config });
    assert.equal((await api.run(query)).success, false);
    assert.deepEqual(api.reads, []);
  }
  for (const change of [
    (d) => (d.system_config[0].initialized = false),
    (d) => (d.roles[0].disabled = true),
    (d) => (d.roles[0].actionPermissions = ['zanchen:read', 'rrzu:read']),
    (d) => d.user_roles.push(d.user_roles[0]),
  ]) {
    const d = dataset();
    change(d);
    const api = client(d);
    assert.equal((await api.run({ ...query, userInfo: { uid: 'admin' } })).code, 'DENIED');
    assert.ok(!api.reads.includes(days));
  }
  const anon = client(dataset(), { user: { uid: 'user', isAnonymous: true } });
  assert.equal((await anon.run({ action: 'scopes', tcbContext: { uid: 'admin' } })).code, 'DENIED');
  const api = client(dataset());
  assert.deepEqual(await api.run({ action: 'scopes' }), { success: true, data: { companies: [companyId] } });
  for (const input of [
    { companyId: 'other' },
    { merchant },
    { siteId },
    { action: 'retry' },
    { action: 'list' },
    { action: 'recalculate' },
    { Type: 'Timer' },
    { salesChannel: 'other' },
  ]) {
    assert.equal((await api.run({ ...query, ...input })).code, 'DENIED');
  }
  for (const input of [
    { granularity: 'range' },
    { start: '2026-02-29' },
    { end: '2026-12-26' },
    { start: '2025-12-26' },
    { start: '2026-12-01T00:00:00Z' },
  ]) {
    assert.equal((await api.run({ ...query, ...input })).code, 'RANGE');
  }
  assert.ok(!api.reads.includes(days));
});

test('看板保留公司和商户绑定，角色只需看板页面和查看权限且仅获汇总', async () => {
  const config = { ZANCHEN_REPORT_SCOPES: JSON.stringify([{ companyId, roleIds: ['finance', 'sales'] }]) };
  const roleData = (roleId) => {
    const d = dataset();
    d.user_roles[0].roleId = roleId;
    d.roles[0] = { _id: roleId, actionPermissions: ['mobileIncome:read'], pagePermissions: ['/finance/mobile-income'] };
    return d;
  };
  for (const binding of [{companyId}, {companyId,roleIds:[]}]) {
    const api = client(roleData('unlisted'), {config:{
      ZANCHEN_REPORT_SCOPES:JSON.stringify([binding]),
      RRZU_FINANCE_SCOPES:JSON.stringify([{...scope,roleIds:['other']}]),
    }});
    assert.equal((await ok(api)).total.combined.actualRentCents, 1098367);
    assert.equal((await api.run({...query,companyId:'other'})).code,'DENIED');
  }
  for (const roleId of ['finance', 'sales', 'unlisted']) {
    const api = client(roleData(roleId), { config });
    assert.deepEqual((await api.run({ action: 'scopes' })).data.companies, [companyId]);
    assert.equal((await ok(api)).total.combined.actualRentCents, 1098367);
    for (const action of ['list', 'reviewOverlap', 'recalculate'])
      assert.equal((await api.run({ action, companyId })).code, 'DENIED');
  }
  for (const change of [
    (d) => { d.roles[0].pagePermissions = []; },
    (d) => { d.roles[0].actionPermissions = ['zanchen:review','zanchen:read']; },
    (d) => { d.roles[0].enabled = false; },
  ]) {
    const d = roleData('finance');
    change(d);
    const api = client(d, { config });
    for (const event of [query, { action: 'scopes' }])
      assert.equal((await api.run(event)).code, 'DENIED');
    assert.ok(!api.reads.includes(days));
  }
});

test('12 月 27 日按日、按月和多次查询一致，只汇总生效版本，不返回敏感字段', async () => {
  const d = dataset(),
    before = structuredClone(d);
  const api = client(d);
  const a = await ok(api),
    b = await ok(api, { granularity: 'month' });
  assert.deepEqual(a.total, b.total);
  assert.deepEqual(a, await ok(api));
  assert.deepEqual(d, before);
  assert.equal(a.rows[0].period, day);
  assert.equal(b.rows[0].period, '2026-12');
  assert.equal(a.total.zanchen.onlineNetCents, 765367);
  assert.equal(a.total.rrzu.onlineNetCents, 303000);
  assert.equal(a.total.combined.costCents, 86688);
  assert.equal(a.total.combined.offlineRentCents, 30000);
  assert.equal(a.total.combined.actualRentCents, 1098367);
  assert.equal(a.total.combined.completeDays, 1);
  assert.ok(!api.reads.includes(T.details));
  assert.doesNotMatch(JSON.stringify(a), /merchant|siteId|version|_id|orderNo|paymentAccount|serialNumber/i);
});

test('补齐跨月缺日，四笔 R企业租分月为 600 和 89 元，缺日报时保留暂计', async () => {
  const d = dataset();
  d.orders = [
    order('1', '2026-11-20', 300),
    order('2', '2026-11-22', 300),
    order('3', '2026-12-16', 20),
    order('4', '2026-12-24', 69),
    { ...order('5', day, 100), salesChannel: 'huizuji' },
  ];
  const api = client(d);
  const start = '2026-11-20';
  const a = await ok(api, { start }),
    b = await ok(api, { start, granularity: 'month' });
  assert.deepEqual(a.total, b.total);
  assert.equal(a.rows.length, 38);
  assert.deepEqual(
    b.rows.map((m) => [m.start, m.end, m.rrzu.offlineRentCents]),
    [
      [start, '2026-11-30', 60000],
      ['2026-12-01', day, 8900],
    ],
  );
  assert.equal(b.total.combined.knownNetCents, 1167267);
  assert.equal(b.total.combined.actualRentCents, null);
  assert.equal(b.total.combined.partialDays, 4);
  assert.equal(b.total.combined.missingDays, 33);
  assert.equal(b.dates[0].rrzu.published, false);
  assert.equal(a.rows[1].combined.knownNetCents, null);
  assert.equal(a.rows[1].rrzu.onlineNetCents, null);
  assert.equal(a.rows[1].combined.state, 'missing');
});

test('跨年闰年 366 天按主键翻页，已发布零元和缺报区分', async () => {
  const dates = Array.from({ length: 366 }, (_, i) =>
    new Date(Date.UTC(2023, 11, 31 + i)).toISOString().slice(0, 10),
  );
  const d = dataset(dates);
  for (const name of [days, T.days]) {
    const s = d[name][0].summary;
    for (const k of Object.keys(s)) s[k] = 0;
  }
  Object.assign(d[days][0].sourceChecks.hc.totals, { includedCount: 0, offlineRentCents: 0 });
  const api = client(d);
  const dateRange = { start: dates[0], end: dates.at(-1) };
  const a = await ok(api, dateRange),
    b = await ok(api, { ...dateRange, granularity: 'month' });
  assert.equal(a.rows.length, 366);
  assert.equal(a.rows[0].combined.actualRentCents, 0);
  assert.equal(b.rows.length, 13);
  assert.equal(b.rows[2].days, 29);
  assert.deepEqual(a.total, b.total);
  assert.equal(a.total.combined.actualRentCents, 365 * 1098367);
  assert.equal(a.total.combined.completeDays, 366);
  assert.equal(api.reads.filter((n) => n === days).length, 16);
});

test('只采用当前原始版本，核算中或待复核时不确认旧收入，缺回执也不确认', async () => {
  const d = dataset();
  const previous = d[calc.pending][0];
  const rawVersion = digest('correction');
  d[calc.heads][0].rawVersion = rawVersion;
  d[calc.pending].push({
    ...previous,
    _id: rawVersion.slice(0, 32),
    rawVersion,
    status: 'running',
    calculationId: null,
  });
  const api = client(d);
  const partial = await ok(api);
  assert.equal(partial.dates[0].zanchen.status, 'running');
  assert.equal(partial.total.zanchen.state, 'partial');
  assert.equal(partial.total.combined.actualRentCents, null);
  assert.equal(partial.total.combined.knownNetCents, 1098367);
  d[T.inbox][0].status = 'review';
  const review = await ok(api);
  assert.equal(review.total.combined.reviewDays, 1);
  assert.equal(review.total.rrzu.actualRentCents, null);
  d[T.inbox] = [];
  d[calc.pending] = [];
  const noProof = await ok(api);
  assert.equal(noProof.total.zanchen.state, 'review');
  assert.equal(noProof.total.rrzu.state, 'review');
  d[days] = [];
  d[T.days] = [];
  d[T.inbox] = [{ _id: headId(merchant, day), merchant, day, status: 'pending' }];
  const waiting = await ok(api);
  assert.equal(waiting.total.zanchen.state, 'review');
  assert.equal(waiting.total.rrzu.state, 'partial');
  assert.equal(waiting.total.combined.knownNetCents, null);
});

test('查询期间更换版本会整段重读，持续变动、回执版本错配、金额失衡均不返回合计', async () => {
  const d = dataset();
  const api = client(d, {
    onRead: (name, n) => {
      if (name === T.days && n === 2) {
        const version = digest('replacement');
        d[T.days][0].version = d[T.inbox][0].version = version;
        Object.assign(d[T.days][0].summary, { coupon: 200, net: 303200 });
      }
    },
  });
  assert.equal((await ok(api)).total.combined.actualRentCents, 1098567);
  assert.equal(api.reads.filter((n) => n === days).length, 4);
  const unstable = client(d, {
    onRead: (name) => {
      if (name === days) d[days][0].sequence++;
    },
  });
  assert.equal((await unstable.run(query)).code, 'STALE');
  assert.equal(unstable.reads.filter((n) => n === days).length, 4);
  for (const [code, change] of [
    ['STALE', (data) => (data[T.inbox][0].version = digest('other'))],
    ['STALE', (data) => (data[calc.pending][0].calculationId = 'bad')],
    ['STALE', (data) => (data[days][0].sourceChecks.hc.version = 'bad')],
    ['STALE', (data) => (data[T.days][0]._id = 'other')],
    ['STALE', (data) => (data[days] = [])],
    ['DENIED', (data) => (data[T.days][0].companyId = 'other')],
    ['DENIED', (data) => (data[T.inbox][0].companyId = 'other')],
    ['AMOUNT', (data) => data[days][0].summary.actualRentCents++],
    ['AMOUNT', (data) => data[T.days][0].summary.net++],
    ['HC_SCOPE', (data) => (data.dict_items = [])],
  ]) {
    const item = dataset();
    change(item);
    const result = await client(item).run(query);
    assert.equal(result.code, code);
    assert.equal(result.data, undefined);
  }
  await assert.rejects(
    summary({ snapshot: async () => ({ days: [{ bizDate: day }, { bizDate: day }] }) }, scope, query),
    /DUPLICATE_DAY/,
  );
});

// Populate real immutable financial details so the reader can check hashes and
// distinguish an active refund from an obsolete version of the same day.
function addOverlap(d) {
  const {calculate}=require('../cloud_functions/zanchenFinanceCalculate/rules');
  const {groups,order}=require('./zanchenCalculationFixture.cjs');
  const z=d[days][0], trade=groups(day)['34'][0];
  const {result,groups:rows}=calculate({...z,cutoff:new Date('2026-12-28T00:00:00Z')},
    {trade:[trade],bill:[]},{rows:[order('hc1',100,{date:day,onlineOrderNumber:'T1'}),
      order('hc2',200,{date:day})],sourceDigest:'offline'});
  // Keep the pre-existing test's other online revenue in the published total.
  z.activeVersion=result.calculationId;
  d[calc.pending][0].calculationId=result.calculationId;
  Object.assign(z,{sourceChecks:result.sourceChecks,counts:result.counts,digests:result.digests});
  const key=(id)=>digest([companyId,siteId,day,z.activeVersion,id]).slice(0,32);
  d.zanchen_finance_hc_snapshots=rows.hc.map(r=>({...r,_id:key(r.orderId)}));
  d.zanchen_finance_transactions=rows.trade.map(r=>({...r,_id:key(r.sourceId)}));
  d.zanchen_finance_logs=[];
  return z;
}

test('看板与报表共用核对结果，跨月已发布全退恢复线下收入，未发布退款不抵扣', async () => {
  const d = dataset();
  const published = addOverlap(d);
  const api = client(d);
  const { decisionId, reconcilePublished } = require('../cloud_functions/manageZanchenTransactions/overlap');
  const binding = { companyId, siteId };
  const report = await reconcilePublished(binding, [published], {
    get: async () => null,
    scan: async (table, scope, { key, ids }) =>
      d[table].filter((r) => ids.includes(r[key])).map(({ _id, ...row }) => row),
  });
  const item = report.items[0];
  const decision = {
    ...binding, _id: decisionId(binding, day, item.orderId), action: 'rentOverlap', bizDate: day,
    orderId: item.orderId, decision: 'duplicate', revision: 1, note: 'private-review', fingerprint: 'stale',
  };
  d.zanchen_finance_logs.push(decision);
  assert.equal((await ok(api)).total.combined.overlapCount, 1);
  decision.fingerprint = item.fingerprint;
  for (const granularity of ['day', 'month']) {
    const response = await ok(api, { granularity });
    assert.equal(response.total.zanchen.offlineRentCents, 20000);
    assert.equal(response.total.zanchen.actualRentCents, 785367);
    assert.equal(response.total.combined.actualRentCents, 1088367);
    assert.equal(response.rows[0].combined.overlapCount, 0);
    assert.ok(!JSON.stringify(response).includes('private-review'));
  }
  decision.decision = 'independent';
  assert.equal((await ok(api)).total.combined.actualRentCents, 1098367);
  decision.decision = 'duplicate';
  const next = { ...binding, bizDate: '2027-01-02' };
  const { calculate } = require('../cloud_functions/zanchenFinanceCalculate/rules');
  const { groups } = require('./zanchenCalculationFixture.cjs');
  const refund = { ...groups(next.bizDate)['34'][0], sourceId: '99', amountCents: -10000,
    serviceFeeCents: 80, description: '账单租金退款' };
  const version = calculate({ ...next, rawVersion: 'next', cutoff: new Date('2027-01-03') },
    { trade: [refund], bill: [] }, { sourceDigest: 'empty', rows: [] });
  d.zanchen_finance_transactions.push({ ...version.groups.trade[0], _id: 'refund' });
  assert.equal((await ok(api)).total.zanchen.actualRentCents, 785367);
  d[days].push({ ...next, _id: dayId(next), status: 'published', activeVersion: version.result.calculationId });
  const cleared = (await ok(api)).total;
  assert.equal(cleared.zanchen.offlineRentCents, 30000);
  assert.equal(cleared.zanchen.onlineRentCents, 774256);
  assert.equal(cleared.combined.actualRentCents, 1098367);
  assert.equal(cleared.combined.overlapCount, 0);
});

test('人人租分两页核验线上线下同额，赞晨已标记的疑似重复也在月度待核中保留', async () => {
  const d = dataset();
  d.orders = [order('42', day, 300)];
  const report = d[T.days][0];
  report.summary.ledgerCount = 21;
  addOverlap(d);
  for (const page of [1, 2]) {
    const rows =
      page === 1
        ? Array.from({ length: 20 }, (_, i) => ({ id: String(i), kind: 'share', amount: -1000 }))
        : [{ id: 'last', order: 'sensitive-ref', kind: 'inflow', amount: 30000 }];
    const data = { companyId, merchant, day, page, source: 'ledger', version: report.version, rows };
    d[T.details].push({
      ...data,
      _id: detailKey(scope, day, report.version, 'ledger', page),
      hash: digest(data),
    });
  }
  const api = client(d),
    result = await ok(api, { granularity: 'month' });
  assert.equal(api.reads.filter((n) => n === T.details).length, 2);
  assert.equal(result.total.combined.actualRentCents, null);
  assert.equal(result.rows[0].combined.knownNetCents, 1128367);
  assert.equal(result.rows[0].combined.overlapCount, 2);
  assert.equal(result.rows[0].combined.overlapCents, 40000);
  assert.equal(result.rows[0].combined.reviewDays, 1);
  assert.ok(!JSON.stringify(result).includes('sensitive-ref'));
  d[T.details][1].rows[0].amount++;
  assert.equal((await api.run(query)).code, 'STALE');
});

test('跨日修改渠道的同一 HC 主键阻断双计，旧版或排除的快照不误报', async () => {
  const d = dataset();
  d.orders = [order('42', '2026-12-26', 300)];
  const z = d[days][0];
  const snapshot = (version, included) => ({
    companyId,
    siteId,
    bizDate: day,
    orderId: '42',
    version,
    included,
    _id: digest([companyId, siteId, day, version, '42']).slice(0, 32),
  });
  const params = { ...query, start: '2026-12-26' };
  d.zanchen_finance_hc_snapshots = [snapshot('b'.repeat(32), true), snapshot(z.activeVersion, false)];
  const api = client(d);
  assert.equal((await ok(api, params)).total.rrzu.offlineRentCents, 30000);
  d.zanchen_finance_hc_snapshots[1].included = true;
  assert.equal((await api.run(params)).code, 'HC_CONFLICT');
});

test('读失败时不把缺失来源当作 0，错误不透传明细或数据库消息', async () => {
  const api = client(dataset(), {
    onRead: (name) => {
      if (name === T.inbox) throw Error('private-value');
    },
  });
  const result = await api.run(query);
  assert.equal(result.code, 'READ');
  assert.ok(!JSON.stringify(result).includes('private-value'));
  assert.equal(result.data, undefined);
});
