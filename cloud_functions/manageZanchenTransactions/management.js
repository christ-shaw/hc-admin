'use strict';
const { siteId } = require('./financeBinding');
const { calculations } = require('./calculations');
const { finance } = require('./finance');
const { review } = require('./review');
const forbidden = () => ({success:false,errMsg:'未授权或不支持该报表操作'});

function allowedCompanies(role, scopes, permission) {
  if (!['zanchen:read','zanchen:detail','zanchen:calculate','zanchen:review'].includes(permission)) return [];
  const actions = role?.actionPermissions;
  if (!Array.isArray(actions) || !Array.isArray(scopes)) return [];
  const admin = actions.includes('*');
  const pages = Array.isArray(role.pagePermissions) ? role.pagePermissions : [];
  if (!admin && (!pages.includes('/finance/zanchen-transactions') ||
      !actions.includes('zanchen:read') || !actions.includes(permission))) return [];
  return scopes.filter(s => typeof s?.companyId === 'string' && /^[\w-]{1,80}$/.test(s.companyId)
    && (admin || (Array.isArray(s.roleIds) && s.roleIds.includes(role._id)))).map(s => s.companyId);
}

async function manage(input, user, transact, clock = Date.now) {
  if (!user?.id || !user.financeV2Companies?.length) return forbidden();
  const {action,companyId} = input || {};
  if (action === 'scopes') {
    return {success:true,data:{financeCompanies:user.financeV2Companies,siteId,
      calculateCompanies:user.calculateCompanies || [],
      ...(user.reviewCompanies?.length ? {reviewCompanies:user.reviewCompanies} : {})}};
  }
  if (!user.financeV2Companies.includes(companyId)) return forbidden();
  if (action === 'reviewOverlap') return review(input,user,transact,clock);
  if (action === 'recalculate' || action === 'calculationHistory') return calculations(input,user,transact,clock);
  if (action === 'summary' || action === 'list') return finance(input,user,transact,clock);
  return forbidden();
}

async function authorize(db, identity, scopes) {
  const id = identity?.uid || identity?.customUserId || identity?.openId;
  if (!id) return null;
  const config = (await db.collection('system_config').doc('permission_system').get()).data;
  if (config?.initialized !== true) return null;
  const assignments = (await db.collection('user_roles').where({ userId: id }).limit(2).get()).data;
  if (assignments.length !== 1 || !assignments[0].roleId) return null;
  const role = (await db.collection('roles').doc(assignments[0].roleId).get()).data;
  if (!role || role.disabled || role.enabled === false) return null;
  const financeCompanies = allowedCompanies(role, scopes, 'zanchen:read');
  const enabled = JSON.parse(process.env.ZANCHEN_FINANCE_V2_COMPANIES || '[]');
  const financeV2Companies = financeCompanies.filter(c => Array.isArray(enabled) && enabled.includes(c));
  const calculateCompanies = allowedCompanies(role,scopes,'zanchen:calculate').filter(c=>financeV2Companies.includes(c));
  const detailCompanies = allowedCompanies(role,scopes,'zanchen:detail').filter(c=>financeV2Companies.includes(c));
  const reviewCompanies = identity.isAnonymous === false
    ? allowedCompanies(role,scopes,'zanchen:review').filter(c=>detailCompanies.includes(c)) : [];
  return {id,financeCompanies:financeV2Companies,financeV2Companies,calculateCompanies,
    detailCompanies,reviewCompanies};
}
module.exports = { manage, authorize, allowedCompanies };
