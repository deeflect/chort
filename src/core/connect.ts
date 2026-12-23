import { applyEdits, getNodeValue, modify, parseTree, type Node, type ParseError } from 'jsonc-parser';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, readdirSync } from 'node:fs';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';

export type ConnectOutcome = { outcome: 'connected' | 'already' | 'missing' | 'failed'; message?: string };
type Exec = (bin: string, args: string[], options: { timeout: number; maxBuffer: number; cwd: string; env: NodeJS.ProcessEnv; windowsVerbatimArguments?: boolean }) => Promise<{ stdout: string; stderr: string }>;
type Deps = { env?: NodeJS.ProcessEnv; home?: string; exists?: (path: string) => boolean; exec?: Exec; skillSource?: string };

const executable = (path: string) => { try { accessSync(path, constants.X_OK); return true; } catch { return false; } };
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const CLIENT_PATH = /\/(?:claude-code|claude|codex|antigravity|grok|opencode|gemini-cli)$/;
// The client-named path (`/mcp/codex`) and the base path (`/mcp`) are one endpoint; the query (`?profile=code`) still has to match.
const baseEndpoint = (url: string) => { try { const parsed = new URL(url); parsed.pathname = parsed.pathname.replace(CLIENT_PATH, ''); return parsed.href; } catch { return url.replace(CLIENT_PATH, ''); } };
const sameEndpoint = (saved: string | undefined, requested: string | undefined) => !!saved && !!requested && (saved === requested || saved === baseEndpoint(requested));
const requestedUrl = (args: string[]) => args.find(arg => /^https?:\/\//i.test(arg));
const claudeConfigFile = (env: NodeJS.ProcessEnv, home: string) => join(env.CLAUDE_CONFIG_DIR || home, '.claude.json');
const xdgConfig = (env: NodeJS.ProcessEnv, home: string) => env.XDG_CONFIG_HOME || join(home, '.config');
const agyConfigFiles = (home: string) => [join(home, '.gemini/config/mcp_config.json'), join(home, '.gemini/antigravity/mcp_config.json')];
const grokConfigFile = (home: string) => join(home, '.grok/config.toml');
const opencodeConfigFile = (env: NodeJS.ProcessEnv, home: string) => join(xdgConfig(env, home), 'opencode/opencode.json');
const geminiConfigFile = (home: string) => join(home, '.gemini/settings.json');
function tomlServerUrl(toml: string, name: string): string | undefined {
  const section = new RegExp(`^\\s*\\[mcp_servers\\.(?:${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|"${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}")\\]\\s*$`, 'm');
  const match = section.exec(toml);
  if (!match) return undefined;
  const rest = toml.slice(match.index + match[0].length);
  const next = rest.search(/^\s*\[/m);
  const body = next < 0 ? rest : rest.slice(0, next);
  return /^\s*url\s*=\s*["']([^"']+)["']/m.exec(body)?.[1];
}
function skillConfigDir(bin: string, env: NodeJS.ProcessEnv, home: string): string | null {
  switch (bin) {
    case 'codex': return env.CODEX_HOME || join(home, '.codex');
    case 'claude': return env.CLAUDE_CONFIG_DIR || join(home, '.claude');
    case 'agy': return join(home, '.gemini/config');
    case 'grok': return join(home, '.grok');
    case 'opencode': return join(xdgConfig(env, home), 'opencode');
    case 'gemini': return join(home, '.gemini');
    default: return null;
  }
}

function versionBins(base: string, ...tail: string[]): string[] {
  try {
    return readdirSync(base, { withFileTypes: true })
      .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
      .map(entry => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map(name => join(base, name, ...tail));
  } catch { return []; }
}

// The desktop app does not inherit the login shell's PATH, so also look where these CLIs usually install.
export function searchDirs(env: NodeJS.ProcessEnv, home: string): string[] {
  const dirs = [
    ...(env.PATH ?? env.Path ?? '').split(delimiter),
    join(home, '.local/bin'),
    join(home, '.claude/local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.npm-global/bin'),
    join(home, '.volta/bin'),
    join(home, '.local/share/mise/shims'),
    join(home, '.asdf/shims'),
    join(home, '.bun/bin'),
    ...versionBins(join(home, '.nvm/versions/node'), 'bin'),
    ...versionBins(join(home, '.local/share/fnm/node-versions'), 'installation', 'bin'),
    ...versionBins(join(home, 'Library/Application Support/fnm/node-versions'), 'installation', 'bin'),
    env.npm_config_prefix && join(env.npm_config_prefix, 'bin'),
    process.platform === 'win32' && env.npm_config_prefix,
    process.platform === 'win32' && env.APPDATA && join(env.APPDATA, 'npm'),
  ];
  return [...new Set(dirs.filter((dir): dir is string => !!dir))];
}

export function resolveBin(bin: string, env: NodeJS.ProcessEnv, home: string, exists: (path: string) => boolean = executable): string | null {
  for (const dir of searchDirs(env, home)) for (const name of process.platform === 'win32' ? [`${bin}.exe`, `${bin}.cmd`, `${bin}.bat`, bin] : [bin]) if (exists(join(dir, name))) return join(dir, name);
  if (process.platform === 'darwin' && bin === 'codex') for (const dir of ['/Applications', join(home, 'Applications')]) {
    const path = join(dir, 'Codex.app/Contents/Resources/codex-cli/bin/codex');
    if (exists(path)) return path;
  }
  return null;
}

// cmd.exe needs an outer quote around the whole command to keep a quoted .cmd path with spaces intact.
export function windowsCommand(path: string, args: string[]): string {
  if (/["%!^\r\n]/.test(path) || args.some(arg => !/^[a-z0-9:/._-]+(?:\?profile=code)?$/i.test(arg))) throw Error('Unsafe CLI command');
  return `""${path}" ${args.join(' ')}"`;
}

// Stat only: a CLI on the search path, or a macOS app bundle in /Applications or ~/Applications.
export function installed(spec: { bin?: string; app?: string }, deps: Deps = {}): boolean {
  const env = deps.env ?? process.env, home = deps.home ?? homedir(), exists = deps.exists ?? executable;
  if (spec.bin && resolveBin(spec.bin, env, home, exists) !== null) return true;
  return !!spec.app && ['/Applications', join(home, 'Applications')].some(dir => exists(join(dir, spec.app!)));
}

// Both the path and the snippet come from the editor registry, never from the request.
export async function addEditorServer(file: string, snippet: string, home = homedir()): Promise<ConnectOutcome> {
  const path = join(home, file.slice(2));
  const [section, servers] = Object.entries(JSON.parse(snippet))[0];
  const [name, entry] = Object.entries(servers as Record<string, Record<string, string>>)[0];
  const failed = { outcome: 'failed' as const, message: `Could not safely update ${file}. Check the file or use Install manually.` };
  try {
    const stat = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!stat) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, snippet + '\n', { flag: 'wx', mode: 0o600 });
      return { outcome: 'connected' };
    }
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024 || stat.nlink !== 1) return failed;
    const original = await readFile(path, 'utf8');
    const errors: ParseError[] = [];
    const root = parseTree(original, errors, { allowTrailingComma: true });
    if (errors.length || root?.type !== 'object') return failed;
    const member = (obj: Node, key: string) => {
      const matches = obj.children?.filter(p => p.children?.[0].value === key) ?? [];
      if (matches.length > 1) throw Error('Duplicate config key');
      return matches[0]?.children?.[1];
    };
    const group = member(root, section);
    if (group && group.type !== 'object') return failed;
    const existing = group && member(group, name);
    if (existing) {
      const saved = getNodeValue(existing);
      if (saved?.disabled || !Object.entries(entry).every(([k, v]) => saved?.[k] === v)) return failed;
      return { outcome: 'already' };
    }
    const edits = modify(original, [section, name], entry, { formattingOptions: { insertSpaces: true, tabSize: 2 } });
    const temp = path + '.' + randomUUID();
    try {
      await writeFile(temp, applyEdits(original, edits), { flag: 'wx', mode: 0o600 });
      if ((await lstat(path)).ino !== stat.ino || await readFile(path, 'utf8') !== original) return failed;
      await rename(temp, path);
      return { outcome: 'connected' };
    } finally { await unlink(temp).catch(() => {}); }
  } catch { return failed; }
}

// Runs a client's own CLI with a fixed argument array (no shell) and maps the result to what the card shows.
export async function runConnect(spec: { bin: string; args: string[] }, deps: Deps = {}): Promise<ConnectOutcome> {
  const env = deps.env ?? process.env, home = deps.home ?? homedir();
  const path = resolveBin(spec.bin, env, home, deps.exists);
  if (!path) return { outcome: 'missing' };
  let skill: Buffer | undefined;
  if (deps.skillSource) try { skill = await readFile(deps.skillSource); }
  catch { return { outcome: 'failed', message: 'Bundled chort skill unavailable' }; }
  // npm-installed CLIs start with `#!/usr/bin/env node`; node usually sits beside them or in the same search dirs.
  const childEnv: NodeJS.ProcessEnv = { ...env, PATH: [dirname(path), ...searchDirs(env, home)].join(delimiter) };
  if (process.platform === 'win32') delete childEnv.Path;
  const exec = deps.exec ?? (promisify(execFile) as unknown as Exec);
  const options = { timeout: 15_000, maxBuffer: 64 * 1024, cwd: home, env: childEnv };
  let outcome: ConnectOutcome = { outcome: 'connected' };
  const batch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(path);
  const invoke = (args: string[]) => exec(batch ? process.env.ComSpec ?? 'cmd.exe' : path, batch ? ['/d', '/v:off', '/s', '/c', windowsCommand(path, args)] : args, { ...options, windowsVerbatimArguments: batch });
  // Check existing server configs before running add so an existing differing URL is never silently overwritten.
  const names = spec.args.includes('chort-code') ? ['chort-code'] : ['chort', 'aiui'];
  const targetUrl = requestedUrl(spec.args);
  if (spec.bin === 'codex') {
    for (const name of names) {
      try {
        const existing = JSON.parse((await invoke(['mcp', 'get', name, '--json'])).stdout) as { transport?: { url?: string } };
        if (!sameEndpoint(existing.transport?.url, targetUrl)) return { outcome: 'failed', message: `Existing ${name} URL differs. Run codex mcp remove ${name}, then retry Add.` };
        outcome = { outcome: 'already' };
        break;
      } catch (raw) {
        const error = raw as { code?: unknown; stderr?: string; message?: string };
        if (error.code === 'ENOENT') return { outcome: 'missing' };
        if (!new RegExp(`No MCP server named '${name}' found`).test(`${error.stderr ?? ''}\n${error.message ?? ''}`)) return { outcome: 'failed', message: 'Could not check existing Codex MCP server' };
      }
    }
  }
  if (spec.bin === 'claude' && outcome.outcome !== 'already') {
    try {
      const saved = JSON.parse(await readFile(claudeConfigFile(env, home), 'utf8')) as { mcpServers?: Record<string, { url?: string }> };
      const name = names.find(name => saved.mcpServers?.[name]);
      if (name) {
        if (!sameEndpoint(saved.mcpServers![name].url, targetUrl)) return { outcome: 'failed', message: `Existing ${name} URL differs. Run claude mcp remove ${name} -s user, then retry Add.` };
        outcome = { outcome: 'already' };
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { outcome: 'failed', message: 'Could not check existing Claude Code MCP server' }; }
  }
  if (spec.bin === 'agy' && outcome.outcome !== 'already') {
    for (const file of agyConfigFiles(home)) {
      try {
        const saved = JSON.parse(await readFile(file, 'utf8')) as { mcpServers?: Record<string, { url?: string; serverUrl?: string }> };
        const name = names.find(name => saved.mcpServers?.[name]);
        if (name) {
          const entry = saved.mcpServers![name];
          if (!sameEndpoint(entry.url ?? entry.serverUrl, targetUrl)) return { outcome: 'failed', message: `Existing ${name} URL differs. Run agy mcp remove ${name}, then retry Add.` };
          outcome = { outcome: 'already' };
          break;
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { outcome: 'failed', message: 'Could not check existing Antigravity MCP server' }; }
    }
  }
  if (spec.bin === 'grok' && outcome.outcome !== 'already') {
    try {
      const toml = await readFile(grokConfigFile(home), 'utf8');
      for (const name of names) {
        const savedUrl = tomlServerUrl(toml, name);
        if (savedUrl !== undefined) {
          if (!sameEndpoint(savedUrl, targetUrl)) return { outcome: 'failed', message: `Existing ${name} URL differs. Run grok mcp remove ${name}, then retry Add.` };
          outcome = { outcome: 'already' };
          break;
        }
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { outcome: 'failed', message: 'Could not check existing Grok Build MCP server' }; }
  }
  if (spec.bin === 'opencode' && outcome.outcome !== 'already') {
    try {
      const saved = JSON.parse(await readFile(opencodeConfigFile(env, home), 'utf8')) as { mcp?: { servers?: Record<string, { url?: string }> } & Record<string, { url?: string }> };
      const servers = saved.mcp?.servers ?? saved.mcp;
      const name = names.find(name => servers && typeof servers[name] === 'object' && servers[name]?.url);
      if (name) {
        if (!sameEndpoint(servers![name].url, targetUrl)) return { outcome: 'failed', message: `Existing ${name} URL differs in opencode.json. Update or remove it, then retry Add.` };
        outcome = { outcome: 'already' };
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { outcome: 'failed', message: 'Could not check existing OpenCode MCP server' }; }
  }
  if (spec.bin === 'gemini' && outcome.outcome !== 'already') {
    try {
      const saved = JSON.parse(await readFile(geminiConfigFile(home), 'utf8')) as { mcpServers?: Record<string, { httpUrl?: string; url?: string }> };
      const name = names.find(name => saved.mcpServers?.[name]);
      if (name) {
        const entry = saved.mcpServers![name];
        if (!sameEndpoint(entry.httpUrl ?? entry.url, targetUrl)) return { outcome: 'failed', message: `Existing ${name} URL differs. Run gemini mcp remove ${name} -s user, then retry Add.` };
        outcome = { outcome: 'already' };
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { outcome: 'failed', message: 'Could not check existing Gemini CLI MCP server' }; }
  }
  try {
    if (outcome.outcome !== 'already') await invoke(spec.args);
  } catch (raw) {
    const error = raw as { code?: unknown; killed?: boolean; signal?: string | null; stdout?: string; stderr?: string; message?: string };
    if (error.code === 'ENOENT') return { outcome: 'missing' };
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { outcome: 'failed', message: 'Too much output' };
    if (error.killed || error.signal) return { outcome: 'failed', message: 'Timed out' };
    const text = `${error.stderr ?? ''}\n${error.stdout ?? ''}`;
    if (/already exists/i.test(text)) {
      // Only Claude Code's config is read back here; other CLIs had their config checked before the add.
      if (spec.bin === 'claude') try {
        const saved = JSON.parse(await readFile(claudeConfigFile(env, home), 'utf8')) as { mcpServers?: Record<string,{ url?: string }> };
        if (!sameEndpoint(saved.mcpServers?.[names[0]]?.url, targetUrl)) return { outcome: 'failed', message: 'Existing chort URL differs. Run claude mcp remove chort -s user, then retry Add.' };
      } catch { return { outcome: 'failed', message: 'Could not verify existing Claude Code MCP server' }; }
      outcome = { outcome: 'already' };
    }
    else {
      const line = (text.split('\n').map(part => part.trim()).find(Boolean) ?? error.message ?? 'Failed').slice(0, 200);
      return { outcome: 'failed', message: line };
    }
  }
  async function installSkill(skill: Buffer, target: string): Promise<ConnectOutcome> {
    const marker = join(dirname(target), basename(target) === 'SKILL.md' ? '.installed-sha256' : '.'+basename(target)+'.sha256');
    try {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, skill, { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return { outcome: 'failed', message: `MCP configured; chort skill could not be installed: ${(error as Error).message}` };
      try {
        const current = await readFile(target);
        if (!current.equals(skill)) {
          const previous = await readFile(marker, 'utf8').catch(() => '');
          if (previous !== digest(current)) return { outcome: 'failed', message: `MCP configured; customized chort skill kept at ${target}` };
          const temporary = `${target}.${randomUUID()}.tmp`;
          try { await writeFile(temporary, skill, { flag: 'wx' }); await rename(temporary, target); }
          catch (error) { await unlink(temporary).catch(() => {}); return { outcome: 'failed', message: `MCP configured; chort skill could not be updated: ${(error as Error).message}` }; }
        }
      } catch { return { outcome: 'failed', message: `MCP configured; existing chort skill could not be read at ${target}` }; }
    }
    try { await writeFile(marker, digest(skill)); }
    catch (error) { return { outcome: 'failed', message: `MCP configured; chort skill update marker could not be saved: ${(error as Error).message}` }; }
    return outcome;
  }
  if (skill && deps.skillSource) {
    const config = skillConfigDir(spec.bin, env, home);
    if (!config) return outcome;
    const code = basename(dirname(deps.skillSource)) === 'chort-code';
    const target = join(config, 'skills', code ? 'chort-code' : 'chort');
    const main = await installSkill(skill,join(target,'SKILL.md'));
    if (main.outcome === 'failed') return main;
    for (const name of readdirSync(dirname(deps.skillSource)).filter(n => n.endsWith('.md') && n !== 'SKILL.md')) {
      const result = await installSkill(await readFile(join(dirname(deps.skillSource),name)),join(target,name));
      if (result.outcome === 'failed') return result;
    }
  }
  return outcome;
}
