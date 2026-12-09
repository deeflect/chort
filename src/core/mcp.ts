import { codeInstructions, codeTools } from './code/profile.ts';
import type { createCode } from './code/service.ts';
import { McpServer, createMcpHandler, CLIENT_INFO_META_KEY } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { createToolRegistry } from './tools/registry.ts';
import { clients, type createAgents } from './agents.ts';
import { capText } from './tools/contract.ts';
import { READ_BUDGET } from '../shared/config.ts';

const instructions = 'chort is a design canvas whose document is real HTML and CSS; sizes are CSS pixels. A call without fileId uses the session or editor focused file; once you know the .chort fileId, pass fileId explicitly on every file-scoped call. Loop: get_basic_info, then follow its hints and the file\'s tokens, fonts and boards. Save or update tokens and theme overrides with set_tokens (upserts, supports themes, applyTheme, bind: true; prefer shadcn semantic names like --background, --foreground, --primary, --border, --radius) or import_tokens from an app\'s CSS, call search_icons for cached Iconify SVGs, and call get_font_family_info before styling type. Build one section per write_html: HTML with inline CSS under an artboard or frame, not JSX; name sections with layer-name and pass fitToContent to snap size when needed. The warnings write_html, update_styles and set_text_content return are the design check for what they changed. Then get_screenshot (WebP by default; supports state/theme preview and states/themes contact sheets) and fix in place — batch related edits into one update_styles, set_text_content, set_image, rename_nodes, manage_states or write_html replace (keeps IDs, works on leaf nodes too). Batch reads with get_node_info({nodeIds}) and get_computed_styles. Before finishing, run check_design on the whole board; it also flags spread, off-token colours and component instance restyles. To port boards to code, call export_handoff (pass nodeId for one board or nodeIds for many in one bundle, and format: "shadcn" for Tailwind v4 / shadcn/ui targets) and follow its HANDOFF.md. Writes are atomic and cancellable; core writes accept expectedRev for conflict safety. A rejected call lists the accepted keys and an example; a cut read lists the next calls. If you hit a chort bug or limitation, draft a report with report_issue and ask the user before confirming. Read get_guide({topic: "guide"}) only if the chort skill is not loaded.';

export const CORE_TOOLS = new Set([
  'open_file', 'get_basic_info', 'get_tree_summary', 'get_node_info', 'get_computed_styles',
  'find_nodes', 'get_screenshot', 'get_jsx', 'get_guide', 'get_font_family_info',
  'create_artboard', 'write_html', 'update_styles', 'set_text_content', 'set_image',
  'duplicate_nodes', 'move_nodes', 'delete_nodes', 'rename_nodes', 'set_tokens', 'check_design',
  'export_handoff', 'set_notes', 'import_tokens', 'list_comment_threads', 'get_comment_thread',
  'set_comment_thread_status', 'create_component', 'create_instance', 'manage_states', 'get_tokens',
  'create_page', 'update_pages', 'list_resources', 'manage_resources', 'search_icons', 'report_issue',
  // Named by truncation `next`, SKILL.md or HANDOFF.md, so the core profile must not hide them.
  'get_selection', 'get_children', 'archive_nodes', 'compare_url',
]);

const mutatingReads = new Set(['open_file', 'export', 'export_handoff', 'finish_working_on_nodes']);
const destructive = new Set(['delete_nodes', 'archive_nodes', 'restore_checkpoint', 'manage_resources', 'detach_instance', 'write_html', 'set_tokens']);
const idempotent = new Set(['finish_working_on_nodes', 'rename_nodes', 'set_notes', 'set_text_content', 'set_image', 'update_styles', 'set_comment_thread_status', 'update_pages', 'arrange_pages']);
const openWorld = new Set(['snapshot_url', 'compare_url', 'write_html', 'update_styles', 'set_image', 'import_paper', 'get_font_family_info', 'export_handoff', 'search_icons', 'report_issue']);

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
const published = <T extends { '~standard': unknown }>(schema: T, override: object = {}) => {
  const standard = schema['~standard'] as Standard;
  return { '~standard': { ...standard, ...override, jsonSchema: { ...standard.jsonSchema, input: (options: unknown) => lean(standard.jsonSchema.input(options)) } } } as unknown as T;
};

