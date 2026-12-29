import { projectTool, projectAction, parseProjectInput } from './code/workflow.ts';
import { codeInstructions, codeTools, parseCodeInput } from './code/profile.ts';
import type { z } from 'zod';
import type { createCode } from './code/service.ts';
import { McpServer, createMcpHandler, CLIENT_INFO_META_KEY } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { createToolRegistry } from './tools/registry.ts';
import { clients, type createAgents } from './agents.ts';
import type { createTurns } from './turns.ts';
import type { createFiles } from './workspace/files.ts';
import { capText, createJsonPager, errorText } from './tools/contract.ts';
import type { Telemetry } from './telemetry.ts';
import { READ_BUDGET } from '../shared/config.ts';
import { isCodePath } from '../shared/document-path.ts';

const instructions = 'chort is a design canvas whose document is real HTML and CSS; sizes are CSS pixels. Once you know the .chort fileId, pass fileId on every file-scoped call. Loop: open_file (it returns the file\'s basic info) or get_basic_info, then follow its hints, tokens, fonts and boards. Save tokens and themes with set_tokens (prefer shadcn semantic names like --background, --primary, --border, --radius) or import_tokens from an app\'s CSS, use search_icons in one style, and call get_font_family_info before styling type. Build one section per write_html: HTML with inline CSS under an artboard or frame, not JSX; name sections with layer-name. The warnings a write returns are the design check for what it changed. Then get_screenshot and fix in place, batching edits into one update_styles, set_text_content, set_image or write_html replace. Replace keeps the target\'s ID; a descendant keeps its ID only when your HTML passes it as id, and open comments on a removed layer move to the nearest layer that survives. Before finishing: check, address and resolve open comments (list_comment_threads, then set_comment_thread_status once fixed), and run check_design on the whole board. Use code_project({action: "boards"}) for .chort-code projects, or action "preview" with Draft fileId and nodeId to create Astro or React files, then follow next; only the user grants trust, in the Chort window. A turn\'s edits undo together. A write that would overwrite someone else\'s unseen edit is refused with the fields to re-read; pass expectedRev to require an exact revision. A rejected call lists the accepted keys and an example; a cut read lists the next calls. If you hit a chort bug, draft it with report_issue and ask the user before confirming. Read get_guide({topic: "guide"}) (or "code" / "motion") if the chort skills are not loaded.';

export const CORE_TOOLS = new Set([
  projectTool.name, 'finish_working_on_nodes',
  'open_file', 'get_basic_info', 'get_tree_summary', 'get_node_info', 'get_computed_styles',
  'find_nodes', 'get_screenshot', 'get_jsx', 'get_guide', 'get_font_family_info',
  'create_artboard', 'write_html', 'update_styles', 'set_text_content', 'set_image', 'sync_screens',
  'duplicate_nodes', 'move_nodes', 'delete_nodes', 'rename_nodes', 'set_tokens', 'check_design',
  'export', 'export_handoff', 'set_notes', 'import_tokens', 'list_comment_threads', 'get_comment_thread',
  'set_comment_thread_status', 'create_component', 'create_instance', 'manage_states', 'get_tokens',
  'create_page', 'update_pages', 'list_resources', 'manage_resources', 'search_icons', 'report_issue',
  // Kept in the core profile for truncation `next` continuations, handoff verification, and board archiving.
  'get_selection', 'get_children', 'archive_nodes', 'compare_url',
]);

const mutatingReads = new Set(['open_file', 'export', 'export_handoff', 'finish_working_on_nodes']);
const destructive = new Set(['delete_nodes', 'archive_nodes', 'restore_checkpoint', 'manage_resources', 'detach_instance', 'write_html', 'set_tokens']);
const idempotent = new Set(['finish_working_on_nodes', 'rename_nodes', 'set_notes', 'set_text_content', 'set_image', 'sync_screens', 'set_shader', 'set_motion', 'update_styles', 'set_comment_thread_status', 'update_pages', 'arrange_pages']);
const openWorld = new Set(['snapshot_url', 'compare_url', 'write_html', 'update_styles', 'set_image', 'sync_screens', 'import_paper', 'get_font_family_info', 'export_handoff', 'search_icons', 'report_issue']);

