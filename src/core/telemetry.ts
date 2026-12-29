import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SystemInfo } from '../shared/api.ts';
import {
  clampInt,
  classifyErrorKind,
  normalizeClientId,
  normalizeMcpTool,
  normalizeSystem,
  TELEMETRY_MAX_EVENTS,
  TELEMETRY_URL,
  validateEventProps,
  type TelemetryEvent,
  type TelemetryEventName,
  type TelemetryProps,
  type TelemetryState,
} from '../shared/telemetry.ts';

type PersistedConfig = { installId: string; enabled: boolean; decided: boolean };
type ConfigReadResult = { kind: 'missing' } | { kind: 'ok'; config: PersistedConfig } | { kind: 'corrupt' };
type McpBucket = { tool: string; client_id: string; profile: 'default' | 'core' | 'code'; calls: number; errors: number; totalMs: number; maxMs: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FLUSH_INTERVAL_MS = 60_000;
const HEARTBEAT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_QUEUE = 100;
const MAX_ERROR_EVENTS = 50;
const MAX_CONFIG_BYTES = 4096;

export function isTelemetryEnvDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.CHORT_TELEMETRY ?? '').trim().toLowerCase();
  const dnt = (env.DO_NOT_TRACK ?? '').trim().toLowerCase();
  return flag === '0' || flag === 'false' || flag === 'off' || flag === 'no' || dnt === '1' || dnt === 'true';
}

export function telemetryConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CHORT_TELEMETRY_CONFIG) return env.CHORT_TELEMETRY_CONFIG;
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'chort', 'telemetry.json');
  if (process.platform === 'win32') return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'chort', 'telemetry.json');
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'chort', 'telemetry.json');
}

// Only ENOENT counts as a fresh install; any symlink, oversized file, or unreadable/corrupt file fails CLOSED.
async function readConfig(path: string): Promise<ConfigReadResult> {
  try {
    const dirStat = await lstat(dirname(path));
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return { kind: 'corrupt' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' };
    return { kind: 'corrupt' };
  }
  try {
    const st = await lstat(path);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_CONFIG_BYTES) return { kind: 'corrupt' };
    const raw = JSON.parse(await readFile(path, 'utf8')) as Partial<PersistedConfig>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'corrupt' };
    if (typeof raw.enabled !== 'boolean' || typeof raw.decided !== 'boolean') return { kind: 'corrupt' };
    if (typeof raw.installId !== 'string' || !UUID.test(raw.installId)) return { kind: 'corrupt' };
    return {
      kind: 'ok',
      config: {
        installId: raw.installId.toLowerCase(),
        enabled: raw.enabled,
        decided: raw.decided,
      },
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' };
    return { kind: 'corrupt' };
  }
}