const pathClient = (pathname: string) => pathname.endsWith('/claude') ? 'Claude Code' : clients.find(client => pathname.endsWith(`/${client.id}`))?.name;

export function createMcp(deps: { registry: ReturnType<typeof createToolRegistry>; code?: ReturnType<typeof createCode>; agents?: ReturnType<typeof createAgents>; version?: string }) {
  const handler = createMcpHandler(request => {
    const url = request.requestInfo ? new URL(request.requestInfo.url) : undefined;
    const code = url?.searchParams.get('profile') === 'code';
    const server = new McpServer({ name: 'chort', version: deps.version ?? '0.1.0' }, { instructions: code ? codeInstructions : instructions, capabilities: { tools: {} } });
    if (code) {
      for (const tool of codeTools) server.registerTool(tool.name, { description: (tool as { description?: string }).description, ...((tool as { readOnly?: boolean }).readOnly ? { annotations: { readOnlyHint: true } } : {}), inputSchema: published(tool.schema) }, async (args: Record<string, unknown>) => {
        try {
          if (!deps.code) throw Error('Code projects unavailable');
          const result = await deps.code.call(tool.action, { ...args, inline: true, ...(tool.action === 'capture' ? { format: args.format ?? 'webp', maxLongEdge: args.maxLongEdge ?? 1200 } : {}), ...(tool.action === 'boards' ? { compact: true } : {}) });
          if (tool.action === 'capture') {
            const { data, mime, ...meta } = result as { data: string; mime: string; path: string };
            return { content: [{ type: 'text' as const, text: capText(JSON.stringify(meta), READ_BUDGET) }, { type: 'image' as const, mimeType: mime, data }] };
          }
          return { content: [{ type: 'text' as const, text: capText(JSON.stringify(result), READ_BUDGET) }] };
        } catch (error) {
          return { isError: true, content: [{ type: 'text' as const, text: capText((error as Error).message, READ_BUDGET) }] };
        }
      });
      return server;
    }
    const exposed = url?.searchParams.get('profile') === 'core'
      ? deps.registry.tools.filter(tool => CORE_TOOLS.has(tool.name))
      : deps.registry.tools;
    const sessionId = request.requestInfo?.headers.get('mcp-session-id')?.trim() || undefined;
    // Publish the tool's JSON Schema but let every argument through: the registry's call path validates and explains failures.
    for (const tool of exposed) server.registerTool(tool.name, { description: tool.description, annotations: annotations(tool), inputSchema: published(tool.schema, { validate: (value: unknown) => ({ value }) }) }, async (args, ctx) => {
      const envelope = ctx.mcpReq.envelope as Record<string, { name?: string }> | undefined;
      const pathname = url?.pathname ?? '';
      const client = envelope?.[CLIENT_INFO_META_KEY]?.name ?? pathClient(pathname);
      try {
        const result = await deps.registry.call(tool.name, args, client, ctx.mcpReq.signal, sessionId);
        return { content: [{ type: 'text' as const, text: result.text }, ...(result.images ?? []).map(image => ({ type: 'image' as const, data: image.data, mimeType: image.mimeType }))] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text' as const, text: capText((error as Error).message, READ_BUDGET) }] };
      }
    });
    return server;
  });
  const node = toNodeHandler(handler);
  let loggedSeen = false;
  return (req: IncomingMessage, res: ServerResponse) => {
    // Opening a session counts as connected, not only the first tool call: Claude Code loads tools lazily and may never call one.
    // Apps on the base URL are still named at their first call, since only their clientInfo identifies them.
    const client = req.method === 'POST' ? pathClient(new URL(req.url ?? '/', 'http://local').pathname) : undefined;
    if (client && deps.agents) void deps.agents.seen(deps.agents.identify(client)).catch(error => { if (!loggedSeen) console.error('Agent registration failed:', error); loggedSeen = true; });
    return node(req, res);
  };
}
