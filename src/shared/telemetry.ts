import type { SystemInfo } from './api.ts';

export const TELEMETRY_URL = 'https://chort.design/api/telemetry';
export const TELEMETRY_MAX_BODY = 16 * 1024;
export const TELEMETRY_MAX_EVENTS = 25;

// Closed allowlist of anonymous product and stability events.
// Every property is a closed enum, boolean, or bounded safe integer — never freeform text, error messages, stacks, paths, filenames, prompts, or PII.
export const TELEMETRY_EVENTS = [
  'app_start',
  'app_heartbeat',
  'app_stop',
  'onboarding_step',
  'onboarding_done',
  'agent_connect',
  'mcp_batch',
  'mcp_error',
  'file_created',
  'file_opened',
  'import_used',
  'export_used',
  'design_check',
  'code_action',
  'comment_activity',
  'feature_used',
  'api_error',
  'save_error',
  'worker_crash',
  'code_runner_error',
  'renderer_error',
  'desktop_core_crash',
] as const;

export type TelemetryEventName = typeof TELEMETRY_EVENTS[number];

export const CLIENT_TELEMETRY_EVENTS = new Set<TelemetryEventName>([
  'onboarding_step',
  'onboarding_done',
  'feature_used',
  'renderer_error',
  'code_action',
  'comment_activity',
]);

export const ERROR_KINDS = [
  'ENOENT', 'EACCES', 'EPERM', 'EEXIST', 'ENOSPC', 'EISDIR', 'ENOTDIR',
  'EADDRINUSE', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError',
  'AbortError', 'ZodError', 'TimeoutError', 'ConflictError', 'TrustError',
  'ValidationError', 'NotFoundError', 'BrowserError', 'Error', 'other',
] as const;
export type TelemetryErrorKind = typeof ERROR_KINDS[number];

export const KNOWN_CLIENTS = [
  'claude-code', 'codex', 'antigravity', 'grok', 'opencode', 'gemini-cli',
  'cursor', 'cline', 'windsurf', 'vscode', 'claude-desktop', 'zed', 'agent',
] as const;
export type TelemetryClientId = typeof KNOWN_CLIENTS[number];

export const KNOWN_BROWSERS = [
  'chrome', 'chromium', 'canary', 'arc', 'brave', 'edge', 'bundled', 'other', 'none',
] as const;
export type TelemetryBrowserName = typeof KNOWN_BROWSERS[number];

export const KNOWN_TEMPLATES = ['blank', 'landing', 'dashboard', 'mobile', 'code', 'other'] as const;
export const KNOWN_IMPORT_KINDS = ['paper', 'html', 'url_snapshot', 'css_tokens', 'from_doc'] as const;
export const KNOWN_EXPORT_FORMATS = ['png', 'jpg', 'webp', 'pdf', 'svg', 'mp4', 'webm', 'handoff', 'other'] as const;
export const KNOWN_CODE_ACTIONS = ['setup_inspect', 'setup_open', 'link', 'trust', 'project_mode', 'preview', 'check', 'finish'] as const;
export const KNOWN_FEATURES = ['depth', 'history_diff', 'report_sent', 'update_installed', 'mode_edit', 'mode_review', 'shader', 'motion', 'component'] as const;
export const KNOWN_ARCH = ['arm64', 'x64', 'other'] as const;

