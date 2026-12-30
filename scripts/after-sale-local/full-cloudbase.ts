// This file is aliased only by dev:local. Production builds keep src/lib/cloudbase.ts.
import { buildProductModelSeed } from '../../src/data/productDict';
const user = { id: 'user', uid: 'user', username: '本地测试管理员', is_anonymous: false };
export async function callFunction<T = any>(name: string, payload: Record<string, any> = {}): Promise<T> {
  const input = payload.data || payload;
  if (!new URLSearchParams(location.search).has('apiModels') && name === 'manageProductModels' && ['getProductTree', 'getAllModels'].includes(input.action)) {
    const seed = buildProductModelSeed();
    let apple = seed.find(item => item.brand === '苹果');
    if (!apple) { apple = { brand: '苹果', enabled: true, sort: 0, systemBrand: true, products: [] }; seed.unshift(apple); }
    if (!apple.products.some(item => item.name === 'iPhone 15')) apple.products.unshift({ name: 'iPhone 15', enabled: true, sort: 0, systemItem: true, specs: [{ name: '128G', enabled: true, sort: 0, systemItem: true }] });
    return { success: true, data: input.action === 'getAllModels' ? seed.flatMap(b => b.products.map(p => p.name)) : seed } as T;
  }
  const response = await fetch('/__local-api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, payload }) });
  if (!response.ok) throw new Error('本地接口请求失败');
  return response.json();
}
export const getSession = async () => ({ user });
export const getCurrentUser = async () => user;
export const getCurrentPermissionUserPayload = async () => user;
export const getPermissionCurrentUserPayload = () => user;
export const getCurrentOperatorName = async () => user.username;
export const signIn = async () => ({ data: { user } });
export const signOut = async () => { throw new Error('本地联调使用隔离测试身份，无需登录或退出'); };
export const AUTH_EXPIRED_EVENT = 'local:auth:expired';
export const AUTH_STATE_CHANGED_EVENT = 'local:auth:changed';
export const onAuthExpired = () => {};
export const offAuthExpired = () => {};
export const onAuthStateChanged = () => {};
export const offAuthStateChanged = () => {};
export const AI_MODEL_OPTIONS = [{ group: 'local', model: 'local-disabled', label: '本地联调未启用AI' }] as const;
export type AIModelConfig = typeof AI_MODEL_OPTIONS[number];
export const getAIModelConfig = () => AI_MODEL_OPTIONS[0];
export const setAIModelConfig = () => {};
export const getCurrentModelId = () => 'local-disabled';
export const createCurrentAIModel = () => { throw new Error('本地联调未启用外部AI服务'); };
export const parseConsigneeInfo = async () => null;
export const parseCompanyInfo = async () => null;
export const uploadToCloudStorage = async () => { throw new Error('本地联调未连接云存储，请使用文字依据测试收货'); };
export const getCloudFileURLs = async () => [];
export const app = { callFunction: async ({ name, data }: { name: string; data: Record<string, any> }) => ({ result: await callFunction(name, data) }) };
export const auth = { getSession: async () => ({ data: { session: await getSession() } }), getUser: async () => ({ data: { user } }) };
