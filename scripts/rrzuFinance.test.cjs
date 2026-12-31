'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path');
const { existsSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tables: T, headId, key, cents } = require('../cloud_functions/rrzuFinance/contract');
const { calculate, classify } = require('../cloud_functions/rrzuFinance/rules');
const { processDay, scopeKey, runTimer } = require('../cloud_functions/rrzuFinance/worker');
const { manage, authorize, config } = require('../cloud_functions/rrzuFinance/report');
const { adapter } = require('../cloud_functions/rrzuFinance/storage');
const root = process.env.RRZU_COLLECTOR_ROOT || path.resolve(__dirname, '../../hc-zanchen-collector');
const source = path.join(root, 'cloud/rrzu/jobs.js');
const integration = existsSync(source) ? test : test.skip;
const scope = {
  id: 'shop',
  merchant: '42',
  companyId: 'demo',
  label: '测试商户',
  detail: true,
  calculate: true,
};
const day = '2026-12-27',
  now = Date.parse('2026-12-28T11:00:00+08:00');
const env = {
  SCF_NAMESPACE: 'qa',
  RRZU_FINANCE_ENV: 'qa',
  RRZU_FINANCE_ENABLED: '1',
  SCF_FUNCTIONNAME: 'rrzuFinance',
  RRZU_FINANCE_SCOPES: JSON.stringify([scope]),
};
function row(id, body, amount, order = 'a', period = '1', date = day) {
  return {
    id,
    body,
    money: (amount / 100).toFixed(2),
    moneyCents: amount,
    order_no: order,
    periodKey: period,
    period: period ? '第' + period + '期' : '-',
    created_at: date + ' 08:00:00',
    type: '直付通租金',
    from_log_id: order,
  };
}
function bill(id, order = 'a', period = '1') {
  return {
    id,
    bill_id: id,
    order_id: order,
    p_num: period,
    bill_money: '700.00',
    pay_money: '700.00',
    remain_money: '0.00',
    has_refund: '606.00',
    acc_rental: '546.00',
    pay_status: '支付完成',
    refund_status: 1,
  };
}
function sample() {
  const sizes = [6, 1, 12, 3, 1, 3, 1, 12, 12];
  const ledger = [],
    bills = [];
  sizes.forEach((n, i) => {
    const order = 'order' + i,
      period = i === 8 ? null : '1';
    const plus = i === 8 ? 6033 : i === 7 ? 94766 : 40000,
      fee = i === 8 ? 6033 : i === 7 ? 8766 : 9000;
    ledger.push(
      row('l' + i, '账单租金结算', plus, order, period),
      row('s' + i, '平台分账', -fee, order, period),
    );
    for (let j = 1; j <= n; j++) bills.push(bill('b' + i + '-' + j, order, String(j)));
  });
  return { ledger, bills };
}
function fakeDB() {
  let rows = new Map(),
    tail = Promise.resolve();
  const cmd = {
    lte: (x) => ({ lte: x }),
    gt: (x) => ({
      gt: x,
      and(y) {
        return { gt: x, ...y };
      },
    }),
    gte: (x) => ({
      gte: x,
      and(y) {
        return { gte: x, ...y };
      },
    }),
  };
  const col = (map, name) => ({
    doc: (id) => ({
      get: async () => ({
        data: map.has(name + '/' + id) ? [{ _id: id, ...structuredClone(map.get(name + '/' + id)) }] : [],
      }),
      set: async (data) => {
        map.set(name + '/' + id, structuredClone(data));
        return {};
      },
    }),
    where: (fields) => ({
      field: (mask) => ({
        limit: (n) => ({
          get: async () => {
            const { data } = await col(map, name).where(fields).limit(n).get();
            return { data: data.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => mask[k]))) };
          },
        }),
      }),
      limit: (n) => col(map, name).where(fields).orderBy('_id').limit(n),
      orderBy: (field) => ({
        limit: (n) => ({
          get: async () => ({
            data: [...map]
              .filter(
                ([k, r]) =>
                  k.startsWith(name + '/') &&
                  Object.entries(fields).every(([f, v]) =>
                    typeof v === 'object'
                      ? r[f] <= v.lte &&
                        (v.gt === undefined || r[f] > v.gt) &&
                        (v.gte === undefined || r[f] >= v.gte)
                      : f === '_id'
                        ? k === name + '/' + v
                        : r[f] === v,
                  ),
              )
              .map(([, r]) => structuredClone(r))
              .sort((a, b) => (a[field] < b[field] ? -1 : 1))
              .slice(0, n),
          }),
        }),
      }),
    }),
  });
  const db = {
    command: cmd,
    collection: (n) => col(rows, n),
    startTransaction: async () => {
      const last = tail;
      let release;
      tail = new Promise((done) => (release = done));
      await last;
      const draft = structuredClone(rows);
      return {
        collection: (n) => col(draft, n),
        commit: async () => {
          rows = draft;
          release();
          return {};
        },
        rollback: async () => release(),
      };
    },
  };
  const store = adapter(db);
  return {
    store,
    db,
    get: (n, id) => rows.get(n + '/' + id),
    all: (n) => [...rows].filter(([k]) => k.startsWith(n + '/')).map(([, v]) => v),
    offer: (d = day) => rows.get(T.inbox + '/' + headId('42', d)),
    pub: (d = day) => rows.get(T.days + '/' + scopeKey(scope, d)),
    remove: (n, id) => rows.delete(n + '/' + id),
  };
}
async function collect(f, { ledger, bills }, d = day, at = now) {
  const { collectionStore, collector } = require(source);
  const db = f.db;
  await db
    .collection('rrzu_collector_sessions')
    .doc('merchant-v1')
    .set({ blob: 'a'.repeat(80) });
  const transaction = collectionStore(
    db,
    async (ref) => {
      const { _id, ...r } = (await ref.get()).data[0] || {};
      return r;
    },
    true,
  );
  const step = collector({
    transaction,
    merchant: '42',
    now: () => at,
    rpc: async ({ query }) => {
      const l = query.source === 'ledger';
      const all = l ? ledger : bills.filter((r) => r.order_id === query.order);
      const size = l ? 10 : 50;
      const rows = all.slice((query.page - 1) * size, query.page * size);
      return { status: 'page', blob: 'x'.repeat(80), result: { query, total: all.length, rows } };
    },
  });
  for (let i = 0; i < 200; i++) {
    const result = await step({ day: d, action: 'collectDay' }, 'qa');
    assert.ok(result.ok && !result.issue, JSON.stringify(result));
    if (result.terminal) return;
  }
  assert.fail('collector did not reach terminal phase');
}
const request = (f, action, params = {}, s = scope) =>
  manage(f.store, [s], { scope: s.id, action, ...params }, now);