export const KNOWN_API_METHODS = [
  'info.get', 'report.logs', 'report.send',
  'files.list', 'files.create', 'files.importFrom', 'files.importPaper', 'files.move', 'files.rename', 'files.duplicate', 'files.archive', 'files.reveal', 'files.unsaved', 'files.export',
  'folders.list', 'folders.create', 'folders.delete', 'agents.list', 'agents.connect', 'history.list', 'history.diff',
  'tokens.importCss', 'tokens.get', 'icons.list', 'fonts.list', 'fonts.info',
  'nodes.check', 'nodes.import', 'nodes.snapshot', 'screens.sync', 'export', 'export.handoff',
  'comments.list', 'depth.status', 'depth.prepare', 'depth.save',
  'code/create', 'code/open', 'code/start', 'code/status', 'code/stop', 'code/restart', 'code/layout', 'code/boards', 'code/capture', 'code/check', 'code/comments', 'code/comment', 'code/reply', 'code/delete-comment', 'code/resolve',
  'code/anchors', 'code/selection', 'code/props', 'code/prop', 'code/style', 'code/text', 'code/tokens', 'code/token', 'code/drift', 'code/origin', 'code/impact', 'code/compare', 'code/to-canvas', 'code/handoff', 'code/promote', 'code/promote-preview',
  'code/setup-inspect', 'code/setup-open', 'code/setup-packages', 'code/link', 'code/trust', 'code/project-mode', 'code/preview', 'code/finish',
  'unknown',
] as const;

export const KNOWN_MCP_TOOLS = [
  'open_file', 'get_basic_info', 'get_tree_summary', 'get_node_info', 'get_computed_styles', 'get_children', 'get_selection',
  'find_nodes', 'get_screenshot', 'get_jsx', 'get_guide', 'get_font_family_info', 'get_tokens', 'get_fill_image',
  'create_artboard', 'write_html', 'update_styles', 'set_text_content', 'set_image', 'set_shader', 'set_motion', 'sync_screens',
  'duplicate_nodes', 'move_nodes', 'delete_nodes', 'archive_nodes', 'rename_nodes', 'set_tokens', 'import_tokens', 'check_design',
  'export', 'export_handoff', 'set_notes', 'import_paper', 'snapshot_url', 'compare_url',
  'list_comment_threads', 'get_comment_thread', 'set_comment_thread_status',
  'create_component', 'create_instance', 'detach_instance', 'manage_states',
  'create_page', 'update_pages', 'arrange_pages', 'list_resources', 'manage_resources',
  'list_checkpoints', 'restore_checkpoint', 'search_icons', 'finish_working_on_nodes', 'report_issue',
  'code_project:boards', 'code_project:selection', 'code_project:capture', 'code_project:screenshot', 'code_project:check', 'code_project:comments', 'code_project:resolve', 'code_project:create', 'code_project:preview', 'code_project:finish',
  'list_boards', 'capture_board', 'check_board', 'list_comments', 'resolve_comment', 'finish_code',
  'unknown',
] as const;

export type TelemetryPropValue = string | number | boolean;
export type TelemetryProps = Record<string, TelemetryPropValue>;
export type TelemetryEvent = { event: TelemetryEventName; ts: number; props?: TelemetryProps };
export type TelemetryBatch = { batchId: string; installId: string; sessionId: string; system: SystemInfo; events: TelemetryEvent[] };
export type TelemetryState = { enabled: boolean; decided: boolean; lockedByEnv: boolean };

type PropSpec =
  | { type: 'enum'; values: ReadonlySet<string>; optional?: true }
  | { type: 'bool'; optional?: true }
  | { type: 'int'; min: number; max: number; optional?: true };

const en = (list: readonly string[], optional?: true): PropSpec => ({ type: 'enum', values: new Set(list), ...(optional ? { optional } : {}) });
const bool = (optional?: true): PropSpec => ({ type: 'bool', ...(optional ? { optional } : {}) });
const int = (min: number, max: number, optional?: true): PropSpec => ({ type: 'int', min, max, ...(optional ? { optional } : {}) });

const ERROR_KIND_SET = new Set<string>(ERROR_KINDS);
const CLIENT_SET = new Set<string>(KNOWN_CLIENTS);
const API_METHOD_SET = new Set<string>(KNOWN_API_METHODS);
const MCP_TOOL_SET = new Set<string>(KNOWN_MCP_TOOLS);
const FORMAT_SET = new Set<string>(KNOWN_EXPORT_FORMATS);
const TEMPLATE_SET = new Set<string>(KNOWN_TEMPLATES);
const ARCH_SET = new Set<string>(KNOWN_ARCH);

