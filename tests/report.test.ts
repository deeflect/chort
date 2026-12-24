import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { captureLogs, recentLogs, sendReport, systemInfo } from '../src/core/report.ts';
import { createApi } from '../src/core/api.ts';
import { createToolRegistry } from '../src/core/tools/registry.ts';
import { githubIssueUrl, validateReport } from '../src/shared/report.ts';
import worker, { type Env } from '../site/worker.ts';

const system = { version: '0.1.0', commit: 'abc1234', os: 'macOS 15.6', arch: 'arm64' };
const png = 'data:image/png;base64,iVBORw0KGgo=';

async function stub(status: number, reply: unknown) {
  const bodies: unknown[] = [];
  const server = createServer(async (req: IncomingMessage, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    bodies.push(JSON.parse(raw));
    res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(reply));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/report`, bodies, close: () => new Promise(resolve => server.close(resolve)) };
}

describe('core report', () => {
  it('validates at the boundary', () => {
    expect(validateReport({ text: '  Canvas froze  ', email: 'a@b.co', screenshot: png })).toEqual({ text: 'Canvas froze', email: 'a@b.co', screenshot: png, crash: undefined });
    for (const bad of [{}, { text: '   ' }, { text: 'x'.repeat(5001) }, { text: 'x', email: 'nope' }, { text: 'x', email: `${'a'.repeat(200)}@b.co` }, { text: 'x', screenshot: 'data:image/jpeg;base64,AA' }, { text: 'x', screenshot: 'data:image/png;base64,PHN2Zz4=' }, { text: 'x', screenshot: 'data:image/png;base64,iVBORw0KGgo\n<script>' }, { text: 'x', screenshot: `${png}${'A'.repeat(4 * 1024 * 1024)}` }, { text: 'x', crash: 'c'.repeat(20_001) }, { text: 'x', crash: 5 }])
      expect(() => validateReport(bad)).toThrow();
  });

  it('posts the report with system and logs only when asked', async () => {
    const server = await stub(200, { ref: 'a1b2c3' });
    try {
      await expect(sendReport({ text: 'Broke', logs: true, crash: 'boom' }, system, 'line', server.url)).resolves.toEqual({ ref: 'a1b2c3' });
      await sendReport({ text: 'Broke', logs: false }, system, 'line', server.url);
      expect(server.bodies).toEqual([{ text: 'Broke', system, logs: 'line', crash: 'boom' }, { text: 'Broke', system }]);
      await expect(sendReport({ text: '' }, system, '', server.url)).rejects.toThrow('1 to 5000');
      expect(server.bodies).toHaveLength(2);
    } finally { await server.close(); }
  });

  it('turns HTTP 5xx and network failures into one message while surfacing 429 and 400', async () => {
    const server = await stub(500, { error: 'secret detail' });
    await expect(sendReport({ text: 'x' }, system, '', server.url)).rejects.toThrow("Couldn't reach chort.design");
    await server.close();
    await expect(sendReport({ text: 'x' }, system, '', server.url)).rejects.toThrow("Couldn't reach chort.design");
    const limited = await stub(429, { error: 'Too many reports.' });
    try { await expect(sendReport({ text: 'x' }, system, '', limited.url)).rejects.toThrow('Too many reports'); } finally { await limited.close(); }
    const bad = await stub(400, { error: 'Invalid email' });
    try { await expect(sendReport({ text: 'x' }, system, '', bad.url)).rejects.toThrow('Invalid email'); } finally { await bad.close(); }
  });

  it('serves redacted logs, system info and sends through the API', async () => {
    captureLogs();
    process.stderr.write(`failed to open ${homedir()}/Documents/chort/a.chort\n`);
    expect(recentLogs()).toContain('failed to open ~/Documents/chort/a.chort');
    expect(recentLogs()).not.toContain(homedir());
    const info = systemInfo(process.cwd(), { version: '1.2.3' });
    expect(info).toMatchObject({ version: '1.2.3', arch: process.arch });
    expect(info.commit).toMatch(/^[0-9a-f]{7,}$/);
    expect(systemInfo('/nonexistent', { version: '1', commit: 'baked12' }).commit).toBe('baked12');
    if (process.platform === 'darwin') expect(info.os).toMatch(/^macOS \d+/);
    const server = await stub(200, { ref: 'ffffff' });
    const previous = process.env.CHORT_REPORT_URL;
    process.env.CHORT_REPORT_URL = server.url;
    try {
      const api = createApi({ root: process.cwd(), port: 1, system } as Parameters<typeof createApi>[0]);
      expect(((await api('report.logs', {})).body as { text: string }).text).toContain('~/Documents');
      expect((await api('report.send', { text: 'Hi', logs: true })).body).toEqual({ ref: 'ffffff' });
      expect((server.bodies[0] as { logs: string }).logs).toContain('~/Documents');
    } finally {
      if (previous === undefined) delete process.env.CHORT_REPORT_URL; else process.env.CHORT_REPORT_URL = previous;
      await server.close();
    }
  });
});

describe('chort.design report Worker', () => {
  afterEach(() => vi.unstubAllGlobals());

  const env = (allowed = Infinity): Env & { calls: number } => {
    const state = { calls: 0 };
    return Object.assign(state, {
      ASSETS: { fetch: async () => new Response('static') },
      REPORT_LIMIT: { limit: async () => ({ success: ++state.calls <= allowed }) },
      GITHUB_TOKEN: 'token', REPORT_REPO: 'owner/reports',
    });
  };
  const post = (body: unknown, ip = '1.2.3.4') => new Request('https://chort.design/api/report', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify(body) });
  const github = () => {
    const calls: { url: string; method: string; body: any }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method!, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(url.includes('/contents/') ? { content: { html_url: 'https://github.com/owner/reports/blob/main/screenshots/x.png' } } : { html_url: 'https://github.com/owner/reports/issues/1' }), { status: 201 });
    });
    return calls;
  };

  it('files an issue with screenshot, crash and logs, and returns only a ref', async () => {
    const calls = github();
    const response = await worker.fetch(post({ text: 'Export hangs\nwhen the board is large', email: 'a@b.co', system, crash: 'Error: ```boom```', logs: 'log line', screenshot: png }), env());
    expect(response.status).toBe(200);
    const reply = await response.json() as { ref: string };
    expect(Object.keys(reply)).toEqual(['ref']);
    expect(reply.ref).toMatch(/^[0-9a-f]{6}$/);
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual([`PUT https://api.github.com/repos/owner/reports/contents/screenshots/${reply.ref}.png`, 'POST https://api.github.com/repos/owner/reports/issues']);
    expect(calls[0].body.content).toBe('iVBORw0KGgo=');
    const { title, body } = calls[1].body;
    expect(title).toBe('Export hangs');
    expect(body).toContain('**Email:** a@b.co');
    expect(body).toContain('**System:** chort 0.1.0 (abc1234) · macOS 15.6 · arm64');
    expect(body).toContain('![screenshot](https://github.com/owner/reports/blob/main/screenshots/x.png?raw=true)');
    expect(body).toContain('````\nError: ```boom```\n````');
    expect(body).toContain('<details><summary>Logs</summary>\n\n```\nlog line\n```\n\n</details>');
  });

  it('keeps @names in reporter text from notifying anyone', async () => {
    const calls = github();
    await worker.fetch(post({ text: '@octocat broke it, cc @team-x', email: 'a@b.co', system }), env());
    const { title, body } = calls[0].body;
    expect(title).toBe('@​octocat broke it, cc @​team-x');
    expect(body).not.toMatch(/@(?=[\w-])(?!b\.co)/);
    expect(body).toContain('**Email:** a@b.co');
  });

  it('rejects bad input with 400 and rate limits per IP', async () => {
    const calls = github();
    for (const bad of [{ text: '' }, { text: 'x' }, { text: 'x', system: { ...system, os: 1 } }, { text: 'x', system, email: 'nope' }]) expect((await worker.fetch(post(bad), env())).status).toBe(400);
    const tooBig = new Request('https://chort.design/api/report', { method: 'POST', body: 'x'.repeat(6 * 1024 * 1024 + 1) });
    expect((await worker.fetch(tooBig, env())).status).toBe(400);
    const limited = env(5);
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await worker.fetch(post({ text: 'x', system }), limited)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(calls).toHaveLength(5);
  });

  it('hides GitHub failures and leaves other paths to static assets', async () => {
    vi.stubGlobal('fetch', async () => new Response('{"message":"Bad credentials"}', { status: 401 }));
    const failed = await worker.fetch(post({ text: 'x', system }), env());
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toMatch(/github|credentials/i);
    expect(await (await worker.fetch(new Request('https://chort.design/guides'), env())).text()).toBe('static');
    expect((await worker.fetch(new Request('https://chort.design/api/report'), env())).status).toBe(405);
  });

  it('enforces the global rate limit across IPs and passes an abort signal to GitHub fetch', async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      signals.push(init.signal);
      return new Response(JSON.stringify({ html_url: 'https://github.com/owner/reports/issues/1' }), { status: 201 });
    });
    let globalCalls = 0;
    const limited: Env = {
      ...env(),
      REPORT_GLOBAL_LIMIT: { limit: async ({ key }) => { expect(key).toBe('global'); return { success: ++globalCalls <= 2 }; } },
    };
    const statuses = [
      (await worker.fetch(post({ text: 'a', system }, '1.1.1.1'), limited)).status,
      (await worker.fetch(post({ text: 'b', system }, '2.2.2.2'), limited)).status,
      (await worker.fetch(post({ text: 'c', system }, '3.3.3.3'), limited)).status,
    ];
    expect(statuses).toEqual([200, 200, 429]);
    expect(signals.every(signal => signal instanceof AbortSignal)).toBe(true);
  });
});