const run = (f, d = day, at = now) => processDay(f.store, scope, d, () => at);

test('MYbank missing serial placeholder preserves the settlement and its share', () => {
  const body = '账单租金结算，网商流水号：无，网商订单号：A001';
  const settlement = { ...row('s', body, 48000), type: '网商银行账户' };
  const share = { ...row('p', '平台分账，网商流水号：123，网商订单号：A001', -10560), type: settlement.type };
  const result = calculate({
    head: { orders: [{}], phase: 'complete' },
    ledger: [settlement, share],
    bills: [bill('1')],
  });
  assert.deepEqual(result.issues, []);
  assert.equal(result.summary.net, 37440);
  assert.equal(classify({ ...settlement, moneyCents: -1 }), 'direction');
  for (const text of [body + '，其他费用', '账单租金结算，网商流水号：无效', '账单租金结算，网商订单号：无'])
    assert.equal(classify({ ...settlement, body: text }), 'unknown');
});
test('five flows, refund costs, direction, suffixes, coupons, excluded transfers and unknown fees', () => {
  const cases = [
    ['账单租金结算，网商流水号：1234', 100, 'inflow'],
    ['平台分账, 网商订单号:AA_123', -100, 'share'],
    ['订单退款， 扣回租金', -700, 'refund'],
    ['订单退款,退回分账', 154, 'returned'],
    ['租金券结算', 458, 'coupon'],
    ['转账', 500, 'excluded'],
    ['违约金支付', 50, 'unknown'],
    ['平台分账', 1, 'direction'],
    ['平台分账', 0, 'direction'],
    ['平台分账其他费用', -50, 'unknown'],
  ];
  for (const [body, moneyCents, type] of cases)
    assert.equal(classify({ type: '租金账户', body, moneyCents }), type);
  assert.equal(classify({ type: '陌生', body: '平台分账', moneyCents: -1 }), 'account');
  assert.equal(cents('-1,123.44'), -112344);
  for (const bad of ['1,12.00', '1e2', '0.111', '', null, Number.MAX_SAFE_INTEGER])
    assert.throws(() => cents(bad));
  const totals = calculate({
    head: { orders: [{}], phase: 'complete' },
    ledger: [
      row('a', '订单退款，扣回租金', -60600),
      row('b', '订单退款，退回分账', 13332),
      row('c', '租金券结算', 458, 'a', null),
      row('d', '提现', -70000),
    ],
    bills: [bill('1')],
  });
  assert.deepEqual(totals.issues, []);
  assert.equal(totals.summary.netShare, -13332);
  assert.equal(totals.summary.net, -46810);
  assert.equal(totals.summary.excludedCount, 1);
});
test('documented 27 day totals from reconstructed flows reconcile to the cent', () => {
  const ledger = [],
    bills = [];
  for (const [n, a, sum, desc, fee, s] of [
    [208, 12968381, 2416745, '账单租金结算', '平台分账', 1],
    [10, 570300, 125046, '订单退款，扣回租金', '订单退款，退回分账', -1],
  ]) {
    for (let i = 0; i < n; i++) {
      const id = 'o' + n + '-' + i;
      ledger.push(
        row('i' + id, desc, s * (i === 0 ? a - n + 1 : 1), id),
        row('f' + id, fee, -s * (i === 0 ? sum - n + 1 : 1), id),
      );
      bills.push(bill(id, id));
    }
  }
  ledger.push(row('c', '租金券结算', 458, 'o208-0', null));
  const r = calculate({ ledger, bills, head: { orders: bills, phase: 'complete' } });
  assert.deepEqual(r.issues, []);
  assert.equal(r.summary.net, 10106840);
  assert.equal(r.summary.ledgerCount, 437);
});
test('role code is data, including the HC administrator role', async () => {
  const { db } = fakeDB();
  await db.collection('system_config').doc('permission_system').set({ initialized: true });
  await db.collection('user_roles').doc('u').set({ userId: 'u', roleId: 'root' });
  const role = { code: 'admin', actionPermissions: ['*'] };
  await db.collection('roles').doc('root').set(role);
  const collection = db.collection;
  db.collection = (name) => {
    const c = collection(name);
    if (name === 'roles') {
      const where = c.where;
      c.doc = () => ({
        get: async () => {
          throw Error('admin');
        },
      });
      c.where = (fields) => ({
        field(mask) {
          assert.deepEqual(mask, {
            disabled: true,
            enabled: true,
            actionPermissions: true,
            pagePermissions: true,
          });
          return where(fields).field(mask);
        },
      });
    }
    return c;
  };
  const access = () => authorize(db, { uid: 'u', isAnonymous: false }, config(env));
  assert.deepEqual(await access(), [{ ...scope, detail: true, calculate: true, exportActor: 'u' }]);
  await collection('roles')
    .doc('root')
    .set({ ...role, disabled: true });
  assert.deepEqual(await access(), []);
});
test('人人租角色无需商户白名单，明细和重算独立授权，不允许伪造或扩大商户范围', async () => {
  const f = fakeDB();
  const put = (name, id, row) => f.db.collection(name).doc(id).set(row);
  await put('system_config', 'permission_system', { initialized: true });
  await put('user_roles', 'u', { userId: 'u', roleId: 'business' });
  const role = { pagePermissions: ['/finance/rrzu-transactions'], actionPermissions: ['rrzu:read'] };
  const access = (entries) => authorize(f.db, { uid: 'u', isAnonymous: false },
    config({ ...env, RRZU_FINANCE_SCOPES: JSON.stringify(entries) }));
  await put('roles', 'business', role);
  for (const binding of [scope, { ...scope, roleIds: [] }, { ...scope, roleIds: ['other'] }]) {
    const allowed = await access([binding]);
    assert.deepEqual(allowed, [{ ...scope, detail: false, calculate: false }]);
    const query = { action:'summary', scope:scope.id, start:day, end:day, grain:'day' };
    assert.equal((await manage(f.store, allowed, query)).total.covered, 0);
    for (const override of [{scope:'other'}, {merchant:'43'}, {companyId:'other'}]) {
      await assert.rejects(manage(f.store, allowed, { ...query, ...override }), /DENIED/);
    }
  }
  for (const action of ['rrzu:detail', 'rrzu:calculate', 'rrzu:export']) {
    await put('roles', 'business', { ...role, actionPermissions:['rrzu:read',action] });
    const [item] = await access([scope]);
    assert.equal(item.detail, action==='rrzu:detail');
    assert.equal(item.calculate, action==='rrzu:calculate');
    assert.equal(item.exportActor, action==='rrzu:export' ? 'u' : undefined);
  }
  const multiple=[scope, { ...scope, id:'other', merchant:'43' }];
  assert.deepEqual(await access(multiple), []);
  await put('roles', 'business', { ...role, actionPermissions:['*'] });
  assert.equal((await access(multiple)).length, 2);
  await put('roles', 'business', { ...role, pagePermissions:[] });
  assert.deepEqual(await access([scope]), []);
  await put('roles', 'business', { ...role, actionPermissions:['rrzu:detail','rrzu:calculate'] });
  assert.deepEqual(await access([scope]), []);
});