async function writeConfig(path: string, config: PersistedConfig): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const dirStat = await lstat(dir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw Error('Unsafe telemetry config directory');
  try {
    const existing = await lstat(path);
    if (existing.isSymbolicLink() || !existing.isFile()) throw Error('Unsafe telemetry config file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temp = join(dir, `.telemetry-${crypto.randomUUID()}.tmp`);
  let created = false;
  try {
    const handle = await open(temp, 'wx', 0o600);
    created = true;
    try {
      await handle.writeFile(JSON.stringify(config, null, 2) + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path);
    created = false;
  } finally {
    if (created) await unlink(temp).catch(() => {});
  }
}

export type TelemetryOptions = {
  system: SystemInfo;
  dev?: boolean;
  packaged?: boolean;
  configPath?: string;
  url?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  fetch?: typeof globalThis.fetch;
  flushIntervalMs?: number;
  heartbeatIntervalMs?: number;
};

export function createTelemetry(options: TelemetryOptions) {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const sendFetch = options.fetch ?? globalThis.fetch;
  const configPath = options.configPath ?? telemetryConfigPath(env);
  const explicitUrl = options.url ?? env.CHORT_TELEMETRY_URL;
  const endpoint = explicitUrl || TELEMETRY_URL;
  const lockedByEnv = isTelemetryEnvDisabled(env);
  const forcedOn = (env.CHORT_TELEMETRY ?? '').trim() === '1';
  const isTest = Boolean(env.VITEST) || env.NODE_ENV === 'test';
  // Under a test runner, never hit the default production telemetry URL even if a test overrides `env: {}`.
  const blockedProdInTest = (Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test') && !explicitUrl && !options.fetch;
  const packaged = options.packaged ?? env.CHORT_TELEMETRY_PACKAGED === '1';
  const hasExplicitConfig = Boolean(options.configPath || env.CHORT_TELEMETRY_CONFIG);
  // Only packaged production builds (or explicit test/dev overrides) touch production telemetry or send over the network.
  const transportAllowed = !lockedByEnv && !blockedProdInTest && (Boolean(explicitUrl) || forcedOn || (!isTest && options.dev === false && packaged));
  const diskAllowed = hasExplicitConfig || (!isTest && (packaged || forcedOn || Boolean(explicitUrl)));

  const system = normalizeSystem(options.system);
  const sessionId = crypto.randomUUID();
  const startedAt = now();
  let config: PersistedConfig = { installId: crypto.randomUUID(), enabled: !lockedByEnv, decided: false };
  let generation = 0;
  let writeChain: Promise<void> = Promise.resolve();
  let queue: TelemetryEvent[] = [];
  const mcpBuckets = new Map<string, McpBucket>();
  const seenSessionFeatures = new Set<string>();
  const seenSessionOpens = new Set<string>();
  let errorEventsSent = 0;
  let apiCalls = 0;
  let mcpCalls = 0;
  let mcpErrors = 0;
  let docCommits = 0;
  let flushing: Promise<void> | null = null;
  const activeAborts = new Set<AbortController>();
  let closed = false;

  const abortAll = () => {
    for (const ac of activeAborts) ac.abort();
    activeAborts.clear();
  };

  const isActive = () => !lockedByEnv && config.enabled;
  const canSendNow = () => !closed && transportAllowed && isActive() && config.decided;

  const clearBuffers = () => {
    queue = [];
    mcpBuckets.clear();
    seenSessionFeatures.clear();
    seenSessionOpens.clear();
    errorEventsSent = 0;
    apiCalls = 0;
    mcpCalls = 0;
    mcpErrors = 0;
    docCommits = 0;
  };

  const persistStrict = (next: PersistedConfig, expectedGen: number): Promise<void> => {
    if (!diskAllowed) {
      if (expectedGen === generation) config = next;
      return Promise.resolve();
    }
    const job = writeChain.catch(() => {}).then(async () => {
      if (expectedGen !== generation) return;
      await writeConfig(configPath, next);
      if (expectedGen === generation) config = next;
    });
    writeChain = job.catch(() => {});
    return job;
  };

  const drainMcpIntoQueue = () => {
    if (!mcpBuckets.size) return;
    const ts = Math.trunc(now());
    for (const bucket of mcpBuckets.values()) {
      pushEvent('mcp_batch', {
        tool: bucket.tool,
        client_id: bucket.client_id,
        profile: bucket.profile,
        calls: clampInt(bucket.calls, 1, 100_000),
        errors: clampInt(bucket.errors, 0, 100_000),
        avg_ms: clampInt(bucket.calls ? Math.round(bucket.totalMs / bucket.calls) : 0, 0, 3_600_000),
        max_ms: clampInt(Math.round(bucket.maxMs), 0, 3_600_000),
      }, ts);
    }
    mcpBuckets.clear();
  };

  function pushEvent(event: TelemetryEventName, rawProps?: TelemetryProps, ts = now()) {
    if (!isActive() || closed) return;
    let props: TelemetryProps | undefined;
    try { props = validateEventProps(event, rawProps); } catch { return; }
    queue.push({ event, ts: Math.max(0, Math.trunc(ts)), ...(props ? { props } : {}) });
    if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
  }

  async function sendBatch(batch: TelemetryEvent[], timeoutMs: number, expectedGen: number): Promise<void> {
    if (!batch.length || generation !== expectedGen || !isActive() || !config.decided) return;
    // Re-check disk before sending: missing, corrupt, or disabled on disk halts sending immediately.
    if (diskAllowed) {
      const disk = await readConfig(configPath);
      if (disk.kind !== 'ok' || !disk.config.enabled || !disk.config.decided) {
        config = disk.kind === 'ok' ? disk.config : { ...config, enabled: false, decided: true };
        clearBuffers();
        return;
      }
    }
    if (generation !== expectedGen || !isActive() || !config.decided) return;
    const ac = new AbortController();
    activeAborts.add(ac);
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      await sendFetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: ac.signal,
        body: JSON.stringify({
          batchId: crypto.randomUUID(),
          installId: config.installId,
          sessionId,
          system,
          events: batch,
        }),
      });
    } catch {
      // Offline or aborted: silently drop to avoid impacting local work.
    } finally {
      clearTimeout(timer);
      activeAborts.delete(ac);
    }
  }

  async function flush(timeoutMs = 4_000): Promise<void> {
    if (!canSendNow()) {
      if (!isActive()) clearBuffers();
      return;
    }
    const gen = generation;
    while (flushing) await flushing;
    // Re-check consent & generation after awaiting all prior flushes.
    if (!canSendNow() || generation !== gen) {
      if (!isActive()) clearBuffers();
      return;
    }
    drainMcpIntoQueue();
    if (!queue.length) return;
    const batch = queue.splice(0, TELEMETRY_MAX_EVENTS);
    const run = sendBatch(batch, timeoutMs, gen);
    flushing = run;
    try { await run; } finally { if (flushing === run) flushing = null; }
  }

  const flushTimer = setInterval(() => { void flush(); }, options.flushIntervalMs ?? FLUSH_INTERVAL_MS);
  flushTimer.unref?.();
  const heartbeatTimer = setInterval(() => {
    if (!canSendNow()) return;
    pushEvent('app_heartbeat', {
      uptime_s: clampInt(Math.round((now() - startedAt) / 1000), 0, 31_536_000),
      api_calls: clampInt(apiCalls, 0, 10_000_000),
      mcp_calls: clampInt(mcpCalls, 0, 10_000_000),
      mcp_errors: clampInt(mcpErrors, 0, 10_000_000),
      doc_commits: clampInt(docCommits, 0, 10_000_000),
    });
    void flush();
  }, options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();

  async function applyDecision(enabled: boolean): Promise<TelemetryState> {
    const gen = ++generation;
    if (lockedByEnv) {
      abortAll();
      clearBuffers();
      return { enabled: false, decided: true, lockedByEnv: true };
    }
    const next: PersistedConfig = { installId: config.installId, enabled, decided: true };
    if (!enabled) {
      // Immediately halt and discard before awaiting disk so zero events can slip out.
      config = next;
      abortAll();
      clearBuffers();
    }
    await persistStrict(next, gen);
    if (enabled && gen === generation) void flush();
    return { enabled: config.enabled, decided: config.decided, lockedByEnv: false };
  }

  return {
    async init() {
      if (!diskAllowed) {
        // Dev/test with no explicit config: never read or modify production telemetry.json.
        config = { installId: crypto.randomUUID(), enabled: false, decided: true };
        clearBuffers();
        return;
      }
      const res = await readConfig(configPath);
      if (res.kind === 'corrupt') {
        // Fail closed on corrupt/unreadable/symlink config — never silently re-enable telemetry.
        config = { installId: crypto.randomUUID(), enabled: false, decided: true };
        clearBuffers();
        return;
      }
      if (res.kind === 'ok') {
        config = res.config;
      } else {
        // Fresh install: always start undecided so zero events leave until the user answers onboarding/notice.
        const gen = generation;
        config = { installId: crypto.randomUUID(), enabled: true, decided: false };
        if (!lockedByEnv) await persistStrict(config, gen).catch(() => {});
      }
      if (!isActive()) clearBuffers();
    },
    state(): TelemetryState {
      return { enabled: isActive(), decided: lockedByEnv ? true : config.decided, lockedByEnv };
    },
    decide: applyDecision,
    setEnabled: applyDecision,
    track(event: TelemetryEventName, props?: TelemetryProps) {
      if (!isActive() || closed) return;
      if (event.endsWith('_error') || event.endsWith('_crash')) {
        if (errorEventsSent >= MAX_ERROR_EVENTS) return;
        errorEventsSent++;
      }
      pushEvent(event, props);
      if (canSendNow() && queue.length >= TELEMETRY_MAX_EVENTS) void flush();
    },
    trackFeatureOnce(feature: string) {
      if (!isActive() || closed || seenSessionFeatures.has(feature)) return;
      seenSessionFeatures.add(feature);
      this.track('feature_used', { feature });
    },
    trackFileOpenedOnce(file: string, kind: 'draft' | 'code', by: 'editor' | 'agent') {
      if (!isActive() || closed) return;
      const key = `${file}\0${by}`;
      if (seenSessionOpens.has(key)) return;
      if (seenSessionOpens.size < 1_000) seenSessionOpens.add(key);
      this.track('file_opened', { kind, by });
    },
    recordApiCall() { if (isActive() && !closed) apiCalls++; },
    recordCommit() { if (isActive() && !closed) docCommits++; },
    recordMcp(tool: string, clientId: string, profile: 'default' | 'core' | 'code', durationMs: number, error?: unknown) {
      if (!isActive() || closed) return;
      mcpCalls++;
      if (error !== undefined) mcpErrors++;
      const safeTool = normalizeMcpTool(tool);
      const safeClient = normalizeClientId(clientId);
      const clampedMs = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
      const key = `${safeTool}\0${safeClient}\0${profile}`;
      const existing = mcpBuckets.get(key);
      if (existing) {
        existing.calls++;
        if (error !== undefined) existing.errors++;
        existing.totalMs += clampedMs;
        if (clampedMs > existing.maxMs) existing.maxMs = clampedMs;
      } else {
        mcpBuckets.set(key, { tool: safeTool, client_id: safeClient, profile, calls: 1, errors: error !== undefined ? 1 : 0, totalMs: clampedMs, maxMs: clampedMs });
      }
      if (error !== undefined) {
        this.track('mcp_error', { tool: safeTool, client_id: safeClient, profile, error_kind: classifyErrorKind(error) });
      }
    },
    flush,
    dispose() {
      closed = true;
      clearInterval(flushTimer);
      clearInterval(heartbeatTimer);
      abortAll();
      clearBuffers();
    },
    async close() {
      if (closed) return;
      const shouldSendStop = canSendNow();
      if (shouldSendStop) drainMcpIntoQueue();
      closed = true;
      clearInterval(flushTimer);
      clearInterval(heartbeatTimer);
      abortAll();
      if (shouldSendStop) {
        const stopEvent: TelemetryEvent = {
          event: 'app_stop',
          ts: Math.max(0, Math.trunc(now())),
          props: {
            uptime_s: clampInt(Math.round((now() - startedAt) / 1000), 0, 31_536_000),
            api_calls: clampInt(apiCalls, 0, 10_000_000),
            mcp_calls: clampInt(mcpCalls, 0, 10_000_000),
            mcp_errors: clampInt(mcpErrors, 0, 10_000_000),
            doc_commits: clampInt(docCommits, 0, 10_000_000),
          },
        };
        // Prioritize app_stop + most recent events within one single 1s shutdown budget so Electron never hits its 5s save dialog.
        const finalBatch = [stopEvent, ...queue.slice(-(TELEMETRY_MAX_EVENTS - 1))];
        queue = [];
        await Promise.race([
          sendBatch(finalBatch, 1_000, generation),
          new Promise<void>(resolve => setTimeout(resolve, 1_000)),
        ]);
      } else {
        clearBuffers();
      }
      await Promise.race([writeChain.catch(() => {}), new Promise<void>(resolve => setTimeout(resolve, 500))]);
    },
  };
}

export type Telemetry = ReturnType<typeof createTelemetry>;