describe('MCP report_issue and GitHub issue URL', () => {
  it('builds a bounded GitHub new-issue URL', () => {
    const short = githubIssueUrl({ title: 'Canvas bug', body: 'Details here', labels: ['bug', 'agent-reported'] });
    expect(short).toContain('https://github.com/deeflect/chort/issues/new?');
    expect(short).toContain('title=Canvas+bug');
    expect(short).toContain('labels=bug%2Cagent-reported');
    const huge = githubIssueUrl({ title: 'Big', body: 'x'.repeat(20_000), labels: ['bug'] });
    expect(huge.length).toBeLessThanOrEqual(6000);
    expect(new URL(huge).searchParams.get('body')).toContain('(truncated to fit URL)');
  });

  it('requires user confirmation before submitting and redacts home paths', async () => {
    const reportSend = vi.fn(async () => ({ ref: 'cafe42' }));
    const agents = { identify: (name?: string) => ({ kind: 'agent' as const, id: 'claude', name: name ?? 'Agent' }), seen: async () => {} };
    const registry = createToolRegistry({ agents, system, reportSend, reportLogs: () => `err in ~/Documents/chort` } as any);

    const draftRes = await registry.call('report_issue', {
      title: 'Export fails on SVG',
      description: `Failed reading ${homedir()}/Documents/chort/demo.chort`,
      toolName: 'export',
      includeLogs: true,
      destination: 'private',
    }, 'Claude Code');
    const draft = JSON.parse(draftRes.text.slice(draftRes.text.indexOf('\n') + 1));
    expect(draft.status).toBe('confirmation_required');
    expect(draft.draftId).toMatch(/^[0-9a-f-]+$/);
    expect(draft.body).toContain('~/Documents/chort/demo.chort');
    expect(draft.body).toContain('err in ~/Documents/chort');
    expect(draft.body).not.toContain(homedir());
    expect(draft.body).toContain('MCP client: Claude Code');
    expect(draft.githubUrl).toContain('https://github.com/deeflect/chort/issues/new?');
    expect(reportSend).not.toHaveBeenCalled();

    await expect(registry.call('report_issue', {
      title: 'Bypass draft',
      description: 'Attempting to send privately without drafting first.',
      destination: 'private',
      confirmed: true,
    }, 'Claude Code')).rejects.toThrow('confirmed: false first');
    expect(reportSend).not.toHaveBeenCalled();

    expect(draft.next[0].args).toEqual({ title: 'Export fails on SVG', description: expect.any(String), destination: 'private', confirmed: true, draftId: draft.draftId });
    const sentRes = await registry.call('report_issue', { ...draft.next[0].args }, 'Claude Code');
    const sent = JSON.parse(sentRes.text.slice(sentRes.text.indexOf('\n') + 1));
    expect(sent).toMatchObject({ status: 'submitted', destination: 'private', ref: 'cafe42' });
    expect(reportSend).toHaveBeenCalledTimes(1);

    // A GitHub draft is filed by the user opening githubUrl, so it names no follow-up call.
    const ghDraft = JSON.parse((t => t.slice(t.indexOf('\n') + 1))((await registry.call('report_issue', { title: 'Grid snap', description: 'Toolbar toggle for grid snapping.' }, 'Codex')).text));
    expect(ghDraft).toMatchObject({ status: 'confirmation_required', destination: 'github', githubUrl: expect.stringContaining('github.com') });
    expect(ghDraft.next).toBeUndefined();
    const ghRes = await registry.call('report_issue', {
      title: 'Add grid snap toggle',
      description: 'Would love a quick toggle in the toolbar for grid snapping.',
      kind: 'feature',
      destination: 'github',
      confirmed: true,
    }, 'Codex');
    const gh = JSON.parse(ghRes.text.slice(ghRes.text.indexOf('\n') + 1));
    expect(gh.status).toBe('ready_to_submit');
    expect(gh.labels).toEqual(['enhancement', 'agent-reported']);
    expect(gh.githubUrl).toContain('labels=enhancement%2Cagent-reported');
  });
});
