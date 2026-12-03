import type { Actor } from '../shared/types.ts';
import { createEvents } from './events.ts';
import { createWorkspaceState } from './workspace/state.ts';
import { AGENT_PERSIST_GAP } from '../shared/config.ts';
import { installed, runConnect } from './connect.ts';
import { appRoot } from './root.ts';
import { join } from 'node:path';

type Deps = { events: ReturnType<typeof createEvents>; state: ReturnType<typeof createWorkspaceState>; now?: () => Date; turn?: (id: string) => { file: string } | null; run?: typeof runConnect; installed?: typeof installed; root?: string };
// The name agents register the server under. Installs made as `aiui` still work: connection state comes from calls, not the name.
export const SERVER = 'chort';
// --scope user: the CLI's default scope registers the server for one folder only, and the app runs it outside any project.
export const clients = [
  { id: 'claude-code', name: 'Claude Code', match: (name: string) => /claude/i.test(name) && !/desktop|claude[-_ ]?ai/i.test(name), connect: { bin: 'claude', args: (url: string) => ['mcp', 'add', '--scope', 'user', '--transport', 'http', SERVER, url] } },
  { id: 'codex', name: 'Codex', match: (name: string) => /codex/i.test(name), connect: { bin: 'codex', args: (url: string) => ['mcp', 'add', SERVER, '--url', url] } },
];
const json = (value: unknown) => JSON.stringify(value, null, 2);
// Agents chort cannot add by itself: an install link or a config to paste, each a fixed template around the server's own URL.
// Formats checked 2026-11-16 against cursor.com/docs/context/mcp/install-links and /docs/mcp, code.visualstudio.com/api/extension-guides/ai/mcp
// and /docs/agents/reference/mcp-configuration, opencode.ai/docs/mcp-servers, geminicli.com/docs/tools/mcp-server.
// Cursor, Windsurf, and Antigravity can report clientInfo names containing "vscode", so they are matched before VS Code.
export const apps = [
  { id: 'cursor', name: 'Cursor', match: (name: string) => /cursor/i.test(name), detect: { app: 'Cursor.app' }, file: '~/.cursor/mcp.json',
    config: (url: string) => json({ mcpServers: { [SERVER]: { url } } }),
    link: (url: string) => `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER}&config=${encodeURIComponent(Buffer.from(JSON.stringify({ url })).toString('base64'))}` },
  { id: 'windsurf', name: 'Windsurf', match: (name: string) => /windsurf|codeium/i.test(name), detect: { app: 'Windsurf.app' }, file: '~/.codeium/windsurf/mcp_config.json',
    config: (url: string) => json({ mcpServers: { [SERVER]: { serverUrl: url } } }) },
  { id: 'antigravity', name: 'Antigravity', match: (name: string) => /antigravity/i.test(name), detect: { app: 'Antigravity.app', bin: 'agy' }, file: '~/.gemini/antigravity/mcp_config.json',
    config: (url: string) => json({ mcpServers: { [SERVER]: { serverUrl: url } } }) },
  { id: 'vscode', name: 'VS Code', match: (name: string) => /visual studio code|vscode/i.test(name), detect: { app: 'Visual Studio Code.app' }, file: 'mcp.json',
    config: (url: string) => json({ servers: { [SERVER]: { type: 'http', url } } }),
    link: (url: string) => `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: SERVER, type: 'http', url }))}` },
  { id: 'claude-desktop', name: 'Claude Desktop', match: (name: string) => /claude[-_ ]?(?:desktop|ai)/i.test(name), detect: { app: 'Claude.app' }, file: '~/Library/Application Support/Claude/claude_desktop_config.json',
    config: (url: string) => json({ mcpServers: { [SERVER]: { type: 'http', url } } }) },
  { id: 'zed', name: 'Zed', match: (name: string) => /(?:^|[^a-z])zed(?:$|[^a-z])/i.test(name), detect: { app: 'Zed.app' }, file: '~/.config/zed/settings.json',
    config: (url: string) => json({ context_servers: { [SERVER]: { url } } }) },
  { id: 'opencode', name: 'OpenCode', match: (name: string) => /opencode/i.test(name), detect: { bin: 'opencode' }, file: 'opencode.jsonc',
    config: (url: string) => json({ $schema: 'https://opencode.ai/config.json', mcp: { servers: { [SERVER]: { type: 'remote', url, oauth: false } } } }) },
  { id: 'gemini-cli', name: 'Gemini CLI', match: (name: string) => /gemini/i.test(name), detect: { bin: 'gemini' }, file: '~/.gemini/settings.json',
    config: (url: string) => json({ mcpServers: { [SERVER]: { httpUrl: url } } }) },
];
const known = [...clients, ...apps];
const clientUrl = (url: string, id: string) => `${url}/${id}`;
// The copy command is derived from the argument array the Connect button runs, so the two cannot drift.
export const command = (client: (typeof clients)[number], url: string) => [client.connect.bin, ...client.connect.args(clientUrl(url, client.id))].join(' ');