const SESSION_COUNTERS: Record<string, PropSpec> = {
  uptime_s: int(0, 31_536_000),
  api_calls: int(0, 10_000_000),
  mcp_calls: int(0, 10_000_000),
  mcp_errors: int(0, 10_000_000),
  doc_commits: int(0, 10_000_000),
};

const EVENT_SPECS: Record<TelemetryEventName, Record<string, PropSpec>> = {
  app_start: {
    mode: en(['desktop', 'cli']),
    browser_found: bool(),
    browser_name: en(KNOWN_BROWSERS),
    draft_files: int(0, 10_000),
    code_files: int(0, 10_000),
    connected_agents_count: int(0, 20),
  },
  app_heartbeat: SESSION_COUNTERS,
  app_stop: SESSION_COUNTERS,
  onboarding_step: { step: int(0, 5) },
  onboarding_done: {
    action: en(['draft', 'open_repo', 'new_code', 'skipped']),
    step: int(0, 5),
    agents_connected: int(0, 20),
  },
  agent_connect: {
    client_id: en(KNOWN_CLIENTS),
    profile: en(['default', 'code']),
    outcome: en(['connected', 'already', 'missing', 'failed']),
  },
  mcp_batch: {
    tool: en(KNOWN_MCP_TOOLS),
    client_id: en(KNOWN_CLIENTS),
    profile: en(['default', 'core', 'code']),
    calls: int(1, 100_000),
    errors: int(0, 100_000),
    avg_ms: int(0, 3_600_000),
    max_ms: int(0, 3_600_000),
  },
  mcp_error: {
    tool: en(KNOWN_MCP_TOOLS),
    client_id: en(KNOWN_CLIENTS),
    profile: en(['default', 'core', 'code']),
    error_kind: en(ERROR_KINDS),
  },
  file_created: {
    kind: en(['draft', 'code']),
    template: en(KNOWN_TEMPLATES),
  },
  file_opened: {
    kind: en(['draft', 'code']),
    by: en(['editor', 'agent']),
  },
  import_used: {
    kind: en(KNOWN_IMPORT_KINDS),
    ok: bool(),
    duration_ms: int(0, 3_600_000),
    error_kind: en(ERROR_KINDS, true),
  },
  export_used: {
    format: en(KNOWN_EXPORT_FORMATS),
    ok: bool(),
    duration_ms: int(0, 3_600_000),
    scale: int(1, 4, true),
    error_kind: en(ERROR_KINDS, true),
  },
  design_check: {
    mobile: bool(),
    issue_count: int(0, 10_000),
    ok: bool(),
  },
  code_action: {
    action: en(KNOWN_CODE_ACTIONS),
    ok: bool(),
    duration_ms: int(0, 3_600_000),
    error_kind: en(ERROR_KINDS, true),
  },
  comment_activity: {
    surface: en(['draft', 'code']),
    action: en(['created', 'reply', 'resolved']),
  },
  feature_used: {
    feature: en(KNOWN_FEATURES),
  },
  api_error: {
    method: en(KNOWN_API_METHODS),
    error_kind: en(ERROR_KINDS),
  },
  save_error: {
    conflict: bool(),
    error_kind: en(ERROR_KINDS),
  },
  worker_crash: {
    reason: en(['disconnected', 'launch_failed']),
  },
  code_runner_error: {
    error_kind: en(ERROR_KINDS),
  },
  renderer_error: {
    source: en(['window', 'rejection', 'react']),
    error_kind: en(ERROR_KINDS),
  },
  desktop_core_crash: {
    exit_code: int(-255, 65_535),
  },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-[a-z0-9.]{1,16})?$/;
const COMMIT_RE = /^(?:[0-9a-f]{7,12}|unknown)$/;
const COARSE_OS_RE = /^(?:macOS \d{1,2}|Windows \d{1,2}|Linux|other)$/;