test('disabled by default, distinct roles and server-only merchant mapping', async () => {
  for (const patch of [
    { RRZU_FINANCE_ENABLED: '0' },
    { SCF_NAMESPACE: 'other' },
    { RRZU_FINANCE_SCOPES: JSON.stringify([scope, scope]) },
  ]) {
    assert.throws(() => config({ ...env, ...patch }));
  }
  const f = fakeDB();
  const role = { actionPermissions: ['zanchen:read'], pagePermissions: ['/finance/rrzu-transactions'] };
  const put = (name, id, row) => f.db.collection(name).doc(id).set(row);
  await put('roles', 'finance', role);
  await put('system_config', 'permission_system', { initialized: true });
  await put('user_roles', 'u', { userId: 'u', roleId: 'finance' });
  const access = () => authorize(f.db, { uid: 'u', isAnonymous: false }, config(env));
  assert.deepEqual(await access(), []);
  role.actionPermissions = ['rrzu:read'];
  await put('roles', 'finance', role);
  const [s] = await access();
  assert.ok(s && !s.detail && !s.calculate);
  assert.deepEqual(await request(f, 'scopes', {}, s), [
    { id: s.id, label: s.label, detail: false, calculate: false },
  ]);
  for (const [action, params] of [
    ['details', {}],
    ['retry', { day }],
    ['summary', { scope: 'other' }],
    ['trigger', {}],
  ]) {
    await assert.rejects(request(f, action, params, s), /DENIED/);
  }
  assert.deepEqual(await authorize(f.db, { uid: 'u', isAnonymous: true }, [scope]), []);
  await put('user_roles', 'other', { userId: 'u', roleId: 'x' });
  assert.deepEqual(await access(), []);
});
integration(
  'actual collector pages -> HC timer -> report, two detail streams, retries and concurrent delivery',
  async () => {
    const f = fakeDB();
    await collect(f, sample());
    assert.equal(f.offer().chunks, 11);
    assert.deepEqual((await Promise.all([run(f), run(f)])).sort(), ['published', 'skipped']);
    const pub = f.pub(),
      v = pub.version;
    assert.equal(pub.summary.net, 303000);
    assert.equal(pub.summary.inflow, 380799);
    assert.equal(pub.summary.netShare, 77799);
    assert.equal(pub.summary.noPeriod, 2);
    const view = await request(f, 'summary', { start: '2026-12-26', end: day, grain: 'month' });
    assert.equal(view.total.net, 303000);
    assert.equal(view.total.covered, 1);
    assert.equal(view.total.missing, 1);
    assert.equal(view.dates[0].net, null);
    const detail = (source, page) => request(f, 'details', { source, page, version: v, day });
    assert.equal((await detail('ledger', 1)).total, 18);
    assert.equal((await detail('bill', 3)).rows.length, 11);
    await assert.rejects(detail('bill', 4), /RANGE/);
    assert.equal(f.all(T.ids).length, 18);
    assert.equal(f.all(T.details).length, 4);
    await collect(f, sample());
    assert.equal(await runTimer(f.store, [scope], () => now), 0);
    Object.assign(f.offer(), { status: 'pending', nextAt: now });
    assert.equal(await runTimer(f.store, [scope], () => now), 1);
    assert.deepEqual(f.pub(), pub);
    assert.equal(f.all(T.versions).length, 1);
    f.all(T.details)[0].rows[0].amount = 11;
    await assert.rejects(detail('ledger', 1), /STALE/);
  },
);
integration('raw projection of a Python merchant response feeds the collector and HC', async () => {
  const repo = path.resolve(root);
  const p = spawnSync(
    process.env.RRZU_PYTHON || path.join(repo, '.venv/bin/python'),
    [
      '-B',
      '-c',
      `
import json,finance
from test_finance import LEDGER,BILL,QUERY
q=dict(QUERY,day='2026-12-27')
def project(body,id,money):
 return finance.project(dict(LEDGER,body=body,id=id,money=money,created_at='2026-12-27 11:55'),q)
print(json.dumps(dict(ledger=[project('平台分账','1','-5.18'),project('账单租金结算','2','+69.58')],bills=[finance.project(BILL,dict(q,source='bill',order='A'))])))
`,
    ],
    { cwd: path.join(repo, 'cloud/rrzu'), encoding: 'utf8' },
  );
  assert.equal(p.status, 0, p.stderr);
  const f = fakeDB();
  await collect(f, JSON.parse(p.stdout));
  assert.equal(await run(f), 'published');
  assert.equal(f.pub().summary.net, 6440);
  assert.doesNotMatch(JSON.stringify(f.all(T.details)), /private|secret|token|blob/);
});
integration('missing pages, tampering and unverified heads never publish', async () => {
  for (const mode of ['missing', 'hash', 'verify', 'wrongDay', 'amount']) {
    const f = fakeDB(),
      data = sample();
    if (mode === 'amount') data.ledger[0].money = '0.11';
    await collect(f, data);
    const job = f.offer(),
      id = key('42', day, 'page', job.generation, 0);
    if (mode === 'missing') f.remove(T.source, id);
    if (mode === 'hash') f.get(T.source, id).rows[0].body = 'changed';
    if (mode === 'verify') f.get(T.source, headId('42', day)).verified--;
    if (mode === 'wrongDay') job.day = '2026-12-23';
    assert.notEqual(await run(f), 'published');
    assert.equal(f.pub(), undefined);
  }
});
integration(
  'empty days are covered, review days excluded and review can be retried without forcing release',
  async () => {
    const f = fakeDB(),
      before = '2026-12-26';
    await collect(f, { ledger: [], bills: [] }, before);
    assert.equal(await run(f, before), 'published');
    assert.equal(f.pub(before).summary.net, 0);
    await collect(f, { ledger: [row('u', '违约金', 120)], bills: [] });
    assert.equal(await run(f), 'review');
    const report = await request(f, 'summary', { start: before, end: day, grain: 'day' });
    assert.equal(report.total.covered, 1);
    assert.equal(report.total.review, 1);
    const sel = report.dates[1];
    assert.ok(sel.reviewVersion && !sel.version);
    assert.deepEqual(
      (await request(f, 'details', { day, source: 'ledger', version: sel.reviewVersion, page: 1 })).rows[0]
        .problem,
      ['unknown', 'association'],
    );
    await request(f, 'retry', { day, updatedAt: sel.updatedAt });
    await assert.rejects(request(f, 'retry', { day, updatedAt: sel.updatedAt }), /STALE/);
    assert.equal(await run(f), 'review');
    assert.ok(!f.pub());
  },
);
integration(
  'cross-day IDs blocked, later bill snapshots do not add to revenue, changed ledger protects old report',
  async () => {
    const f = fakeDB(),
      before = '2026-12-26';
    const data = sample();
    await collect(f, data);
    await run(f);
    const old = f.pub();
    const other = sample();
    for (const r of other.ledger) r.created_at = before + ' 08:00';
    await collect(f, other, before);
    assert.equal(await run(f, before), 'review');
    assert.equal(f.offer(before).reason, 'CROSS_DAY');
    f.remove(T.source, headId('42', day));
    data.bills[0].has_refund = '700.00';
    await collect(f, data, day, now + 1);
    assert.equal(await run(f, day, now + 2), 'published');
    assert.notEqual(f.pub().version, old.version);
    assert.equal(f.pub().summary.net, 303000);
    await assert.rejects(
      request(f, 'details', { source: 'ledger', day, version: old.version, page: 1 }),
      /STALE/,
    );
    const published = f.pub();
    f.remove(T.source, headId('42', day));
    data.ledger[0].money = '1.00';
    data.ledger[0].moneyCents = 100;
    await collect(f, data, day, now + 3);
    assert.equal(await run(f, day, now + 4), 'review');
    assert.deepEqual(f.pub(), published);
  },
);
integration('storage outage, expired lease and delayed completion preserve publication', async () => {
  const f = fakeDB();
  await collect(f, sample());
  const offline = {
    ...f.store,
    put: async () => {
      throw Error('offline');
    },
  };
  assert.equal(await processDay(offline, scope, day, () => now), 'retry');
  assert.equal(await run(f), 'skipped');
  let start, release;
  const started = new Promise((done) => (start = done));
  const slow = {
    ...f.store,
    get: async (name, id) => {
      if (name === T.source && id === headId('42', day)) {
        start();
        await new Promise((r) => (release = r));
      }
      return f.store.get(name, id);
    },
  };
  const pending = processDay(slow, scope, day, () => now + 60000);
  await started;
  assert.equal(await run(f, day, now + 250000), 'published');
  release();
  assert.equal(await pending, 'stale');
  assert.equal(f.all(T.versions).length, 1);
});

