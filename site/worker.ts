import { withAgentEdge, type AgentEdgeBinding } from './agent-edge.ts';
// chort.design Worker: static assets plus /api/report (GitHub issues) and /api/telemetry (anonymous D1 events).
import { validateReport } from '../src/shared/report.ts';
import { TELEMETRY_MAX_BODY, validateTelemetryBatch } from '../src/shared/telemetry.ts';

type D1PreparedStatementLike = { bind: (...values: unknown[]) => D1PreparedStatementLike };
type D1DatabaseLike = { prepare: (query: string) => D1PreparedStatementLike; batch: (statements: D1PreparedStatementLike[]) => Promise<unknown> };

export type Env = {
  AGENT_EDGE?: AgentEdgeBinding;
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  REPORT_LIMIT: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
  REPORT_GLOBAL_LIMIT?: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
  TELEMETRY_LIMIT?: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
  TELEMETRY_GLOBAL_LIMIT?: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
  TELEMETRY_DB?: D1DatabaseLike;
  GITHUB_TOKEN: string;
  REPORT_REPO: string;
};

const MAX_BODY = 6 * 1024 * 1024;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function parseReport(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Expected object');
  const a = raw as Record<string, unknown>;
  const system = a.system as Record<string, unknown> | undefined;
  const field = (key: string) => { const value = system?.[key]; if (typeof value !== 'string' || value.length > 100) throw Error('Invalid system'); return value; };
  if (a.logs !== undefined && (typeof a.logs !== 'string' || a.logs.length > 200_000)) throw Error('Invalid logs');
  return { ...validateReport(a), system: { version: field('version'), commit: field('commit'), os: field('os'), arch: field('arch') }, logs: a.logs as string | undefined };
}

// A fence longer than any backtick run inside, so pasted logs cannot close it early.
const fenced = (text: string) => { const fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map(run => run.length + 1))); return `${fence}\n${text}\n${fence}`; };

export function issue(report: ReturnType<typeof parseReport>, ref: string, screenshotUrl?: string) {
  const { email, system, crash, logs } = report;
  // A zero-width space after @ keeps "@name" in reporter text from notifying people on the private repo; fenced blocks never mention.
  const quiet = (value: string) => value.replace(/@(?=[\w-])/g, '@​');
  const text = quiet(report.text);
  const title = text.split('\n')[0].trim().slice(0, 80);
  const body = [
    text, '',
    `**Email:** ${email ?? 'none'}`,
    quiet(`**System:** chort ${system.version} (${system.commit}) · ${system.os} · ${system.arch}`),
    `**Ref:** ${ref}`,
    ...(screenshotUrl ? ['', `![screenshot](${screenshotUrl})`] : report.screenshot ? ['', '_Screenshot upload failed._'] : []),
    ...(crash ? ['', '**Crash**', '', fenced(crash)] : []),
    ...(logs ? ['', '<details><summary>Logs</summary>', '', fenced(logs), '', '</details>'] : []),
  ].join('\n');
  return { title, body };
}

async function github(env: Env, method: string, path: string, body: unknown) {
  const response = await fetch(`https://api.github.com/repos/${env.REPORT_REPO}/${path}`, {
    method, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'chort-report', 'x-github-api-version': '2022-11-28' },
  });
  if (!response.ok) throw Error(`GitHub ${response.status}`);
  return response.json() as Promise<Record<string, any>>;
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string> {
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) throw Error('Too large');
  const reader = request.body?.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', size = 0;
  if (reader) try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw Error('Too large');
      text += decoder.decode(value, { stream: true });
    }
  } finally { await reader.cancel().catch(() => {}); }
  return text + decoder.decode();
}

export async function handleReport(request: Request, env: Env) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  // Rate limit before reading a byte, then cap the body as it streams in.
  if (!(await env.REPORT_LIMIT.limit({ key: request.headers.get('cf-connecting-ip') ?? 'unknown' })).success) return json({ error: 'Too many reports, try again in a minute' }, 429);
  if (env.REPORT_GLOBAL_LIMIT && !(await env.REPORT_GLOBAL_LIMIT.limit({ key: 'global' })).success) return json({ error: 'Too many reports, try again in a minute' }, 429);
  let report: ReturnType<typeof parseReport>;
  try {
    report = parseReport(JSON.parse(await readBoundedText(request, MAX_BODY)));
  } catch { return json({ error: 'Invalid report' }, 400); }
  const ref = [...crypto.getRandomValues(new Uint8Array(3))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  try {
    let screenshotUrl: string | undefined;
    if (report.screenshot) screenshotUrl = await github(env, 'PUT', `contents/screenshots/${ref}.png`, { message: `Report ${ref} screenshot`, content: report.screenshot.slice('data:image/png;base64,'.length) })
      .then(result => `${result.content.html_url}?raw=true`, () => undefined);
    await github(env, 'POST', 'issues', issue(report, ref, screenshotUrl));
  } catch { return json({ error: 'Could not file the report' }, 502); }
  return json({ ref });
}

export async function handleTelemetry(request: Request, env: Env) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  // IP is used only transiently for rate limiting and is never written to storage.
  if (env.TELEMETRY_LIMIT && !(await env.TELEMETRY_LIMIT.limit({ key: request.headers.get('cf-connecting-ip') ?? 'unknown' })).success) return json({ error: 'Rate limit exceeded' }, 429);
  if (env.TELEMETRY_GLOBAL_LIMIT && !(await env.TELEMETRY_GLOBAL_LIMIT.limit({ key: 'global' })).success) return json({ error: 'Rate limit exceeded' }, 429);
  let batch: ReturnType<typeof validateTelemetryBatch>;
  try {
    batch = validateTelemetryBatch(JSON.parse(await readBoundedText(request, TELEMETRY_MAX_BODY)));
  } catch { return json({ error: 'Invalid telemetry payload' }, 400); }
  if (env.TELEMETRY_DB) {
    const now = Date.now();
    const minTs = now - 86_400_000;
    const maxTs = now + 300_000;
    const insert = env.TELEMETRY_DB.prepare(
      'INSERT OR IGNORE INTO telemetry_events (batch_id, seq, ts, day, install_id, session_id, version, commit_sha, os, arch, event, props) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const statements = batch.events.map((item, seq) => {
      const ts = Math.min(maxTs, Math.max(minTs, item.ts));
      const day = new Date(ts).toISOString().slice(0, 10);
      return insert.bind(
        batch.batchId,
        seq,
        ts,
        day,
        batch.installId,
        batch.sessionId,
        batch.system.version,
        batch.system.commit,
        batch.system.os,
        batch.system.arch,
        item.event,
        JSON.stringify(item.props ?? {}),
      );
    });
    try { await env.TELEMETRY_DB.batch(statements); }
    catch { return json({ error: 'Telemetry unavailable' }, 502); }
  }
  return new Response(null, { status: 204 });
}

async function handleSite(request: Request, env: Env) {
  const { pathname } = new URL(request.url);
  if (pathname === '/api/report') return handleReport(request, env);
  if (pathname === '/api/telemetry') return handleTelemetry(request, env);
  return pathname.startsWith('/api/') ? json({ error: 'Not found' }, 404) : env.ASSETS.fetch(request);
}

export default {
  fetch(request: Request, env: Env) {
    return withAgentEdge(request, env, (request) => handleSite(request, env));
  },
};