export function normalizeClientId(id: unknown): TelemetryClientId {
  return typeof id === 'string' && CLIENT_SET.has(id) ? (id as TelemetryClientId) : 'agent';
}

export function normalizeApiMethod(method: unknown): string {
  return typeof method === 'string' && API_METHOD_SET.has(method) ? method : 'unknown';
}

export function normalizeMcpTool(tool: unknown): string {
  return typeof tool === 'string' && MCP_TOOL_SET.has(tool) ? tool : 'unknown';
}

export function normalizeExportFormat(format: unknown): string {
  return typeof format === 'string' && FORMAT_SET.has(format) ? format : 'other';
}

export function normalizeTemplate(template: unknown): string {
  return typeof template === 'string' && TEMPLATE_SET.has(template) ? template : 'other';
}

export function normalizeBrowserName(name: unknown): TelemetryBrowserName {
  if (typeof name !== 'string' || !name.trim()) return 'none';
  const low = name.toLowerCase();
  if (low.includes('bundled')) return 'bundled';
  if (low.includes('canary')) return 'canary';
  if (low.includes('chromium')) return 'chromium';
  if (low.includes('chrome')) return 'chrome';
  if (low.includes('arc')) return 'arc';
  if (low.includes('brave')) return 'brave';
  if (low.includes('edge')) return 'edge';
  return 'other';
}

export function normalizeSystem(sys: Partial<SystemInfo> | undefined): SystemInfo {
  const version = typeof sys?.version === 'string' && VERSION_RE.test(sys.version.trim()) ? sys.version.trim() : '0.0.0';
  const commit = typeof sys?.commit === 'string' && COMMIT_RE.test(sys.commit.trim()) ? sys.commit.trim() : 'unknown';
  const arch = typeof sys?.arch === 'string' && ARCH_SET.has(sys.arch) ? sys.arch : 'other';
  const rawOs = typeof sys?.os === 'string' ? sys.os.trim() : '';
  let os = 'other';
  const mac = /^macOS\s+(\d{1,2})\b/i.exec(rawOs);
  const win = /^Windows\s+(\d{1,2})\b/i.exec(rawOs);
  if (mac) os = `macOS ${mac[1]}`;
  else if (win) os = `Windows ${win[1]}`;
  else if (/^Linux\b/i.test(rawOs)) os = 'Linux';
  return { version, commit, os, arch };
}

// Maps any thrown error to a closed enum category — never inspects or returns freeform message text.
export function classifyErrorKind(error: unknown): TelemetryErrorKind {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && ERROR_KIND_SET.has(code)) return code as TelemetryErrorKind;
    if (typeof error.name === 'string' && error.name !== 'Error' && ERROR_KIND_SET.has(error.name)) return error.name as TelemetryErrorKind;
    const msg = typeof error.message === 'string' ? error.message : '';
    if (/^(?:External edit conflicts|Write conflict:|Stale write:|Document revision conflict:|Manifest changed|Project changed)/.test(msg)) return 'ConflictError';
    if (msg.includes('Trust this Code project') || msg.includes('click Trust') || msg.includes('Link the trusted repo checkout first')) return 'TrustError';
    if (/^(?:Unknown (?:node|file|page|board|state|comment thread|tool)\b|File not loaded:)/.test(msg)) return 'NotFoundError';
    if (msg.includes('timed out') || msg.includes('Timeout')) return 'TimeoutError';
    if (msg.includes('did not run: its arguments do not match.') || /^(?:Invalid request:|Expected |Not a text node:|Not an image or video node:|Provide |GLSL compile failed)/.test(msg)) return 'ValidationError';
    if (error.name === 'ProtocolError' || error.name === 'TargetCloseError' || /(?:Session closed|Target closed|Execution context was destroyed|Chrome not found|Worker unavailable|Node has no rendered box)/.test(msg)) return 'BrowserError';
    return 'Error';
  }
  return 'other';
}