// Only hints that differ from the MCP defaults (readOnly false, destructive true, idempotent false, openWorld true); destructive and idempotent only mean something on a write.
function annotations(tool: ReturnType<typeof createToolRegistry>['tools'][number]) {
  const readOnly = tool.kind !== 'write' && !mutatingReads.has(tool.name);
  return {
    ...(readOnly ? { readOnlyHint: true } : { ...(destructive.has(tool.name) ? {} : { destructiveHint: false }), ...(idempotent.has(tool.name) ? { idempotentHint: true } : {}) }),
    ...(openWorld.has(tool.name) ? {} : { openWorldHint: false }),
  };
}

// tools/list carries no length caps, closed-object flags or safe-integer bounds: the registry still validates them on call.
const NOISE = new Set(['$schema', 'minLength', 'maxLength', 'maxItems']);
const VALUES = new Set(['default', 'const', 'enum', 'examples']);
function lean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(lean);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) =>
    NOISE.has(key) || key === 'additionalProperties' && item === false || (key === 'maximum' || key === 'minimum') && Math.abs(item as number) === Number.MAX_SAFE_INTEGER ? []
      : [[key, key === 'properties' ? Object.fromEntries(Object.entries(item as object).map(([name, schema]) => [name, lean(schema)])) : VALUES.has(key) ? item : lean(item)]]));
}
type Standard = { jsonSchema: { input: (options: unknown) => unknown } };
const publishedSchemaCache = new WeakMap<object, Map<string, unknown>>();
function schemaOptionsKey(options: unknown): string | null {
  if (options === undefined) return '';
  if (!options || typeof options !== 'object') return String(options);
  const rec = options as Record<string, unknown>;
  const keys = Object.keys(rec);
  if (keys.length === 1 && keys[0] === 'target' && typeof rec.target === 'string') return `target:${rec.target}`;
  for (const val of Object.values(rec)) if (typeof val === 'function' || typeof val === 'symbol' || (val !== null && typeof val === 'object')) return null;
  try { return JSON.stringify(rec, keys.sort()); } catch { return null; }
}
export const published = <T extends { '~standard': unknown }>(schema: T, override: object = {}) => {
  const standard = schema['~standard'] as Standard;
  let byOptions = publishedSchemaCache.get(schema as object);
  if (!byOptions) { byOptions = new Map(); publishedSchemaCache.set(schema as object, byOptions); }
  return {
    '~standard': {
      ...standard,
      ...override,
      jsonSchema: {
        ...standard.jsonSchema,
        input: (options: unknown) => {
          const key = schemaOptionsKey(options);
          if (key !== null && byOptions.has(key)) return byOptions.get(key);
          const built = lean(standard.jsonSchema.input(options));
          if (key !== null) byOptions.set(key, built);
          return built;
        },
      },
    },
  } as unknown as T;
};

const INITIALIZE_LIMIT = 64 * 1024, SESSION_NAMES = 500;
const INSTANCE = /^[\w.-]{1,64}$/;
const pathClient = (pathname: string) => pathname.endsWith('/claude') ? 'Claude Code' : clients.find(client => pathname.endsWith(`/${client.id}`))?.name;
const codeTurnKind = (action: string): 'read' | 'write' | 'check' => action === 'resolve' ? 'write' : action === 'check' || action === 'finish' ? 'check' : 'read';

