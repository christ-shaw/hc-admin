'use strict';
const { tables: T, validDay, headId, check, digest, add } = require('./contract');
const { fields, blank } = require('./rules');
const { detailKey, versionKey, scopeKey, pageSize } = require('./worker');
const route = '/finance/rrzu-transactions';
function config(env) {
  check(
    env.RRZU_FINANCE_ENABLED === '1' &&
      env.SCF_NAMESPACE &&
      env.SCF_NAMESPACE === env.RRZU_FINANCE_ENV &&
      env.SCF_FUNCTIONNAME === 'rrzuFinance',
    'DISABLED',
  );
  const scopes = JSON.parse(env.RRZU_FINANCE_SCOPES || '[]');
  const ids = new Set(),
    merchants = new Set();
  check(Array.isArray(scopes) && scopes.length > 0 && scopes.length <= 20, 'CONFIG');
  for (const s of scopes) {
    check(
      [s.id, s.companyId].every((v) => typeof v === 'string' && /^[\w-]{1,80}$/.test(v)) &&
        typeof s.label === 'string' &&
        s.label.trim() &&
        s.label.length <= 60 &&
        typeof s.merchant === 'string' &&
        /^[1-9]\d{0,30}$/.test(s.merchant) &&
        !ids.has(s.id) &&
        !merchants.has(s.merchant),
      'CONFIG',
    );
    ids.add(s.id);
    merchants.add(s.merchant);
  }
  // Only the server-side data binding belongs to a merchant. Permissions come from the role.
  return scopes.map(({ id, companyId, merchant, label }) => ({ id, companyId, merchant, label }));
}
async function authorize(db, user, scopes) {
  const uid = user?.uid;
  if (!uid || user.isAnonymous !== false) return [];
  const get = async (name, id, fields) => {
    // CloudBase can treat the role's "code" as an SDK error, even for a list query.
    const r = await db.collection(name).where({ _id: id }).field(fields).limit(1).get();
    if (r.code) throw Error('auth');
    return Array.isArray(r.data) && r.data.length === 1 ? r.data[0] : null;
  };
  if ((await get('system_config', 'permission_system', { initialized: true }))?.initialized !== true)
    return [];
  const assignments = await db.collection('user_roles').where({ userId: uid }).limit(2).get();
  if (assignments.code || assignments.data?.length !== 1) return [];
  const roleId = assignments.data[0].roleId;
  if (typeof roleId !== 'string' || !roleId) return [];
  const role = await get('roles', roleId, {
    disabled: true,
    enabled: true,
    actionPermissions: true,
    pagePermissions: true,
  });
  if (!role || role.disabled || role.enabled === false || !Array.isArray(role.actionPermissions)) return [];
  const can = (p) => role.actionPermissions.includes(p),
    admin = can('*');
  if (
    !admin &&
    (!Array.isArray(role.pagePermissions) || !role.pagePermissions.includes(route) || !can('rrzu:read'))
  )
    return [];
  // HC roles have no merchant identity. Adding a second merchant must not grant it to every reader.
  if (!admin && scopes.length !== 1) return [];
  return scopes.map((s) => ({
    ...s, detail: admin || can('rrzu:detail'), calculate: admin || can('rrzu:calculate'),
    ...(admin || can('rrzu:export') ? { exportActor: uid } : {}),
  }));
}