export function createAgents(deps: Deps) {
  const now = deps.now ?? (() => new Date());
  const detect = deps.installed ?? installed;
  const names = new Map<string, string>();
  const lastPersisted = new Map<string, number>();
  const dirty = new Set<string>();
  function identify(clientName?: string): Actor {
    const match = known.find(client => client.match(clientName ?? ''));
    return { kind: 'agent', id: match?.id ?? 'agent', name: match?.name ?? 'Agent' };
  }
  function list() {
    return Object.entries(deps.state.get().agents).map(([id, times]) => ({ id, name: names.get(id) ?? known.find(client => client.id === id)?.name ?? 'Agent', ...times, turn: deps.turn?.(id) ?? null }));
  }
  async function seen(actor: Actor) {
    if (actor.kind !== 'agent') return;
    names.set(actor.id, actor.name);
    const existing = deps.state.get().agents[actor.id];
    const at = now();
    const first = !existing;
    if (existing) existing.lastSeen = at.toISOString();
    else deps.state.get().agents[actor.id] = { firstSeen: at.toISOString(), lastSeen: at.toISOString() };
    dirty.add(actor.id);
    if (first || at.getTime() - (lastPersisted.get(actor.id) ?? 0) >= AGENT_PERSIST_GAP) {
      await deps.state.update(state => {
        const firstSeen = state.agents[actor.id]?.firstSeen ?? at.toISOString();
        state.agents[actor.id] = { firstSeen, lastSeen: at.toISOString() };
      });
      dirty.delete(actor.id);
      lastPersisted.set(actor.id, at.getTime());
    }
    if (first) deps.events.emit('agents', { list: list() });
  }
  deps.events.on('turn', () => deps.events.emit('agents', { list: list() }));
  return { identify, seen, list, flush: async () => { if (dirty.size) { await deps.state.update(() => {}); dirty.clear(); } },
    connect: (url: string) => clients.map(client => ({ id: client.id, name: client.name, command: command(client, url), found: detect({ bin: client.connect.bin }), lastSeen: deps.state.get().agents[client.id]?.lastSeen ?? null })),
    // Base URL: mcp.ts tells these apart by the clientInfo name they send, not by path.
    apps: (url: string) => apps.map(app => ({ id: app.id, name: app.name, file: app.file, config: app.config(url), link: app.link?.(url), found: detect(app.detect), lastSeen: deps.state.get().agents[app.id]?.lastSeen ?? null })),
    // Only a known client id picks the program; the URL is the server's own, nothing from the request reaches argv.
    register: async (id: string, url: string) => {
      const client = clients.find(entry => entry.id === id);
      if (!client) throw Error('Unknown agent');
      return (deps.run ?? runConnect)({ bin: client.connect.bin, args: client.connect.args(clientUrl(url, client.id)) }, { skillSource: join(appRoot(deps.root), 'skills', 'chort', 'SKILL.md') });
    } };
}