export function createMcp(deps: { registry: ReturnType<typeof createToolRegistry>; code?: ReturnType<typeof createCode>; agents?: ReturnType<typeof createAgents>; turns?: ReturnType<typeof createTurns>; files?: Pick<ReturnType<typeof createFiles>, 'located' | 'resolveFileId'>; telemetry?: Telemetry; openCode?: (file: string, by: string) => Promise<void>; version?: string }) {
  const page = createJsonPager();
  // 2025 clients on the base URL name themselves once, in initialize; their session id carries the name from then on.
  const sessionNames = new Map<string, string>();
  const handler = createMcpHandler(request => {
    const url = request.requestInfo ? new URL(request.requestInfo.url) : undefined;
    const session = request.requestInfo?.headers.get('mcp-session-id')?.trim() || undefined;
    // Sessionless 2026 clients may name a stable instance in the endpoint URL; namespaced so it never meets a session id.
    const instance = url?.searchParams.get('instance');
    const sessionId = session ?? (instance ? `instance:${instance}` : undefined);
    const code = url?.searchParams.get('profile') === 'code';
    const server = new McpServer({ name: 'chort', version: deps.version ?? '0.2.6' }, { instructions: code ? codeInstructions : instructions, capabilities: { tools: {} } });
    type McpCtx = { mcpReq: { envelope?: unknown } };
    const clientName = (ctx: McpCtx) => {
      const envelope = ctx.mcpReq.envelope as Record<string, { name?: string }> | undefined;
      return envelope?.[CLIENT_INFO_META_KEY]?.name ?? pathClient(url?.pathname ?? '') ?? (session && sessionNames.get(session));
    };
    const profileName = code ? 'code' : url?.searchParams.get('profile') === 'core' ? 'core' : 'default';
    const invoke = async (tool: string, action: string, args: Record<string, unknown>, ctx: McpCtx, run: () => Promise<unknown>) => {
      const t0 = Date.now();
      const actor = deps.agents?.identify(clientName(ctx)) ?? { kind: 'agent' as const, id: 'agent', name: 'Agent' };
      const metricName = tool === projectTool.name ? `${tool}:${action}` : tool;
      try {
        if (!deps.code) throw Error('Code projects unavailable');
        if (deps.agents) await deps.agents.seen(actor);
        const unified = tool === projectTool.name;
        const pageArgs = unified ? { action, fileId: args.fileId } : { file: args.file };
        if (typeof args.cursor === 'string') return { content: [{ type: 'text' as const, text: JSON.stringify(page(tool, pageArgs, sessionId, args.cursor)) }] };
        const rawTarget = unified
          ? (action !== 'preview' && action !== 'create' && typeof args.fileId === 'string' ? args.fileId : undefined)
          : (typeof args.file === 'string' ? args.file : undefined);
        const resolvedTarget = rawTarget && deps.files?.resolveFileId ? await deps.files.resolveFileId(rawTarget) : rawTarget;
        const targetFile = resolvedTarget && isCodePath(resolvedTarget)
          && (!deps.files || await deps.files.located(resolvedTarget).then(() => true, () => false))
          ? resolvedTarget : undefined;
        const turn = targetFile && deps.turns
          ? deps.turns.begin({ actor, file: targetFile, kind: codeTurnKind(action), sessionId, ...(typeof args.boardId === 'string' && { targets: [args.boardId] }) })
          : undefined;
        let result: unknown;
        try {
          result = await run();
          const createdFile = unified && action === 'create' && result && typeof result === 'object' && typeof (result as { file?: unknown }).file === 'string' && isCodePath((result as { file: string }).file)
            ? (result as { file: string }).file : undefined;
          const openedFile = createdFile ?? targetFile;
          if (openedFile && deps.openCode) await deps.openCode(openedFile, actor.name);
        } finally {
          if (turn && targetFile && deps.turns) deps.turns.end(actor, targetFile, turn.callId, undefined, { settle: true });
        }
        deps.telemetry?.recordMcp(metricName, actor.id, profileName, Date.now() - t0);
        if (action === 'capture' || action === 'screenshot') {
          const { data, mime, ...meta } = result as { data: string; mime: string; path: string };
          const json = JSON.stringify(meta);
          return { content: [{ type: 'text' as const, text: json.length <= READ_BUDGET ? json : JSON.stringify({ path: meta.path, metadataOmitted: true }) }, { type: 'image' as const, mimeType: mime, data }] };
        }
        let text = JSON.stringify(result);
        if (text.length > READ_BUDGET) {
          if (action === 'resolve') {
            const { id, status } = result as { id: string; status: string };
            text = JSON.stringify({ id, status, next: [unified ? {tool,args:{...pageArgs,action:'comments'}} : { tool: 'list_comments', args: pageArgs }] });
          } else text = JSON.stringify(page(tool, pageArgs, sessionId, undefined, result));
        }
        return { content: [{ type: 'text' as const, text }] };
      } catch (error) {
        deps.telemetry?.recordMcp(metricName, actor.id, profileName, Date.now() - t0, error);
        return { isError: true, content: [{ type: 'text' as const, text: capText(errorText(error), READ_BUDGET) }] };
      }
    };
    if (code) {
      for (const tool of codeTools) server.registerTool(tool.name, { description: tool.description, ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}), inputSchema: published(tool.schema as z.ZodObject<z.ZodRawShape>, { validate: (value: unknown) => ({ value }) }) },
        (raw: Record<string, unknown>, ctx: McpCtx) => {
          let args: Record<string, unknown>;
          try { args = parseCodeInput(tool, raw); }
          catch (error) { return { isError: true, content: [{ type: 'text' as const, text: capText(errorText(error), READ_BUDGET) }] }; }
          return invoke(tool.name, tool.action, args, ctx, () => deps.code!.call(tool.action, { ...args, inline: true, ...(tool.action === 'capture' ? { format: args.format ?? 'webp', maxLongEdge: args.maxLongEdge ?? 1200 } : {}), ...(tool.action === 'boards' || tool.action === 'check' ? { compact: true } : {}) }));
        });
      return server;
    }
    if (deps.code) server.registerTool(projectTool.name, { description: projectTool.description, annotations: { destructiveHint: false, openWorldHint: false }, inputSchema: published(projectTool.schema, { validate: (value: unknown) => ({ value }) }) },
      (raw, ctx) => {
        let args: ReturnType<typeof parseProjectInput>;
        try { args = parseProjectInput(raw); }
        catch (error) { return { isError: true, content: [{ type: 'text' as const, text: capText(errorText(error), READ_BUDGET) }] }; }
        return invoke(projectTool.name, args.action, args, ctx, () => projectAction(deps.code!, args));
      });
    const exposed = url?.searchParams.get('profile') === 'core'
      ? deps.registry.tools.filter(tool => CORE_TOOLS.has(tool.name))
      : deps.registry.tools;
    // Publish the tool's JSON Schema but let every argument through: the registry's call path validates and explains failures.
    for (const tool of exposed) server.registerTool(tool.name, { description: tool.description, annotations: annotations(tool), inputSchema: published(tool.schema, { validate: (value: unknown) => ({ value }) }) }, async (args, ctx) => {
      const client = clientName(ctx);
      const actor = deps.agents?.identify(client) ?? { kind: 'agent' as const, id: 'agent', name: 'Agent' };
      const t0 = Date.now();
      try {
        const result = await deps.registry.call(tool.name, args, client, ctx.mcpReq.signal, sessionId);
        deps.telemetry?.recordMcp(tool.name, actor.id, profileName, Date.now() - t0);
        return { content: [{ type: 'text' as const, text: result.text }, ...(result.images ?? []).map(image => ({ type: 'image' as const, data: image.data, mimeType: image.mimeType }))] };
      } catch (error) {
        deps.telemetry?.recordMcp(tool.name, actor.id, profileName, Date.now() - t0, error);
        return { isError: true, content: [{ type: 'text' as const, text: capText(errorText(error), READ_BUDGET) }] };
      }
    });
    return server;
  });
  const node = toNodeHandler(handler);
  let loggedSeen = false;
  return async (req: IncomingMessage, res: ServerResponse) => {
    // Opening a session counts as connected, not only the first tool call: Claude Code loads tools lazily and may never call one.
    // Apps on the base URL are still named at their first call, since only their clientInfo identifies them.
    const url = new URL(req.url ?? '/', 'http://local');
    const instance = url.searchParams.get('instance');
    if (instance !== null && !INSTANCE.test(instance)) { res.writeHead(400, { 'content-type': 'text/plain' }).end('instance must be 1-64 letters, digits, ".", "_" or "-"'); return; }
    const client = req.method === 'POST' ? pathClient(url.pathname) : undefined;
    if (client && deps.agents) void deps.agents.seen(deps.agents.identify(client)).catch(error => { if (!loggedSeen) console.error('Agent registration failed:', error); loggedSeen = true; });
    // Serving stays stateless, but a 2025 client keeps the id it is handed and sends it back, so two processes of one client
    // get separate turns, Stop and focus. 2026 requests carry Mcp-Method and have no sessions; this call's own sessionId stays unset.
    if (req.method === 'POST' && !req.headers['mcp-session-id'] && !req.headers['mcp-method']) {
      const session = crypto.randomUUID();
      res.setHeader('Mcp-Session-Id', session);
      if (!client && Number(req.headers['content-length']) <= INITIALIZE_LIMIT) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        let body: { method?: unknown; params?: { clientInfo?: { name?: unknown } } } | undefined;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })); return; }
        const name = body?.method === 'initialize' ? body.params?.clientInfo?.name : undefined;
        if (typeof name === 'string') {
          if (sessionNames.size >= SESSION_NAMES) sessionNames.delete(sessionNames.keys().next().value!);
          sessionNames.set(session, name.slice(0, 200));
        }
        return node(req, res, body);
      }
    }
    return node(req, res);
  };
}