function totals(period) {
  return { period, ...blank(), covered: 0, missing: 0, review: 0, pending: 0 };
}
async function summary(store, scope, { start, end, grain }, retry = true) {
  check(
    validDay(start) &&
      validDay(end) &&
      start <= end &&
      Date.parse(end) - Date.parse(start) < 366 * 86400000 &&
      ['day', 'month', 'range'].includes(grain),
    'RANGE',
  );
  const index = (rows) => new Map(rows.map((r) => [r.day, r]));
  const days = index(await store.range(T.days, scope.merchant, start, end));
  const inbox = index(await store.range(T.inbox, scope.merchant, start, end));
  const groups = new Map(),
    total = totals('合计'),
    dates = [];
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10);
    const period = grain === 'day' ? day : grain === 'month' ? day.slice(0, 7) : start + ' 至 ' + end;
    if (!groups.has(period)) groups.set(period, totals(period));
    const published = days.get(day),
      job = inbox.get(day);
    check(!published || published.companyId === scope.companyId, 'DENIED');
    check(!job?.companyId || job.companyId === scope.companyId, 'DENIED');
    const status = job?.status || (published ? 'published' : 'missing');
    const current = published?.version;
    // The worker may publish between the two range reads. Never label an old
    // value as the newly published version or a missing day as a zero day.
    if (job?.status === 'published' && (!current || job.version !== current)) {
      if (retry) return summary(store, scope, { start, end, grain }, false);
      check(false, 'STALE');
    }
    for (const bucket of [groups.get(period), total]) {
      if (published) {
        bucket.covered++;
        for (const k of fields) bucket[k] = add(bucket[k], published.summary[k]);
      }
      if (status === 'review') bucket.review++;
      else if (status === 'missing') bucket.missing++;
      else if (status !== 'published') bucket.pending++;
    }
    dates.push({
      day,
      status,
      reason: job?.reason || null,
      rule: job?.rule || published?.rule || null,
      version: current || null,
      reviewVersion: status === 'review' ? job?.version || null : null,
      net: published?.summary.net ?? null,
      updatedAt: job?.updatedAt || null,
    });
  }
  const result = { rows: [...groups.values()], total, dates };
  // Bind the displayed query to its actor and every published day, including gaps.
  if (scope.exportActor) {
    result.exportKey = digest([scope.exportActor, scope.id, scope.companyId, scope.merchant, start, end, grain, result]);
  }
  return result;
}
async function details(store, scope, { day, version, source, page }, publishedOnly = false) {
  check(
    scope.detail &&
      validDay(day) &&
      ['ledger', 'bill'].includes(source) &&
      typeof version === 'string' &&
      /^[0-9a-f]{64}$/.test(version) &&
      Number.isSafeInteger(page) &&
      page > 0,
    'DENIED',
  );
  const pub = await store.get(T.days, scopeKey(scope, day));
  const ticket = !publishedOnly && await store.get(T.inbox, headId(scope.merchant, day));
  check(
    (pub?.version === version && pub.companyId === scope.companyId) ||
      (ticket?.status === 'review' && ticket.version === version && ticket.companyId === scope.companyId),
    'STALE',
  );
  const record = await store.get(T.versions, versionKey(scope, day, version));
  check(
    record?.day === day &&
      record.merchant === scope.merchant &&
      record.companyId === scope.companyId &&
      record.version === version,
    'STALE',
  );
  const total = record.summary[source + 'Count'];
  check(page <= Math.max(1, Math.ceil(total / pageSize)), 'RANGE');
  if (!total) return { rows: [], page, total, pageSize };
  const doc = await store.get(T.details, detailKey(scope, day, version, source, page));
  const { hash, ...data } = doc || {};
  check(
    hash === digest(data) &&
      data.source === source &&
      data.day === day &&
      data.merchant === scope.merchant &&
      data.companyId === scope.companyId &&
      data.version === version &&
      data.page === page &&
      data.rows?.length === Math.min(pageSize, total - (page - 1) * pageSize),
    'STALE',
  );
  return { rows: data.rows, page, total, pageSize };
}
async function manage(store, scopes, input, now = Date.now()) {
  check(scopes.length && input && !Object.hasOwn(input, 'merchant') && !Object.hasOwn(input, 'companyId'), 'DENIED');
  if (input.action === 'scopes')
    return scopes.map(({ id, label, detail, calculate }) => ({ id, label, detail, calculate }));
  const scope = scopes.find((s) => s.id === input.scope);
  check(scope, 'DENIED');
  if (['exportStart', 'exportPage', 'exportFinish'].includes(input.action)) {
    check(scope.exportActor && typeof input.withDetails === 'boolean' && (!input.withDetails || scope.detail), 'DENIED');
    if (input.action === 'exportPage') {
      check(input.withDetails, 'DENIED');
      const { day, version, source } = input;
      const batch = await details(store, scope, input, true);
      return { ...batch, day, version, source };
    }
    const current = await summary(store, scope, input);
    check(current.exportKey === input.exportKey, 'STALE');
    return { exportKey: current.exportKey };
  }
  if (input.action === 'summary') return summary(store, scope, input);
  if (input.action === 'details') return details(store, scope, input);
  check(input.action === 'retry' && scope.calculate && validDay(input.day), 'DENIED');
  return store.transaction(async (tx) => {
    const id = headId(scope.merchant, input.day);
    const row = await tx.get(T.inbox, id);
    check(
      row?.merchant === scope.merchant &&
        row.day === input.day &&
        (!row.companyId || row.companyId === scope.companyId) &&
        ['review', 'retry'].includes(row.status) &&
        row.updatedAt === input.updatedAt,
      'STALE',
    );
    const { version, issues, reason, rule, ...rest } = row;
    await tx.put(T.inbox, id, { ...rest, status: 'pending', failures: 0, nextAt: now, updatedAt: now });
    return { queued: true };
  });
}
module.exports = { config, authorize, manage };
