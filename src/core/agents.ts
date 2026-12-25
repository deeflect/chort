import type { Actor, Turn } from '../shared/types.ts';
import { createEvents } from './events.ts';
import { createWorkspaceState } from './workspace/state.ts';
import { AGENT_PERSIST_GAP } from '../shared/config.ts';
import { addEditorServer, installed, runConnect } from './connect.ts';
import { appRoot } from './root.ts';
import { join } from 'node:path';

type Deps = { events: ReturnType<typeof createEvents>; state: ReturnType<typeof createWorkspaceState>; now?: () => Date; turn?: (id: string) => { file: string; status?: Turn['status']; targets?: string[] } | null; run?: typeof runConnect; installed?: typeof installed; root?: string; home?: string };
// The name agents register the server under. Installs made as `aiui` still work: connection state comes from calls, not the name.
export const SERVER = 'chort';
const serverName = (url: string) => new URL(url).searchParams.get('profile') === 'code' ? 'chort-code' : SERVER;
// --scope user / --global: registers the server globally so the app works across projects.
// Formats verified 2026-12-05 against claude, codex, agy, grok, opencode, and gemini CLIs.
export const clients = [
  { id: 'claude-code', name: 'Claude Code', match: (name: string) => /claude/i.test(name) && !/desktop|claude[-_ ]?ai/i.test(name), connect: { bin: 'claude', args: (url: string) => ['mcp', 'add', '--scope', 'user', '--transport', 'http', serverName(url), url] } },
  { id: 'codex', name: 'Codex', match: (name: string) => /codex/i.test(name), connect: { bin: 'codex', args: (url: string) => ['mcp', 'add', serverName(url), '--url', url] } },
  { id: 'antigravity', name: 'Antigravity', match: (name: string) => /antigravity|\bagy\b/i.test(name), detect: { app: 'Antigravity.app', bin: 'agy' }, connect: { bin: 'agy', args: (url: string) => ['mcp', 'add', '--type', 'http', serverName(url), url] } },
  { id: 'grok', name: 'Grok Build', match: (name: string) => /grok/i.test(name), connect: { bin: 'grok', args: (url: string) => ['mcp', 'add', '--scope', 'user', '--transport', 'http', serverName(url), url] } },
  { id: 'opencode', name: 'OpenCode', match: (name: string) => /opencode/i.test(name), connect: { bin: 'opencode', args: (url: string) => ['mcp', 'add', '--global', '--url', url, serverName(url)] } },
  { id: 'gemini-cli', name: 'Gemini CLI', match: (name: string) => /gemini/i.test(name), connect: { bin: 'gemini', args: (url: string) => ['mcp', 'add', '--scope', 'user', '--transport', 'http', serverName(url), url] } },
];
const json = (value: unknown) => JSON.stringify(value, null, 2);
// Editor/desktop agents without a uniform CLI add flow: an install link or a config snippet around the server's own URL.
// Formats checked 2026-12-05 against cursor.com/docs/context/mcp/install-links, code.visualstudio.com/api/extension-guides/ai/mcp,
// windsurf, claude desktop, and zed docs.
// Cursor and Windsurf can report clientInfo names containing "vscode", so they are matched before VS Code.
export const apps = [
  { id: 'cursor', name: 'Cursor', match: (name: string) => /cursor/i.test(name), detect: { app: 'Cursor.app' }, file: '~/.cursor/mcp.json',
    config: (url: string) => json({ mcpServers: { [serverName(url)]: { url } } }),
    link: (url: string) => `cursor://anysphere.cursor-deeplink/mcp/install?name=${serverName(url)}&config=${encodeURIComponent(Buffer.from(JSON.stringify({ url })).toString('base64'))}` },
  { id: 'cline', name: 'Cline', setup: true, match: (name: string) => /\bcline\b/i.test(name), detect: { bin: 'cline' }, file: '~/.cline/data/settings/cline_mcp_settings.json',
    config: (url: string) => json({ mcpServers: { [serverName(url)]: { type: 'streamableHttp', url } } }) },
  { id: 'windsurf', setup: true, name: 'Windsurf', match: (name: string) => /windsurf|codeium/i.test(name), detect: { app: 'Windsurf.app' }, file: '~/.codeium/windsurf/mcp_config.json',
    config: (url: string) => json({ mcpServers: { [serverName(url)]: { serverUrl: url } } }) },
  { id: 'vscode', name: 'VS Code', match: (name: string) => /visual studio code|vscode/i.test(name), detect: { app: 'Visual Studio Code.app' }, file: 'mcp.json',
    config: (url: string) => json({ servers: { [serverName(url)]: { type: 'http', url } } }),
    link: (url: string) => `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: serverName(url), type: 'http', url }))}` },
  { id: 'claude-desktop', name: 'Claude Desktop', match: (name: string) => /claude[-_ ]?(?:desktop|ai)/i.test(name), detect: { app: 'Claude.app' }, file: '~/Library/Application Support/Claude/claude_desktop_config.json',
    config: (url: string) => json({ mcpServers: { [serverName(url)]: { type: 'http', url } } }) },
  { id: 'zed', setup: true, name: 'Zed', match: (name: string) => /(?:^|[^a-z])zed(?:$|[^a-z])/i.test(name), detect: { app: 'Zed.app' }, file: '~/.config/zed/settings.json',
    config: (url: string) => json({ context_servers: { [serverName(url)]: { url } } }) },
];
const known = [...clients, ...apps];
export const MCP_PATHS = new Set(['/mcp', '/mcp/claude', ...clients.map(client => `/mcp/${client.id}`)]);
const clientUrl = (url: string, id: string) => { const endpoint = new URL(url); endpoint.pathname += '/' + id; return endpoint.href; };
// The copy command is derived from the argument array the Connect button runs, so the two cannot drift.
export const command = (client: (typeof clients)[number], url: string) => [client.connect.bin, ...client.connect.args(clientUrl(url, client.id)).map(arg => arg.includes('?') ? `"${arg}"` : arg)].join(' '); // zsh expands a bare ?
const codeProfile = (url: string) => { const endpoint = new URL(url); endpoint.searchParams.set('profile', 'code'); return endpoint.href; };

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
    connect: (url: string) => clients.map(client => ({ id: client.id, name: client.name, command: command(client, url), codeCommand: command(client, codeProfile(url)), found: detect('detect' in client && client.detect ? client.detect : { bin: client.connect.bin }), lastSeen: deps.state.get().agents[client.id]?.lastSeen ?? null })),
    // Base URL: mcp.ts tells these apart by the clientInfo name they send, not by path.
    apps: (url: string) => {
      const codeUrl = codeProfile(url);
      return apps.map(app => ({ id: app.id, name: app.name, file: app.file, config: app.config(url), link: app.link?.(url), codeConfig: app.config(codeUrl), ...(app.link ? { codeLink: app.link(codeUrl) } : {}), setup: app.setup, found: detect(app.detect), lastSeen: deps.state.get().agents[app.id]?.lastSeen ?? null }));
    },
    // Only a known client id picks the program; the URL is the server's own, nothing from the request reaches argv.
    register: async (id: string, url: string) => {
      const client = clients.find(entry => entry.id === id);
      if (!client) {
        const editor = apps.find(app => app.id === id && app.setup);
        if (!editor) throw Error('Unknown agent');
        return addEditorServer(editor.file, editor.config(url), deps.home);
      }
      return (deps.run ?? runConnect)({ bin: client.connect.bin, args: client.connect.args(clientUrl(url, client.id)) }, { skillSource: join(appRoot(deps.root), 'skills', new URL(url).searchParams.get('profile') === 'code' ? 'chort-code' : 'chort', 'SKILL.md') });
    } };
}
