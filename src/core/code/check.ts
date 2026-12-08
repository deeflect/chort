import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { localFile, type Manifest } from './manifest.ts';
import { sourceFiles } from './source.ts';

const run = promisify(execFile);
export async function projectRevision(root: string) {
  const hash = createHash('sha256');
  for (const name of await sourceFiles(root)) {
    const bytes = await readFile(await localFile(root, name));
    hash.update(JSON.stringify([name,bytes.length])).update(bytes);
  }
  return hash.digest('hex');
}

export function lintSource(file: string, source: string) {
  const issues: { file: string; line: number; rule: string }[] = [];
  const lines = source.split(/\r?\n/);
  if (lines.filter((_,i) => i < lines.length-1 || lines[i]).length > 180) issues.push({ file, line: 181, rule: 'file-length' });
  for (const [i,line] of lines.entries()) {
    const add = (rule: string) => issues.push({ file, line: i+1, rule });
    if (file !== 'tokens.css' && /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/i.test(line)) add('raw-color');
    if (/(?:from\s*|import\s*\(?\s*|require\(\s*)['"](?:chort|react-router(?:-dom)?|next\/(?:auth|navigation|router)|next-auth|@auth\/[^'"]+|@clerk\/[^'"]+|firebase\/auth|axios|swr|@tanstack\/react-query|zustand|redux|react-redux|@reduxjs\/toolkit|node-fetch|react-hook-form|formik)(?:\/|['"])|\bfetch\s*\(/.test(line)) add('banned-dependency');
    if (/transition(?:-property)?\s*:\s*(?:all\b|[^;}]*\b(?:width|height|top|left|margin|padding)\b)|transition-(?:all\b|\[[^\]]*\b(?:width|height|top|left|margin|padding)\b)/.test(line)) add('layout-transition');
    if (/outline:\s*none\b/.test(line) || (/\boutline-none\b/.test(line) && !/\bfocus-visible:/.test(line))) add('outline-none');
    if (/\b(?:setInterval|requestAnimationFrame)\s*\(/.test(line)) add('timer-animation');
    if (/(?:animation|transition)-duration:\s*0?\.01ms\s*!important/i.test(line)) add('reduced-motion-kill');
    if (/\blorem\s+ipsum\b/i.test(line)) add('placeholder-copy');
    if (/\b(?:min-|max-)?h-screen\b|\b100vh\b/.test(line)) add('viewport-height');
    if (/\bwill-change(?:\s*:|-(?:auto|scroll|contents|transform))\b|\bwillChange\s*:|transition(?:-property)?\s*:[^;}]*\b(?:backdrop-)?filter\b|transition-\[[^\]]*\b(?:backdrop-)?filter\b/.test(line)) add('expensive-animation');
  }
  if (/\.[jt]sx$/.test(file)) {
    const lineAt = (index: number) => source.slice(0, index).split(/\r?\n/).length;
    const attrs = String.raw`(?:[^>{}]|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})*`;
    for (const m of source.matchAll(new RegExp(`<(?:div|span)\\b(${attrs})>`, 'g'))) {
      if (/\bonClick\s*=/.test(m[1]) && !/\brole\s*=/.test(m[1])) issues.push({ file, line: lineAt(m.index!), rule: 'clickable-non-button' });
    }
    for (const m of source.matchAll(new RegExp(`<button\\b(${attrs})>\\s*(?:<[A-Z][\\w.]*\\b${attrs}\\/>|<svg\\b[\\s\\S]*?<\\/svg>)\\s*<\\/button>`, 'g'))) {
      if (!/\b(?:aria-label|aria-labelledby|title)\s*=/.test(m[1])) issues.push({ file, line: lineAt(m.index!), rule: 'unlabeled-icon-button' });
    }
  }
  return issues;
}

export function lintManifest(manifest: Manifest) {
  const issues: { file: string; line: number; rule: string }[] = [];
  for (const [i, el] of (manifest.system?.elements ?? []).entries()) {
    const line = i + 1;
    if (/^(?:sections|boards)\//.test(el.source ?? '') || /^(?:sections|boards)\//.test(el.module)) {
      issues.push({ file: 'chort.json', line, rule: 'system-element-section' });
    }
    if (/(?:^|[-_\s])(?:list|shelf|section|footer|page)s?$/i.test(el.id) || /(?:^|[-_\s])(?:list|shelf|section|footer|page)s?$/i.test(el.name.trim())) {
      issues.push({ file: 'chort.json', line, rule: 'system-element-wrapper' });
    }
  }
  for (const [i, cmp] of (manifest.system?.components ?? []).entries()) {
    const line = i + 1;
    if (/^boards\//.test(cmp.source ?? '') || /^boards\//.test(cmp.module)) {
      issues.push({ file: 'chort.json', line, rule: 'system-component-board' });
    }
  }
  return issues;
}

export function projectChecks() {
  const cache = new Map<string, { rev: string; result: Promise<{ diagnostics: string; lint: ReturnType<typeof lintSource> }> }>();
  async function check(root: string) {
    const bin = await localFile(root, 'node_modules/typescript/bin/tsc').catch(() =>
      createRequire(import.meta.url).resolve('typescript/bin/tsc'),
    );
    const diagnostics = await run(process.execPath, [bin, '--noEmit','--pretty','false'], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 60000, maxBuffer: 1024*1024 })
      .then(() => '', (e: { stdout?: string; stderr?: string; message: string }) => e.stdout || e.stderr || e.message);
    const lint = [];
    for (const name of await sourceFiles(root)) if (/\.(?:[jt]sx?|css)$/.test(name)) {
      lint.push(...lintSource(name, await readFile(await localFile(root,name),'utf8')));
    }
    return { diagnostics, lint };
  }
  return (root: string, rev: string) => {
    const saved = cache.get(root);
    if (saved?.rev === rev) return saved.result;
    const result = check(root);
    cache.set(root,{ rev, result });
    result.catch(() => { if (cache.get(root)?.result === result) cache.delete(root); });
    return result;
  };
}
