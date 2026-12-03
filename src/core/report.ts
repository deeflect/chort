import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { join } from 'node:path';
import type { SystemInfo } from '../shared/api.ts';
import { REPORT_ERROR, validateReport } from '../shared/report.ts';

const run = (command: string, args: string[], cwd?: string) => {
  try { return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim(); } catch { return ''; }
};

// commit: git when running from a checkout (guarded so macOS never prompts to install git), else the one build:core writes into dist-core/package.json.
export function systemInfo(root: string, pkg: { version?: unknown; commit?: unknown }): SystemInfo {
  const commit = (existsSync(join(root, '.git')) && run('git', ['rev-parse', '--short', 'HEAD'], root)) || (typeof pkg.commit === 'string' && pkg.commit) || 'unknown';
  const name = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform as string] ?? process.platform;
  const os = `${name} ${(process.platform === 'darwin' && run('sw_vers', ['-productVersion'])) || release()}`;
  return { version: String(pkg.version ?? '0.0.0'), commit, os, arch: process.arch };
}

const lines: string[] = [];
let capturing = false;

// Keeps the last 200 lines this process writes to stdout/stderr; installs once per process.
export function captureLogs() {
  if (capturing) return;
  capturing = true;
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      lines.push(...String(chunk).split('\n').filter(line => line.trim()));
      lines.splice(0, lines.length - 200);
      return write(chunk, ...rest);
    }) as typeof stream.write;
  }
}

// Capped to what the chort.design Worker accepts.
export const recentLogs = () => lines.join('\n').split(homedir()).join('~').slice(-200_000);

export async function sendReport(raw: Record<string, unknown>, system: SystemInfo, logs: string, url = process.env.CHORT_REPORT_URL ?? 'https://chort.design/api/report'): Promise<{ ref: string }> {
  const { text, email, screenshot, crash } = validateReport(raw);
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ text, email, system, logs: raw.logs === true ? logs : undefined, crash, screenshot }),
    });
    const ref = response.ok ? (await response.json() as { ref?: unknown }).ref : undefined;
    if (typeof ref === 'string') return { ref };
  } catch {}
  throw Error(REPORT_ERROR);
}
