import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { installed, resolveBin, runConnect, searchDirs, windowsCommand } from '../src/core/connect.ts';
import { apps, clients, command, createAgents } from '../src/core/agents.ts';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createHttp } from '../src/core/http.ts';

const home = join(tmpdir(), 'chort-connect-home');
const env = { PATH: [join(home, 'usr-bin'), join(home, 'bin')].join(delimiter) };
const spec = { bin: 'claude', args: ['mcp', 'add', 'chort', 'http://127.0.0.1:1/mcp/claude-code'] };
// Every run goes through an injected exec, so no real CLI runs and no real config is written.
const found = (path: string) => path === join(home, '.local/bin/claude');
const run = (exec: NonNullable<Parameters<typeof runConnect>[1]>['exec']) => runConnect(spec, { env, home, exists: found, exec });
const fail = (fields: object) => () => Promise.reject(Object.assign(Error('Command failed'), fields));

describe('one-click connect', () => {
  it('quotes a Windows npm CLI path with spaces without a shell option', () => {
    expect(windowsCommand('C:\\Users\\Jane Doe\\AppData\\Roaming\\npm\\codex.cmd', ['mcp', 'add', 'chort', '--url', 'http://127.0.0.1:4117/mcp/codex']))
      .toBe('""C:\\Users\\Jane Doe\\AppData\\Roaming\\npm\\codex.cmd" mcp add chort --url http://127.0.0.1:4117/mcp/codex"');
    expect(() => windowsCommand('C:\\Users\\%USERNAME%\\codex.cmd', ['mcp'])).toThrow('Unsafe CLI command');
    expect(() => windowsCommand('C:\\codex.cmd', ['mcp', '&calc'])).toThrow('Unsafe CLI command');
  });

  if (process.platform === 'win32') it('runs a batch CLI from a Windows path with spaces', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort cli space '));
    const batch = join(dir, 'probe.cmd');
    try {
      await writeFile(batch, '@echo off\r\nif not "%~1"=="mcp" exit /b 2\r\nif not "%~4"=="--url" exit /b 3\r\nif not "%~5"=="http://127.0.0.1:4117/mcp/codex" exit /b 4\r\n');
      expect(await runConnect({ bin: 'probe', args: ['mcp', 'add', 'chort', '--url', 'http://127.0.0.1:4117/mcp/codex'] }, { env: { PATH: dir }, home: dir, exists: path => path === batch })).toEqual({ outcome: 'connected' });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it('resolves the CLI from PATH first, then the usual install places', () => {
    const a = join(home, 'a'), b = join(home, 'b');
    expect(resolveBin('claude', { PATH: [a, b].join(delimiter) }, home, path => path === join(b, 'claude') || path === join('/opt/homebrew/bin', 'claude'))).toBe(join(b, 'claude'));
    expect(resolveBin('claude', { PATH: a }, home, path => path === join(home, '.claude/local/claude'))).toBe(join(home, '.claude/local/claude'));
    expect(resolveBin('codex', {}, home, path => path === join('/usr/local/bin', 'codex'))).toBe(join('/usr/local/bin', 'codex'));
    expect(resolveBin('codex', { npm_config_prefix: join(home, 'npm') }, home, path => path === join(home, 'npm/bin/codex'))).toBe(join(home, 'npm/bin/codex'));
    expect(resolveBin('codex', { PATH: a }, home, () => false)).toBeNull();
    if (process.platform === 'darwin') {
      const app = '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex';
      const userApp = join(home, 'Applications/Codex.app/Contents/Resources/codex-cli/bin/codex');
      expect(resolveBin('codex', { PATH: a }, home, path => path === app)).toBe(app);
      expect(resolveBin('codex', { PATH: a }, home, path => path === userApp)).toBe(userApp);
      expect(resolveBin('codex', { PATH: a }, home, path => path === join(a, 'codex') || path === app)).toBe(join(a, 'codex'));
      expect(resolveBin('claude', { PATH: a }, home, path => path === app)).toBeNull();
    }
  });

  it('maps the CLI result to an outcome', async () => {
    const exec = vi.fn(async () => ({ stdout: 'Added', stderr: '' }));
    expect(await run(exec)).toEqual({ outcome: 'connected' });
    expect(exec).toHaveBeenCalledWith(join(home, '.local/bin/claude'), spec.args, expect.objectContaining({ timeout: 15_000, cwd: home }));
    expect(((exec.mock.calls[0] as unknown[])[2] as { env: { PATH: string } }).env.PATH.startsWith(join(home, '.local/bin') + delimiter)).toBe(true);
    expect(await run(fail({ code: 1, stderr: 'MCP server chort already exists in local config\n' }))).toEqual({ outcome: 'failed', message: 'Could not verify existing Claude Code MCP server' });
    expect(await runConnect(spec, { env, home, exists: () => false, exec: vi.fn() })).toEqual({ outcome: 'missing' });
    // A non-Claude CLI reporting an existing server is already connected, not a failed Claude Code check (CORE-4).
    expect(await runConnect({ bin: 'gemini', args: ['mcp', 'add', 'chort', 'http://127.0.0.1:1/mcp/gemini'] }, { env, home, exists: () => true, exec: fail({ code: 1, stderr: 'MCP server chort already exists\n' }) })).toEqual({ outcome: 'already' });
    expect(await run(fail({ code: 'ENOENT' }))).toEqual({ outcome: 'missing' });
    expect(await run(fail({ code: 2, stderr: '\nerror: unknown option --transport\nusage: ...' }))).toEqual({ outcome: 'failed', message: 'error: unknown option --transport' });
    expect(await run(fail({ killed: true, signal: 'SIGTERM', stderr: '' }))).toEqual({ outcome: 'failed', message: 'Timed out' });
  });

  it.each(['claude', 'codex'])('installs the bundled skill and sibling markdown files for %s without overwriting an edited copy', async bin => {
    const root = await mkdtemp(join(tmpdir(), 'chort-skill-'));
    const skillDir = join(root, 'chort');
    const skillSource = join(skillDir, 'SKILL.md');
    const tasteSource = join(skillDir, 'taste.md');
    const config = join(root, bin);
    const target = join(config, 'skills/chort/SKILL.md');
    const tasteTarget = join(config, 'skills/chort/taste.md');
    const calls: string[][] = [];
    const exec = vi.fn(async (_path: string, args: string[]) => {
      calls.push(args);
      if (args[1] === 'get') throw Object.assign(Error(`No MCP server named '${args[2]}' found.`), { code: 1 });
      return { stdout: 'Added', stderr: '' };
    });
    const options = { env: { ...env, CODEX_HOME: config, CLAUDE_CONFIG_DIR: config }, home: root, exists: () => true, exec, skillSource };
    const args = bin === 'codex' ? ['mcp', 'add', 'chort', '--url', 'http://x/mcp'] : ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'chort', 'http://x/mcp'];
    try {
      await mkdir(skillDir, { recursive: true });
      await writeFile(skillSource, '---\nname: chort\n---\n');
      await writeFile(tasteSource, '# Taste v1\n');
      expect(await runConnect({ bin, args }, options)).toEqual({ outcome: 'connected' });
      expect(await readFile(target, 'utf8')).toBe('---\nname: chort\n---\n');
      expect(await readFile(tasteTarget, 'utf8')).toBe('# Taste v1\n');
      await writeFile(skillSource, '---\nname: chort\n---\nupdated');
      await writeFile(tasteSource, '# Taste v2\n');
      expect(await runConnect({ bin, args }, options)).toEqual({ outcome: 'connected' });
      expect(await readFile(target, 'utf8')).toBe('---\nname: chort\n---\nupdated');
      expect(await readFile(tasteTarget, 'utf8')).toBe('# Taste v2\n');
      await writeFile(target, 'user edits');
      expect(await runConnect({ bin, args }, options)).toEqual({ outcome: 'failed', message: `MCP configured; customized chort skill kept at ${target}` });
      expect(await readFile(target, 'utf8')).toBe('user edits');
      if (bin === 'codex') expect(calls[0]).toEqual(['mcp', 'get', 'chort', '--json']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('leaves an existing Codex registration untouched and reports a skill write failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-skill-'));
    const source = join(root, 'SKILL.md');
    const config = join(root, 'codex');
    const args = ['mcp', 'add', 'chort', '--url', 'http://x/mcp'];
    const exec = vi.fn(async (_path: string, _args: string[]) => ({ stdout: '{"name":"chort","transport":{"url":"http://x/mcp"}}', stderr: '' }));
    try {
      await writeFile(source, 'skill');
      await mkdir(join(config, 'skills'), { recursive: true });
      await writeFile(join(config, 'skills/chort'), 'blocked');
      const result = await runConnect({ bin: 'codex', args }, { env: { ...env, CODEX_HOME: config }, home: root, exists: () => true, exec, skillSource: source });
      expect(result.outcome).toBe('failed');
      expect(result.message).toBe(`MCP configured; existing chort skill could not be read at ${join(config, 'skills/chort/SKILL.md')}`);
      expect(exec).toHaveBeenCalledTimes(1);
      expect(exec.mock.calls[0][1]).toEqual(['mcp', 'get', 'chort', '--json']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('rejects stale MCP URLs while preserving the existing registrations', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-existing-'));
    const config = join(root, 'claude');
    const claudeExec = vi.fn(async () => { throw Object.assign(Error('exists'), { code: 1, stderr: 'MCP server chort already exists in user config' }); });
    const codexExec = vi.fn(async () => ({ stdout: '{"transport":{"url":"http://127.0.0.1:1/old"}}', stderr: '' }));
    try {
      await mkdir(config);
      await writeFile(join(config, '.claude.json'), JSON.stringify({ mcpServers: { chort: { type: 'http', url: 'http://127.0.0.1:1/old' }, unrelated: { command: 'keep' } } }));
      const claude = await runConnect({ bin: 'claude', args: ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'chort', 'http://127.0.0.1:2/mcp'] }, { env: { ...env, CLAUDE_CONFIG_DIR: config }, home: root, exists: () => true, exec: claudeExec });
      const codex = await runConnect({ bin: 'codex', args: ['mcp', 'add', 'chort', '--url', 'http://127.0.0.1:2/mcp'] }, { env, home: root, exists: () => true, exec: codexExec });
      expect(claude).toMatchObject({ outcome: 'failed', message: expect.stringContaining('claude mcp remove chort') });
      expect(codex).toMatchObject({ outcome: 'failed', message: expect.stringContaining('codex mcp remove chort') });
      expect(codexExec).toHaveBeenCalledTimes(1);
      expect(JSON.parse(await readFile(join(config, '.claude.json'), 'utf8')).mcpServers.unrelated).toEqual({ command: 'keep' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('reuses legacy aiui registrations without adding a duplicate server', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-existing-'));
    const claudeExec = vi.fn();
    const codexExec = vi.fn(async (_path: string, args: string[]) => {
      if (args[2] === 'chort') throw Object.assign(Error("No MCP server named 'chort' found."), { code: 1 });
      return { stdout: '{"transport":{"url":"http://127.0.0.1:2/mcp"}}', stderr: '' };
    });
    try {
      await writeFile(join(root, '.claude.json'), JSON.stringify({ mcpServers: { aiui: { type: 'http', url: 'http://127.0.0.1:2/mcp' } } }));
      const claude = await runConnect({ bin: 'claude', args: ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'chort', 'http://127.0.0.1:2/mcp/claude-code'] }, { env, home: root, exists: () => true, exec: claudeExec });
      const codex = await runConnect({ bin: 'codex', args: ['mcp', 'add', 'chort', '--url', 'http://127.0.0.1:2/mcp/codex'] }, { env, home: root, exists: () => true, exec: codexExec });
      expect(claude).toEqual({ outcome: 'already' });
      expect(codex).toEqual({ outcome: 'already' });
      expect(claudeExec).not.toHaveBeenCalled();
      expect(codexExec).toHaveBeenCalledTimes(2);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('derives today\'s copy commands from the argument arrays', () => {
    const url = 'http://127.0.0.1:4100/mcp';
    expect(clients.map(client => command(client, url))).toEqual([
      'claude mcp add --scope user --transport http chort http://127.0.0.1:4100/mcp/claude-code',
      'codex mcp add chort --url http://127.0.0.1:4100/mcp/codex',
      'agy mcp add --type http chort http://127.0.0.1:4100/mcp/antigravity',
      'grok mcp add --scope user --transport http chort http://127.0.0.1:4100/mcp/grok',
      'opencode mcp add --global --url http://127.0.0.1:4100/mcp/opencode chort',
      'gemini mcp add --scope user --transport http chort http://127.0.0.1:4100/mcp/gemini-cli',
    ]);
    // Quoted, because zsh reads a bare ? as a file pattern.
    expect(command(clients[0], url + '?profile=code')).toBe('claude mcp add --scope user --transport http chort-code "http://127.0.0.1:4100/mcp/claude-code?profile=code"');
  });

  it('installs skills and checks existing configs for Antigravity, Grok Build, OpenCode, and Gemini CLI', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-cli-agents-'));
    const skillSource = join(root, 'SKILL.md');
    const xdg = join(root, '.config');
    const exec = vi.fn(async () => ({ stdout: 'Added', stderr: '' }));
    const opts = { env: { ...env, XDG_CONFIG_HOME: xdg }, home: root, exists: () => true, exec, skillSource };
    try {
      await writeFile(skillSource, '---\nname: chort\n---\n');
      expect(await runConnect({ bin: 'agy', args: ['mcp', 'add', '--type', 'http', 'chort', 'http://127.0.0.1:4117/mcp/antigravity'] }, opts)).toEqual({ outcome: 'connected' });
      expect(await readFile(join(root, '.gemini/config/skills/chort/SKILL.md'), 'utf8')).toContain('name: chort');

      expect(await runConnect({ bin: 'grok', args: ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'chort', 'http://127.0.0.1:4117/mcp/grok'] }, opts)).toEqual({ outcome: 'connected' });
      expect(await readFile(join(root, '.grok/skills/chort/SKILL.md'), 'utf8')).toContain('name: chort');

      expect(await runConnect({ bin: 'opencode', args: ['mcp', 'add', '--global', '--url', 'http://127.0.0.1:4117/mcp/opencode', 'chort'] }, opts)).toEqual({ outcome: 'connected' });
      expect(await readFile(join(xdg, 'opencode/skills/chort/SKILL.md'), 'utf8')).toContain('name: chort');

      expect(await runConnect({ bin: 'gemini', args: ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'chort', 'http://127.0.0.1:4117/mcp/gemini-cli'] }, opts)).toEqual({ outcome: 'connected' });
      expect(await readFile(join(root, '.gemini/skills/chort/SKILL.md'), 'utf8')).toContain('name: chort');

      // Existing base-URL registrations are detected as `already` without invoking the CLI again.
      exec.mockClear();
      await mkdir(join(root, '.gemini/config'), { recursive: true });
      await writeFile(join(root, '.gemini/config/mcp_config.json'), JSON.stringify({ mcpServers: { chort: { url: 'http://127.0.0.1:4117/mcp' } } }));
      expect(await runConnect({ bin: 'agy', args: ['mcp', 'add', '--type', 'http', 'chort', 'http://127.0.0.1:4117/mcp/antigravity'] }, opts)).toEqual({ outcome: 'already' });

      await writeFile(join(root, '.grok/config.toml'), '[mcp_servers.chort]\nurl = "http://127.0.0.1:4117/mcp"\n');
      expect(await runConnect({ bin: 'grok', args: ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'chort', 'http://127.0.0.1:4117/mcp/grok'] }, opts)).toEqual({ outcome: 'already' });

      await mkdir(join(xdg, 'opencode'), { recursive: true });
      await writeFile(join(xdg, 'opencode/opencode.json'), JSON.stringify({ mcp: { servers: { chort: { type: 'remote', url: 'http://127.0.0.1:4117/mcp', oauth: false } } } }));
      expect(await runConnect({ bin: 'opencode', args: ['mcp', 'add', '--global', '--url', 'http://127.0.0.1:4117/mcp/opencode', 'chort'] }, opts)).toEqual({ outcome: 'already' });

      await writeFile(join(root, '.gemini/settings.json'), JSON.stringify({ mcpServers: { chort: { httpUrl: 'http://127.0.0.1:4117/mcp' } } }));
      expect(await runConnect({ bin: 'gemini', args: ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'chort', 'http://127.0.0.1:4117/mcp/gemini-cli'] }, opts)).toEqual({ outcome: 'already' });
      // A query (Code profile) survives the client-path strip: `/mcp/grok?profile=code` matches a saved `/mcp?profile=code`.
      await writeFile(join(root, '.grok/config.toml'), '[mcp_servers.chort]\nurl = "http://127.0.0.1:4117/mcp?profile=code"\n');
      expect(await runConnect({ bin: 'grok', args: ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'chort', 'http://127.0.0.1:4117/mcp/grok?profile=code'] }, opts)).toEqual({ outcome: 'already' });
      expect(await runConnect({ bin: 'grok', args: ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'chort', 'http://127.0.0.1:4117/mcp/grok'] }, opts)).toMatchObject({ outcome: 'failed' });
      expect(exec).not.toHaveBeenCalled();

      // Differing URLs refuse cleanly without overwriting.
      await writeFile(join(root, '.grok/config.toml'), '[mcp_servers.chort]\nurl = "http://127.0.0.1:9999/mcp"\n');
      expect(await runConnect({ bin: 'grok', args: ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'chort', 'http://127.0.0.1:4117/mcp/grok'] }, opts)).toMatchObject({ outcome: 'failed', message: expect.stringContaining('grok mcp remove chort') });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('adds editor profiles to fixed files, keeping other servers, comments and custom entries intact', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-editors-'));
    try {
      const state = createWorkspaceState(root); await state.load();
      const agents = createAgents({ events: createEvents(), state, home: root, installed: () => true });
      const url = 'http://127.0.0.1:4117/mcp';
      const rows = agents.apps(url).filter(row => row.setup);
      expect(rows.map(r => r.id).sort()).toEqual(['cline', 'windsurf', 'zed']);
      for (const row of rows) {
        const path = join(root, row.file.slice(2));
        expect(await agents.register(row.id, url)).toEqual({ outcome: 'connected' });
        expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(JSON.parse(row.config));
        expect(await agents.register(row.id, url)).toEqual({ outcome: 'already' });
        expect(await agents.register(row.id, url + '?profile=code')).toEqual({ outcome: 'connected' });
        const group = JSON.parse(await readFile(path, 'utf8'))[row.id === 'zed' ? 'context_servers' : 'mcpServers'];
        const key = row.id === 'windsurf' ? 'serverUrl' : 'url';
        expect(group.chort[key]).toBe(url);
        expect(group['chort-code'][key]).toBe(url + '?profile=code');
        if (row.id === 'cline') expect(group.chort.type).toBe('streamableHttp');
        expect((await agents.register(row.id, url + '/other')).outcome).toBe('failed');
        expect(JSON.parse(await readFile(path, 'utf8'))[row.id === 'zed' ? 'context_servers' : 'mcpServers']).toEqual(group);
      }
      const path = join(root, '.config/zed/settings.json');
      await writeFile(path, '{// keep me\n"context_servers":{"other":{"url":"unchanged"},}, "theme":"light"}');
      expect((await agents.register('zed', url)).outcome).toBe('connected');
      const changed = await readFile(path, 'utf8');
      for (const fragment of ['// keep me', 'unchanged', 'light', url]) expect(changed).toContain(fragment);
      for (const bad of ['{', '[]', '{"context_servers":2}', '{"context_servers":{},"context_servers":{}}']) {
        await writeFile(path, bad);
        expect((await agents.register('zed', url)).outcome).toBe('failed');
        expect(await readFile(path, 'utf8')).toBe(bad);
      }
      await rm(path);
      await writeFile(join(root, 'other'), '{}');
      await symlink(join(root, 'other'), path);
      expect((await agents.register('zed', url)).outcome).toBe('failed');
      expect(await readFile(path, 'utf8')).toBe('{}');
      await expect(agents.register('vscode', url)).rejects.toThrow('Unknown agent');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('builds install links and configs from fixed templates and the server URL', () => {
    const url = 'http://127.0.0.1:4100/mcp';
    const byId = Object.fromEntries(apps.map(app => [app.id, app]));
    const cursor = new URL(byId.cursor.link!(url));
    expect(`${cursor.protocol}//${cursor.host}${cursor.pathname}`).toBe('cursor://anysphere.cursor-deeplink/mcp/install');
    expect(cursor.searchParams.get('name')).toBe('chort');
    expect(JSON.parse(Buffer.from(cursor.searchParams.get('config')!, 'base64').toString())).toEqual({ url });
    expect(byId.vscode.link!(url)).toBe(`vscode:mcp/install?${encodeURIComponent('{"name":"chort","type":"http","url":"http://127.0.0.1:4100/mcp"}')}`);
    expect(JSON.parse(byId.vscode.config(url))).toEqual({ servers: { chort: { type: 'http', url } } });
    const codeUrl = `${url}?profile=code`;
    const cursorCode = new URL(byId.cursor.link!(codeUrl));
    expect(cursorCode.searchParams.get('name')).toBe('chort-code');
    expect(JSON.parse(byId.cursor.config(codeUrl))).toEqual({ mcpServers: { 'chort-code': { url: codeUrl } } });
    expect(byId.vscode.link!(codeUrl)).toBe(`vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'chort-code', type: 'http', url: codeUrl }))}`);
    expect(JSON.parse(byId.vscode.config(codeUrl))).toEqual({ servers: { 'chort-code': { type: 'http', url: codeUrl } } });
    expect(JSON.parse(byId['claude-desktop'].config(codeUrl))).toEqual({ mcpServers: { 'chort-code': { type: 'http', url: codeUrl } } });
    expect(installed({ app: 'Cursor.app' }, { home, exists: path => path === join(home, 'Applications/Cursor.app') })).toBe(true);
    expect(installed({ bin: 'gemini' }, { env: { PATH: join(home, 'a') }, home, exists: () => false })).toBe(false);
  });

  it('includes version-manager bin directories in searchDirs and expands nvm/fnm newest-first', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-dirs-'));
    try {
      await mkdir(join(root, '.nvm/versions/node/v18.19.0/bin'), { recursive: true });
      await mkdir(join(root, '.nvm/versions/node/v22.14.0/bin'), { recursive: true });
      await mkdir(join(root, '.local/share/fnm/node-versions/v20.11.0/installation/bin'), { recursive: true });
      await mkdir(join(root, 'Library/Application Support/fnm/node-versions/v22.0.0/installation/bin'), { recursive: true });
      const dirs = searchDirs({}, root);
      expect(dirs).toContain(join(root, '.volta/bin'));
      expect(dirs).toContain(join(root, '.local/share/mise/shims'));
      expect(dirs).toContain(join(root, '.asdf/shims'));
      expect(dirs).toContain(join(root, '.bun/bin'));
      const nvm22 = dirs.indexOf(join(root, '.nvm/versions/node/v22.14.0/bin'));
      const nvm18 = dirs.indexOf(join(root, '.nvm/versions/node/v18.19.0/bin'));
      expect(nvm22).toBeGreaterThan(-1);
      expect(nvm18).toBeGreaterThan(nvm22);
      expect(dirs).toContain(join(root, '.local/share/fnm/node-versions/v20.11.0/installation/bin'));
      expect(dirs).toContain(join(root, 'Library/Application Support/fnm/node-versions/v22.0.0/installation/bin'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('tells new agents apart by the client name they send', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-connect-'));
    try {
      const state = createWorkspaceState(root); await state.load();
      const agents = createAgents({ events: createEvents(), state, installed: () => false });
      expect([
        'cursor-vscode', 'Visual Studio Code', 'opencode', 'gemini-cli-mcp-client', 'claude-code',
        'Antigravity', 'antigravity-vscode', 'agy', 'Grok Build', 'grok-cli', 'Windsurf', 'windsurf-vscode',
        'Claude Desktop', 'claude-ai', 'Zed', 'zed-editor', 'customized-tool',
      ].map(name => agents.identify(name).id)).toEqual([
        'cursor', 'vscode', 'opencode', 'gemini-cli', 'claude-code',
        'antigravity', 'antigravity', 'antigravity', 'grok', 'grok', 'windsurf', 'windsurf',
        'claude-desktop', 'claude-desktop', 'zed', 'zed', 'agent',
      ]);
      expect(agents.connect('http://x/mcp').map(row => row.found)).toEqual([false, false, false, false, false, false]);
      const byId = Object.fromEntries(agents.apps('http://127.0.0.1:4117/mcp').map(app => [app.id, app]));
      expect(JSON.parse(byId.windsurf.config)).toEqual({ mcpServers: { chort: { serverUrl: 'http://127.0.0.1:4117/mcp' } } });
      expect(JSON.parse(byId['claude-desktop'].config)).toEqual({ mcpServers: { chort: { type: 'http', url: 'http://127.0.0.1:4117/mcp' } } });
      expect(JSON.parse(byId.zed.config)).toEqual({ context_servers: { chort: { url: 'http://127.0.0.1:4117/mcp' } } });
      expect(byId.zed.lastSeen).toBeNull();
      await agents.seen(agents.identify('Zed'));
      expect(agents.apps('http://127.0.0.1:4117/mcp').find(app => app.id === 'zed')?.lastSeen).toEqual(expect.any(String));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('refuses unknown ids and runs only the known client with the server URL', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-connect-'));
    try {
      const state = createWorkspaceState(root); await state.load();
      const fake = vi.fn(async () => ({ outcome: 'connected' as const }));
      const agents = createAgents({ events: createEvents(), state, root, run: fake });
      await expect(agents.register('rm', 'http://127.0.0.1:1/mcp')).rejects.toThrow('Unknown agent');
      await expect(agents.register('__proto__', 'http://127.0.0.1:1/mcp')).rejects.toThrow('Unknown agent');
      expect(fake).not.toHaveBeenCalled();
      await agents.register('codex', 'http://127.0.0.1:1/mcp');
      expect(fake).toHaveBeenCalledWith({ bin: 'codex', args: ['mcp', 'add', 'chort', '--url', 'http://127.0.0.1:1/mcp/codex'] }, { skillSource: join(root, 'skills/chort/SKILL.md') });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('accepts agents.connect only from the app\'s own origin', async () => {
    const api = vi.fn(async () => ({ body: { outcome: 'connected' } }));
    const server = await createHttp({ port: 0, api });
    const port = (server.address() as AddressInfo).port;
    const post = (path: string, headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{"id":"codex"}' });
    try {
      expect((await post('/api/agents.connect', {})).status).toBe(403);
      expect((await post('/api/agents%2Econnect', {})).status).toBe(403);
      expect((await post('/api/agents.connect', { origin: 'https://evil.test' })).status).toBe(403);
      expect(api).not.toHaveBeenCalled();
      expect((await post('/api/agents.connect', { origin: `http://127.0.0.1:${port}` })).status).toBe(200);
      expect((await post('/api/agents.list', {})).status).toBe(200);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});
