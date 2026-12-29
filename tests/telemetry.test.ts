import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  classifyErrorKind,
  normalizeApiMethod,
  normalizeBrowserName,
  normalizeClientId,
  normalizeExportFormat,
  normalizeMcpTool,
  normalizeSystem,
  normalizeTemplate,
  TELEMETRY_MAX_BODY,
  validateClientEvent,
  validateTelemetryBatch,
} from '../src/shared/telemetry.ts';
import { createTelemetry } from '../src/core/telemetry.ts';
import { createHttp } from '../src/core/http.ts';
import { createApi } from '../src/core/api.ts';
import worker, { type Env } from '../site/worker.ts';

const system = { version: '0.2.5', commit: 'abc1234', os: 'macOS 15', arch: 'arm64' };
const batchId = '99999999-8888-4777-8666-555555555555';
const installId = '11111111-2222-4333-8444-555555555555';
const sessionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const CANARY = 'SENTINEL_ACME_MERGER_SECRET';

async function stubReceiver(delayMs = 0) {
  const batches: unknown[] = [];
  const rawBodies: string[] = [];
  const server = createServer(async (req: IncomingMessage, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    rawBodies.push(raw);
    batches.push(JSON.parse(raw));
    res.writeHead(204);
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/telemetry`,
    batches,
    rawBodies,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

describe('strict closed-enum telemetry schema (zero freeform text)', () => {
  it('normalizes every dynamic value into closed enums so canary strings can never survive', () => {
    expect(classifyErrorKind(Object.assign(new Error(`ENOENT: open '/Users/alice/My Projects/${CANARY}.chort'`), { code: 'ENOENT' }))).toBe('ENOENT');
    expect(classifyErrorKind(new Error(`Choose a file: ${CANARY}.chort, Secret.chort`))).toBe('Error');
    expect(classifyErrorKind(new Error(`Unknown file "${CANARY}.chort"`))).toBe('NotFoundError');
    expect(classifyErrorKind(new Error('External edit conflicts with an unsaved commit'))).toBe('ConflictError');
    expect(classifyErrorKind(new Error(`CustomError ${CANARY}`))).toBe('Error');
    expect(classifyErrorKind(Object.assign(new Error('x'), { name: CANARY, code: CANARY }))).toBe('Error');
    expect(normalizeApiMethod(`/api/${CANARY}?x=1`)).toBe('unknown');
    expect(normalizeMcpTool(`tool_${CANARY}`)).toBe('unknown');
    expect(normalizeClientId(CANARY)).toBe('agent');
    expect(normalizeExportFormat(CANARY)).toBe('other');
    expect(normalizeTemplate(CANARY)).toBe('other');
    expect(normalizeBrowserName(`/opt/corp/${CANARY}-browser`)).toBe('other');
    expect(normalizeBrowserName('Google Chrome')).toBe('chrome');
    expect(normalizeSystem({ version: '0.2.5', commit: 'abc1234', os: `macOS 15.6.1 (${CANARY})`, arch: 'arm64' })).toEqual({
      version: '0.2.5',
      commit: 'abc1234',
      os: 'macOS 15',
      arch: 'arm64',
    });
  });

  it('rejects any freeform keys, error_msg, error_stack, unknown enums, floats, or extreme numbers', () => {
    const valid = validateTelemetryBatch({
      batchId,
      installId,
      sessionId,
      system,
      events: [{
        event: 'app_start',
        ts: Date.now(),
        props: { mode: 'desktop', browser_found: true, browser_name: 'chrome', draft_files: 3, code_files: 1, connected_agents_count: 2 },
      }],
    });
    expect(valid.events).toHaveLength(1);
    expect(validateClientEvent({ event: 'onboarding_step', props: { step: 0 } })).toEqual({ event: 'onboarding_step', props: { step: 0 } });
    // Freeform text / unknown keys rejected on both client and server schemas.
    expect(() => validateClientEvent({ event: 'feature_used', props: { feature: CANARY } })).toThrow();
    expect(() => validateClientEvent({ event: 'feature_used', props: { feature: 'shader', prompt: CANARY } })).toThrow();
    expect(() => validateClientEvent({ event: 'renderer_error', props: { source: 'window', error_kind: 'TypeError', error_msg: CANARY } })).toThrow();
    expect(() => validateClientEvent({ event: 'renderer_error', props: { source: 'window', error_kind: 'TypeError', error_stack: CANARY } })).toThrow();
    expect(() => validateClientEvent({ event: 'app_start', props: { mode: 'desktop' } })).toThrow();
    expect(() => validateTelemetryBatch({ batchId, installId, sessionId, system, events: [{ event: 'mcp_error', ts: 1, props: { tool: 'write_html', client_id: 'claude-code', profile: 'default', error_kind: 'Error', error_msg: CANARY } }] })).toThrow();
    expect(() => validateTelemetryBatch({ batchId, installId, sessionId, system, events: [{ event: 'desktop_core_crash', ts: 1, props: { exit_code: 1, error_msg: CANARY } }] })).toThrow();
    expect(() => validateTelemetryBatch({ batchId, installId, sessionId, system, events: [{ event: 'onboarding_step', ts: 1, props: { step: 1e308 } }] })).toThrow();
    expect(() => validateTelemetryBatch({ batchId, installId, sessionId, system, events: [{ event: 'onboarding_step', ts: 1, props: { step: 1.5 } }] })).toThrow();
    expect(() => validateTelemetryBatch({ batchId, installId, sessionId, system, events: [{ event: 'onboarding_step', ts: 1, props: { step: 99 } }] })).toThrow();
    expect(() => validateTelemetryBatch({ batchId: 'bad', installId, sessionId, system, events: [{ event: 'onboarding_step', ts: 1, props: { step: 0 } }] })).toThrow();
  });
});

describe('core telemetry consent, privacy, and resilience', () => {
  const tempDirs: string[] = [];
  afterEach(async () => {
    while (tempDirs.length) {
      const dir = tempDirs.pop()!;
      await chmod(dir, 0o700).catch(() => {});
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function tempConfig() {
    const dir = await mkdtemp(join(tmpdir(), 'chort-telemetry-'));
    tempDirs.push(dir);
    return { dir, configPath: join(dir, 'telemetry.json') };
  }

  it('holds events on fresh install, writes 0600 config, and sends zero requests when opted out', async () => {
    const receiver = await stubReceiver();
    const { configPath } = await tempConfig();
    try {
      const telemetry = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
      await telemetry.init();
      expect(telemetry.state()).toEqual({ enabled: true, decided: false, lockedByEnv: false });
      expect((await stat(configPath)).mode & 0o777).toBe(0o600);

      telemetry.track('onboarding_step', { step: 0 });
      await telemetry.flush();
      expect(receiver.batches).toHaveLength(0);

      expect(await telemetry.decide(false)).toEqual({ enabled: false, decided: true, lockedByEnv: false });
      telemetry.track('file_created', { kind: 'draft', template: 'blank' });
      await telemetry.flush();
      await telemetry.close();
      expect(receiver.batches).toHaveLength(0);

      // Next launch remembers opt-out and sends nothing.
      const second = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
      await second.init();
      expect(second.state()).toEqual({ enabled: false, decided: true, lockedByEnv: false });
      second.track('onboarding_step', { step: 1 });
      await second.close();
      expect(receiver.batches).toHaveLength(0);
    } finally {
      await receiver.close();
    }
  });

  it('never leaks canary strings through recordMcp or errors and aggregates MCP calls cleanly', async () => {
    const receiver = await stubReceiver();
    const { configPath } = await tempConfig();
    try {
      const telemetry = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
      await telemetry.init();
      telemetry.recordMcp('write_html', 'claude-code', 'default', 40);
      telemetry.recordMcp('write_html', 'claude-code', 'default', 120, new Error(`Unknown file "${CANARY}.chort"`));
      telemetry.recordMcp(CANARY, CANARY, 'default', 10, new Error(`Secret ${CANARY}`));
      await telemetry.flush();
      expect(receiver.batches).toHaveLength(0);

      await telemetry.decide(true);
      await telemetry.flush();
      expect(receiver.batches).toHaveLength(1);
      expect(receiver.rawBodies.join('')).not.toContain(CANARY);
      const batch = receiver.batches[0] as { batchId: string; installId: string; events: { event: string; props?: Record<string, unknown> }[] };
      expect(batch.batchId).toMatch(/^[0-9a-f-]+$/);
      expect(batch.events.map(e => e.event)).toEqual(['mcp_error', 'mcp_error', 'mcp_batch', 'mcp_batch']);
      expect(batch.events[0].props).toEqual({ tool: 'write_html', client_id: 'claude-code', profile: 'default', error_kind: 'NotFoundError' });
      expect(batch.events[1].props).toEqual({ tool: 'unknown', client_id: 'agent', profile: 'default', error_kind: 'Error' });
      expect(batch.events[2].props).toMatchObject({ tool: 'write_html', client_id: 'claude-code', calls: 2, errors: 1, avg_ms: 80, max_ms: 120 });

      await telemetry.close();
      expect(receiver.batches).toHaveLength(2);
      const stopBatch = receiver.batches[1] as { events: { event: string; props?: Record<string, unknown> }[] };
      expect(stopBatch.events[0].event).toBe('app_stop');
      expect(stopBatch.events[0].props?.mcp_calls).toBe(3);
      expect(stopBatch.events[0].props?.mcp_errors).toBe(2);
    } finally {
      await receiver.close();
    }
  });

  it('fails closed on corrupt, empty, or symlinked config and surfaces persistence errors', async () => {
    const receiver = await stubReceiver();
    const { dir, configPath } = await tempConfig();
    try {
      // Empty / corrupt config and invalid installId both fail closed.
      await writeFile(configPath, '');
      const corrupt = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
      await corrupt.init();
      expect(corrupt.state()).toEqual({ enabled: false, decided: true, lockedByEnv: false });
      corrupt.track('onboarding_step', { step: 0 });
      await corrupt.close();
      expect(receiver.batches).toHaveLength(0);

      await writeFile(configPath, JSON.stringify({ installId: 'not-a-uuid', enabled: true, decided: true }));
      const badId = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
      await badId.init();
      expect(badId.state()).toEqual({ enabled: false, decided: true, lockedByEnv: false });
      await badId.close();
      expect(receiver.batches).toHaveLength(0);

      // Deleted config file halts sending on next flush.
      await writeFile(configPath, JSON.stringify({ installId, enabled: true, decided: true }), { mode: 0o600 });
      const deleted = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
      await deleted.init();
      await rm(configPath);
      deleted.track('onboarding_step', { step: 0 });
      await deleted.flush();
      await deleted.close();
      expect(receiver.batches).toHaveLength(0);

      // Symlinked config fails closed.
      const target = join(dir, 'target.json');
      await writeFile(target, JSON.stringify({ installId, enabled: true, decided: true }));
      const linkPath = join(dir, 'link.json');
      await symlink(target, linkPath);
      const linked = createTelemetry({ system, dev: false, packaged: true, configPath: linkPath, url: receiver.url, env: {} });
      await linked.init();
      expect(linked.state()).toEqual({ enabled: false, decided: true, lockedByEnv: false });
      await linked.close();
      expect(receiver.batches).toHaveLength(0);

      // Unwritable folder rejects decide(false) instead of silently succeeding.
      const lockedDir = join(dir, 'readonly');
      await mkdtemp(join(dir, 'tmp-'));
      await writeFile(join(dir, 'blocker'), 'x');
      const blocked = createTelemetry({ system, dev: false, packaged: true, configPath: join(dir, 'blocker', 'telemetry.json'), url: receiver.url, env: {} });
      await expect(blocked.decide(false)).rejects.toThrow();
      await blocked.close();
      void lockedDir;
    } finally {
      await receiver.close();
    }
  });

  it('sends zero subsequent batches after opting out mid-flush or from another process', async () => {
    const receiver = await stubReceiver(80);
    const { configPath } = await tempConfig();
    try {
      const a = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
      await a.init();
      await a.decide(true);

      // Queue one event, start flush, queue another, then disable immediately.
      a.track('onboarding_step', { step: 0 });
      const firstFlush = a.flush();
      a.track('onboarding_step', { step: 1 });
      const secondFlush = a.flush();
      await a.setEnabled(false);
      await Promise.allSettled([firstFlush, secondFlush]);
      expect(receiver.batches).toHaveLength(0);
      await a.close();

      // Multi-process opt-out: process B opts out on disk; process A re-reads disk and sends nothing.
      const p1 = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
      const p2 = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
      await p1.init();
      await p1.decide(true);
      await p2.init();
      await p2.setEnabled(false);
      p1.track('onboarding_step', { step: 2 });
      await p1.flush();
      expect(receiver.batches).toHaveLength(0);
      await p1.close();
      await p2.close();
    } finally {
      await receiver.close();
    }
  });

  it('respects DO_NOT_TRACK without clobbering disk, never hits prod under Vitest, and caps shutdown time on hanging network', async () => {
    const { configPath } = await tempConfig();
    await writeFile(configPath, JSON.stringify({ installId, enabled: true, decided: true }), { mode: 0o600 });
    const globalFetch = vi.spyOn(globalThis, 'fetch');
    try {
      const dnt = createTelemetry({ system, dev: false, packaged: true, configPath, env: { DO_NOT_TRACK: '1' } });
      await dnt.init();
      expect(dnt.state()).toEqual({ enabled: false, decided: true, lockedByEnv: true });
      await dnt.close();
      // Disk still holds the user's own setting rather than being overwritten by a one-off env var.
      // Even with env: {} (stripping VITEST) and no url/fetch override, Vitest must never hit the default production URL.
      const next = createTelemetry({ system, dev: false, packaged: true, configPath, env: {} });
      await next.init();
      expect(next.state()).toEqual({ enabled: true, decided: true, lockedByEnv: false });
      await next.close();
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      globalFetch.mockRestore();
    }

    // Hanging fetch: close() must finish within ~1.2s (never triggering Electron's 5s quit warning).
    const hanging = createTelemetry({
      system,
      dev: false,
      packaged: true,
      configPath,
      url: 'http://127.0.0.1:9/telemetry',
      env: {},
      fetch: ((_url: unknown, init?: RequestInit) => new Promise((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new Error('aborted')));
      })) as typeof fetch,
    });
    await hanging.init();
    const t0 = Date.now();
    await hanging.close();
    expect(Date.now() - t0).toBeLessThan(1_800);
  });

  it('deduplicates file_opened per file and actor kind within a session', async () => {
    const receiver = await stubReceiver();
    const { configPath } = await tempConfig();
    try {
      const telemetry = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
      await telemetry.init();
      await telemetry.decide(true);
      telemetry.trackFileOpenedOnce('App.chort', 'draft', 'agent');
      telemetry.trackFileOpenedOnce('App.chort', 'draft', 'agent');
      telemetry.trackFileOpenedOnce('App.chort', 'draft', 'editor');
      telemetry.trackFileOpenedOnce('Site.chort-code', 'code', 'agent');
      telemetry.trackFileOpenedOnce('Site.chort-code', 'code', 'agent');
      await telemetry.flush();
      expect(receiver.batches).toHaveLength(1);
      const events = (receiver.batches[0] as { events: { event: string; props?: Record<string, unknown> }[] }).events;
      expect(events.map(e => ({ event: e.event, props: e.props }))).toEqual([
        { event: 'file_opened', props: { kind: 'draft', by: 'agent' } },
        { event: 'file_opened', props: { kind: 'draft', by: 'editor' } },
        { event: 'file_opened', props: { kind: 'code', by: 'agent' } },
      ]);
      expect(receiver.rawBodies.join('')).not.toContain('App.chort');
      expect(receiver.rawBodies.join('')).not.toContain('Site.chort-code');
      await telemetry.close();
    } finally {
      await receiver.close();
    }
  });

  it('classifies conflicts, validation, trust, not-found, and browser errors into existing ERROR_KINDS', () => {
    expect(classifyErrorKind(new Error('Write conflict: unseen edits to the same fields'))).toBe('ConflictError');
    expect(classifyErrorKind(new Error('Stale write: expectedRev 3 was refused'))).toBe('ConflictError');
    expect(classifyErrorKind(new Error('Document revision conflict: expected rev 2'))).toBe('ConflictError');
    expect(classifyErrorKind(new Error('Link the trusted repo checkout first'))).toBe('TrustError');
    expect(classifyErrorKind(new Error('write_html did not run: its arguments do not match.'))).toBe('ValidationError');
    expect(classifyErrorKind(new Error('Not a text node: n2. Find a child text ID'))).toBe('ValidationError');
    expect(classifyErrorKind(new Error('Unknown board "hero". Available: main'))).toBe('NotFoundError');
    const proto = new Error('Runtime.callFunctionOn timed out');
    proto.name = 'ProtocolError';
    expect(classifyErrorKind(proto)).toBe('TimeoutError');
    const closed = new Error('Session closed.');
    closed.name = 'ProtocolError';
    expect(classifyErrorKind(closed)).toBe('BrowserError');
  });

  it('requires browser Origin on telemetry.set, telemetry.decide, and telemetry.track', async () => {
    const { configPath } = await tempConfig();
    const receiver = await stubReceiver();
    const telemetry = createTelemetry({ system, dev: false, packaged: true, configPath, url: receiver.url, env: {} });
    await telemetry.init();
    const api = createApi({ root: process.cwd(), port: 1, system, telemetry } as Parameters<typeof createApi>[0]);
    const server = await createHttp({ port: 0, api });
    const port = (server.address() as AddressInfo).port;
    try {
      for (const [method, body] of [
        ['telemetry.set', { enabled: false }],
        ['telemetry.decide', { enabled: true }],
        ['telemetry.track', { event: 'onboarding_step', props: { step: 0 } }],
      ] as const) {
        const res = await fetch(`http://127.0.0.1:${port}/api/${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(403);
      }
      const ok = await fetch(`http://127.0.0.1:${port}/api/telemetry.decide`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify({ enabled: false }),
      });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ enabled: false, decided: true, lockedByEnv: false });
    } finally {
      await telemetry.close();
      await receiver.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('chort.design telemetry Worker', () => {
  afterEach(() => vi.unstubAllGlobals());

  function mockEnv(allowed = Infinity) {
    const rows: unknown[][] = [];
    let calls = 0;
    const env: Env = {
      ASSETS: { fetch: async () => new Response('static') },
      REPORT_LIMIT: { limit: async () => ({ success: true }) },
      TELEMETRY_LIMIT: { limit: async () => ({ success: ++calls <= allowed }) },
      TELEMETRY_GLOBAL_LIMIT: { limit: async () => ({ success: true }) },
      TELEMETRY_DB: {
        prepare: () => ({
          bind: (...values: unknown[]) => ({ bind: () => { throw Error('nested bind'); }, _values: values }),
        }),
        batch: async statements => {
          for (const s of statements as { _values?: unknown[] }[]) rows.push(s._values ?? []);
        },
      },
      GITHUB_TOKEN: 'token',
      REPORT_REPO: 'owner/reports',
    };
    return { env, rows };
  }

  const post = (body: BodyInit, ip = '203.0.113.9') => new Request('https://chort.design/api/telemetry', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
    body,
  });

  it('stores validated closed-enum rows in D1 with batch_id dedup, no IP, and clamped timestamps', async () => {
    const { env, rows } = mockEnv();
    const res = await worker.fetch(post(JSON.stringify({
      batchId,
      installId,
      sessionId,
      system,
      events: [
        { event: 'app_start', ts: 1000, props: { mode: 'desktop', browser_found: true, browser_name: 'chrome', draft_files: 2, code_files: 0, connected_agents_count: 1 } },
        { event: 'desktop_core_crash', ts: Date.now(), props: { exit_code: 1 } },
      ],
    })), env);
    expect(res.status).toBe(204);
    expect(rows).toHaveLength(2);
    expect(rows[0][0]).toBe(batchId);
    expect(rows[0][1]).toBe(0);
    expect(rows[1][1]).toBe(1);
    expect(Number(rows[0][2])).toBeGreaterThan(Date.now() - 90_000_000);
    expect(String(rows[0][3])).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rows[0][4]).toBe(installId);
    expect(rows[0][10]).toBe('app_start');
    expect(JSON.stringify(rows)).not.toContain('203.0.113.9');
  });

  it('rejects malformed UTF-8, freeform fields, oversized bodies, wrong methods, and rate limits', async () => {
    const { env, rows } = mockEnv(4);
    expect((await worker.fetch(new Request('https://chort.design/api/telemetry'), env)).status).toBe(405);
    // Invalid UTF-8 sequence must fail with 400.
    const badUtf8 = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    expect((await worker.fetch(post(badUtf8), env)).status).toBe(400);
    // Freeform error_msg or extra keys must fail with 400.
    expect((await worker.fetch(post(JSON.stringify({ batchId, installId, sessionId, system, events: [{ event: 'renderer_error', ts: Date.now(), props: { source: 'window', error_kind: 'Error', error_msg: CANARY } }] })), env)).status).toBe(400);
    // Oversized body (> 16 KB) must fail with 400.
    expect((await worker.fetch(post('x'.repeat(TELEMETRY_MAX_BODY + 1)), env)).status).toBe(400);
    // Valid event consumes 4th slot, then 5th hits 429.
    expect((await worker.fetch(post(JSON.stringify({ batchId, installId, sessionId, system, events: [{ event: 'onboarding_step', ts: Date.now(), props: { step: 0 } }] })), env)).status).toBe(204);
    expect((await worker.fetch(post(JSON.stringify({ batchId, installId, sessionId, system, events: [{ event: 'onboarding_step', ts: Date.now(), props: { step: 1 } }] })), env)).status).toBe(429);
    expect(rows).toHaveLength(1);
  });
});