export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function validateEventProps(event: TelemetryEventName, raw: unknown): TelemetryProps | undefined {
  const spec = EVENT_SPECS[event];
  if (!spec) throw Error('Unknown telemetry event');
  if (raw === undefined || raw === null) {
    for (const [key, rule] of Object.entries(spec)) {
      if (!rule.optional) throw Error(`Missing required telemetry prop: ${key}`);
    }
    return undefined;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid telemetry props');
  const input = raw as Record<string, unknown>;
  const out: TelemetryProps = {};
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(spec, key)) throw Error(`Unexpected telemetry prop: ${key}`);
  }
  let count = 0;
  for (const [key, rule] of Object.entries(spec)) {
    const val = input[key];
    if (val === undefined) {
      if (!rule.optional) throw Error(`Missing required telemetry prop: ${key}`);
      continue;
    }
    if (rule.type === 'bool') {
      if (typeof val !== 'boolean') throw Error(`Expected boolean for ${key}`);
      out[key] = val;
    } else if (rule.type === 'int') {
      if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < rule.min || val > rule.max) {
        throw Error(`Expected integer ${rule.min}..${rule.max} for ${key}`);
      }
      out[key] = val;
    } else {
      if (typeof val !== 'string' || !rule.values.has(val)) throw Error(`Invalid enum value for ${key}`);
      out[key] = val;
    }
    count++;
  }
  return count ? out : undefined;
}

export function validateClientEvent(raw: unknown): { event: TelemetryEventName; props?: TelemetryProps } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Expected object');
  const a = raw as Record<string, unknown>;
  if (typeof a.event !== 'string' || !CLIENT_TELEMETRY_EVENTS.has(a.event as TelemetryEventName)) throw Error('Unsupported client telemetry event');
  const event = a.event as TelemetryEventName;
  const props = validateEventProps(event, a.props);
  return { event, ...(props ? { props } : {}) };
}

export function validateTelemetryBatch(raw: unknown): TelemetryBatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Expected object');
  const a = raw as Record<string, unknown>;
  if (typeof a.batchId !== 'string' || !UUID.test(a.batchId)) throw Error('Invalid batchId');
  if (typeof a.installId !== 'string' || !UUID.test(a.installId)) throw Error('Invalid installId');
  if (typeof a.sessionId !== 'string' || !UUID.test(a.sessionId)) throw Error('Invalid sessionId');
  const sys = a.system as Record<string, unknown> | undefined;
  if (!sys || typeof sys !== 'object' || Array.isArray(sys)) throw Error('Invalid system');
  if (typeof sys.version !== 'string' || !VERSION_RE.test(sys.version)) throw Error('Invalid system.version');
  if (typeof sys.commit !== 'string' || !COMMIT_RE.test(sys.commit)) throw Error('Invalid system.commit');
  if (typeof sys.os !== 'string' || !COARSE_OS_RE.test(sys.os)) throw Error('Invalid system.os');
  if (typeof sys.arch !== 'string' || !ARCH_SET.has(sys.arch)) throw Error('Invalid system.arch');
  const system: SystemInfo = { version: sys.version, commit: sys.commit, os: sys.os, arch: sys.arch };
  if (!Array.isArray(a.events) || a.events.length === 0 || a.events.length > TELEMETRY_MAX_EVENTS) throw Error('Invalid events');
  const events: TelemetryEvent[] = a.events.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error('Invalid event');
    const row = item as Record<string, unknown>;
    if (typeof row.event !== 'string' || !Object.hasOwn(EVENT_SPECS, row.event)) throw Error('Unknown telemetry event');
    if (typeof row.ts !== 'number' || !Number.isSafeInteger(row.ts) || row.ts < 0) throw Error('Invalid event timestamp');
    const event = row.event as TelemetryEventName;
    const props = validateEventProps(event, row.props);
    return { event, ts: row.ts, ...(props ? { props } : {}) };
  });
  return {
    batchId: a.batchId.toLowerCase(),
    installId: a.installId.toLowerCase(),
    sessionId: a.sessionId.toLowerCase(),
    system,
    events,
  };
}
