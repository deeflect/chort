// Bug report fields checked at every trust boundary: the core API, the Electron main process (a copy in electron/main.mjs) and the chort.design Worker.
export const REPORT_ERROR = "Couldn't reach chort.design";

export function validateReport(raw: Record<string, unknown>) {
  const text = typeof raw.text === 'string' ? raw.text.trim() : '';
  if (!text || text.length > 5000) throw Error('Describe the bug in 1 to 5000 characters');
  const optional = (key: string, max: number, ok: (value: string) => boolean) => {
    const value = typeof raw[key] === 'string' ? (raw[key] as string).trim() : raw[key];
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string' || value.length > max || !ok(value)) throw Error(`Invalid ${key}`);
    return value;
  };
  return {
    text,
    email: optional('email', 200, value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)),
    screenshot: optional('screenshot', 4 * 1024 * 1024, value => /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value)),
    crash: optional('crash', 20_000, () => true),
  };
}