test('CloudBase entry rejects forged timer events and cannot read sessions, mutate orders or use disabled configuration', async () => {
  const fs = require('node:fs');
  const { createRequire } = require('node:module');
  const filename = require.resolve('../cloud_functions/rrzuFinance/index');
  const local = createRequire(filename);
  const db = fakeDB().db;
  const reads = [];
  const cloud = {
    init: () => ({
      database: () => ({
        ...db,
        collection(name) {
          reads.push(name);
          assert.ok([T.inbox, 'system_config'].includes(name));
          return db.collection(name);
        },
      }),
      auth: () => ({ getUserInfo: () => ({ uid: 'user', isAnonymous: false }) }),
    }),
  };
  const entry = (cfg) => {
    const exports = {};
    new Function('exports', 'require', 'process', fs.readFileSync(filename, 'utf8'))(
      exports,
      (n) => (n === '@cloudbase/node-sdk' ? cloud : local(n)),
      { env: cfg },
    );
    return exports.main;
  };
  const event = {
    Type: 'Timer',
    TriggerName: 'rrzuFinancePending',
    uid: 'admin',
    merchant: '42',
    action: 'scopes',
  };
  assert.equal((await entry({})(event)).success, false);
  assert.deepEqual(reads, []);
  assert.equal((await entry(env)(event)).success, false);
  assert.deepEqual(reads, ['system_config']);
  const run = entry({ ...env, TRIGGER_SRC: 'timer' });
  assert.equal((await run({ ...event, TriggerName: 'zanchenFinancePending' })).success, false);
  assert.deepEqual(await run(event), { success: true, processed: 0 });
  assert.deepEqual(reads, ['system_config', T.inbox]);
  const manifest = require('./initialize-rrzu-finance.cjs').manifest;
  assert.deepEqual(
    Object.keys(manifest).sort(),
    Object.values(T)
      .filter((n) => n !== T.source)
      .sort(),
  );
  assert.ok(Object.keys(manifest).every((n) => n.startsWith('rrzu_finance_')));
  await assert.rejects(adapter(db).put('orders', 'id', {}), /readonly/);
});

