// Bug report fields checked at every trust boundary: the core API, the Electron main process (a copy in electron/main.mjs) and the chort.design Worker.
export const REPORT_ERROR = "Couldn't reach chort.design";
export const CHORT_REPO_URL = 'https://github.com/deeflect/chort';
export const CHORT_ISSUES_URL = `${CHORT_REPO_URL}/issues`;
export const CHORT_AUTHOR_URL = 'https://deeflect.com';
export const CHORT_SESSION_URL = 'mailto:hi@deeflect.com?subject=chort%20%E2%80%94%20working%20session';

const MAX_ISSUE_URL = 6000;
const fenced = (text: string) => {
  const fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map(run => run.length + 1)));
  return `${fence}\n${text}\n${fence}`;
};

export function formatIssueMarkdown(input: {
  description: string;
  steps?: string;
  toolName?: string;
  errorMessage?: string;
  system?: { version: string; commit: string; os: string; arch: string };
  client?: string;
  logs?: string;
}) {
  const env = [
    input.system && `chort ${input.system.version} (${input.system.commit}) · ${input.system.os} · ${input.system.arch}`,
    input.client && `MCP client: ${input.client}`,
  ].filter(Boolean).join(' · ');
  return [
    input.description.trim(),
    ...(input.steps?.trim() ? ['', '## Steps to reproduce', '', input.steps.trim()] : []),
    ...(input.toolName || input.errorMessage ? ['', '## Context', '', ...[
      input.toolName && `- **Tool:** \`${input.toolName.trim()}\``,
      input.errorMessage && `- **Error:** ${input.errorMessage.trim()}`,
    ].filter(Boolean)] : []),
    ...(env ? ['', '## Environment', '', env] : []),
    ...(input.logs?.trim() ? ['', '<details><summary>Recent logs</summary>', '', fenced(input.logs.trim()), '', '</details>'] : []),
  ].join('\n');
}

export function githubIssueUrl(input: { title?: string; body?: string; labels?: string[] }) {
  const base = `${CHORT_ISSUES_URL}/new`;
  const build = (body?: string) => {
    const params = new URLSearchParams();
    if (input.title?.trim()) params.set('title', input.title.trim().slice(0, 120));
    if (body) params.set('body', body);
    if (input.labels?.length) params.set('labels', input.labels.join(','));
    const query = params.toString();
    return query ? `${base}?${query}` : base;
  };
  let body = input.body?.trim();
  let url = build(body);
  if (url.length <= MAX_ISSUE_URL || !body) return url;
  const note = '\n\n_(truncated to fit URL)_';
  let lo = 0, hi = body.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (build(body.slice(0, mid) + note).length <= MAX_ISSUE_URL) lo = mid; else hi = mid - 1;
  }
  url = build(body.slice(0, lo) + note);
  return url;
}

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
