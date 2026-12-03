import type { ApiMethods } from '../../shared/api.ts';

export async function api<K extends keyof ApiMethods>(method: K, params: ApiMethods[K]['params']): Promise<ApiMethods[K]['result']> {
  const response = await fetch(`/api/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error ?? `${method} failed (${response.status})`);
  }
  if (method === 'export') return new Uint8Array(await response.arrayBuffer()) as ApiMethods[K]['result'];
  return response.json() as Promise<ApiMethods[K]['result']>;
}