test('a 366 day query pages through every month and reports gaps without inventing revenue', async () => {
  const f = fakeDB();
  for (let i = 0; i < 135; i++) {
    const day = new Date(Date.parse('2024-01-01') + i * 86400000).toISOString().slice(0, 10);
    await f.store.put(T.inbox, headId(scope.merchant, day), { day, merchant: '42', status: 'pending' });
  }
  const result = await request(f, 'summary', { start: '2024-01-01', end: '2024-12-31', grain: 'month' });
  assert.equal(result.rows.length, 12);
  assert.equal(result.total.pending, 135);
  assert.equal(result.total.covered, 0);
  assert.equal(result.total.missing, 231);
  assert.equal(result.dates[90].net, null);
  await assert.rejects(
    request(f, 'summary', { start: '2024-01-01', end: '2025-01-01', grain: 'month' }),
    /RANGE/,
  );
});

integration(
  'refund return and coupon use their generated day, same bill across days stays out of ledger totals',
  async () => {
    const f = fakeDB(),
      before = '2026-12-26',
      snapshot = bill('one');
    await collect(
      f,
      {
        ledger: [
          row('i', '账单租金结算', 70000, 'a', '1', before),
          row('s', '平台分账', -15400, 'a', '1', before),
        ],
        bills: [snapshot],
      },
      before,
    );
    assert.equal(await run(f, before), 'published');
    await collect(f, {
      ledger: [
        row('d', '订单退款，扣回租金', -70000),
        row('r', '订单退款，退回分账', 15400),
        row('c', '租金券结算', 458, 'a', null),
      ],
      bills: [{ ...snapshot, has_refund: '700.00', refund_status: 10 }],
    });
    assert.equal(await run(f), 'published');
    const result = await request(f, 'summary', { start: before, end: day, grain: 'day' });
    assert.equal(result.rows[0].net, 54600);
    assert.equal(result.rows[1].net, -54142);
    assert.equal(result.total.net, 458);
    assert.equal(result.total.netShare, 0);
    assert.equal(result.total.refund, 70000);
  },
);

