export const usePermission = () => ({ can: () => true });
export const getCurrentPermissionUserPayload = async () => ({ id: 'local-admin' });
export async function callFunction<T>(name: string, payload: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch('/__local-api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, payload }) });
  if (!response.ok) throw new Error('本地接口请求失败');
  return response.json();
}
