'use strict';
const { tables: T, key, check, digest } = require('./contract');
const pageSize = 20;
const scopeKey = ({ companyId, merchant }, day) => key('rrzu', companyId, merchant, day);
const versionKey = (scope, day, version) => key(scopeKey(scope, day), version);
const detailKey = (scope, day, version, source, page) => key(versionKey(scope, day, version), source, page);

function reportScopes(env) {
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

async function getRole(db, user) {
  const uid = user?.uid;
  if (!uid || user.isAnonymous !== false) return null;
  const get = async (name, id, fields) => {
    // CloudBase can treat the role's "code" as an SDK error, even for a list query.
    const r = await db.collection(name).where({ _id: id }).field(fields).limit(1).get();
    if (r.code) throw Error('auth');
    return Array.isArray(r.data) && r.data.length === 1 ? r.data[0] : null;
  };
  if ((await get('system_config', 'permission_system', { initialized: true }))?.initialized !== true)
    return null;
  const assignments = await db.collection('user_roles').where({ userId: uid }).limit(2).get();
  if (assignments.code || assignments.data?.length !== 1) return null;
  const roleId = assignments.data[0].roleId;
  if (typeof roleId !== 'string' || !roleId) return null;
  const role = await get('roles', roleId, {
    disabled: true,
    enabled: true,
    actionPermissions: true,
    pagePermissions: true,
  });
  if (!role || role.disabled || role.enabled === false || !Array.isArray(role.actionPermissions)) return null;
  return role;
}

async function readPage(store, scope, day, version, source, page, total) {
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

async function readLedger(store, scope, published) {
  const ledger = [];
  const count = published.summary.ledgerCount;
  check(Number.isSafeInteger(count) && count >= 0, 'INVALID_SOURCE');
  for (let page = 1; page <= Math.ceil(count / pageSize); page++) {
    const data = await readPage(store, scope, published.day, published.version, 'ledger', page, count);
    ledger.push(...data.rows);
  }
  return ledger;
}
module.exports = { reportScopes, getRole, pageSize, scopeKey, versionKey, detailKey, readPage, readLedger };