test('receipt alone never passes as a published zero day', async () => {
  const f = fakeDB();
  await f.store.put(T.inbox, headId(scope.merchant, day), {
    day,
    merchant: '42',
    status: 'published',
    version: 'unknown',
  });
  await assert.rejects(request(f, 'summary', { start: day, end: day, grain: 'range' }), /STALE/);
});

integration('a different merchant has a separate report and cannot query this version', async () => {
  const f = fakeDB();
  await collect(f, sample());
  assert.equal(await run(f), 'published');
  const other = { ...scope, id: 'other', merchant: '43' };
  const result = await request(f, 'summary', { start: day, end: day, grain: 'range' }, other);
  assert.equal(result.total.covered, 0);
  await assert.rejects(
    request(f, 'details', { day, version: f.pub().version, source: 'bill', page: 1 }, other),
    /STALE/,
  );
});

test('人人租导出独立授权，绑定账号、期间及已发布版本，下载前复核补账和撤权', async () => {
  const f = fakeDB();
  const reader = { ...scope, detail: false, exportActor: 'user' };
  const query = { start: day, end: day, grain: 'day' };
  const result = await request(f, 'summary', query, reader);
  assert.ok(result.exportKey);
  const input = { ...query, exportKey: result.exportKey, withDetails: false };
  for (const action of ['exportStart', 'exportFinish']) {
    assert.equal((await request(f, action, input, reader)).exportKey, result.exportKey);
    await assert.rejects(request(f, action, input), /DENIED/);
    await assert.rejects(request(f, action, { ...input, withDetails: true }, reader), /DENIED/);
    await assert.rejects(request(f, action, input, { ...reader, exportActor:'b' }), /STALE/);
    await assert.rejects(request(f, action, { ...input, end: '2026-12-28' }, reader), /STALE/);
  }
  await assert.rejects(request(f, 'exportPage', { withDetails: true }, reader), /DENIED/);
  await assert.rejects(request(f, 'exportPage', { withDetails: true }), /DENIED/);
  await f.db.collection(T.days).doc(scopeKey(scope,day)).set({
    companyId:scope.companyId, merchant:scope.merchant, day, version:'a'.repeat(64),
    summary:require('../cloud_functions/rrzuFinance/rules').blank(),
  });
  await assert.rejects(request(f, 'exportFinish', input, reader), /STALE/);
  const fresh = await request(f, 'summary', query, reader);
  f.pub().version = 'b'.repeat(64);
  await assert.rejects(request(f, 'exportFinish', { ...input, exportKey: fresh.exportKey }, reader), /STALE/);
});

integration('人人租仅导出已发布版，核对两类明细，拒绝待核候选版', async () => {
  const f = fakeDB(), actor = { ...scope, exportActor: 'u' };
  await collect(f,sample());
  assert.equal(await run(f),'published');
  const version = f.pub().version;
  for (const source of ['ledger','bill']) {
    const input = { day, version, source, page:1, withDetails:true };
    const batch = await request(f,'exportPage',input,actor);
    assert.equal(batch.total, f.pub().summary[source+'Count']);
    assert.equal(batch.version, version);
    await assert.rejects(request(f,'exportPage',input,{ ...actor,detail:false }), /DENIED/);
  }
  f.offer().status = 'review';
  f.pub().version = 'c'.repeat(64);
  const candidate = { day, version, source:'ledger', page:1 };
  assert.ok((await request(f,'details',candidate,actor)).rows.length);
  await assert.rejects(request(f,'exportPage',{...candidate,withDetails:true},actor), /STALE/);
});
