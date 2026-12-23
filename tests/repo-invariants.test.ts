import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { examples } from '../src/core/tools/contract.ts';
import { projectTool } from '../src/core/code/workflow.ts';
import { codeTools } from '../src/core/code/profile.ts';
import viteConfig from '../vite.config.ts';

const walk = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        if (e.name === 'node_modules' || e.name.startsWith('.')) return [];
        const p = join(dir, e.name);
        return e.isDirectory() ? walk(p) : [p];
      })
    : [];

describe('repo invariants', () => {
  it('keeps private machine paths out of all publicly exported directories', () => {
    const machinePath = /(?:^|['"`(,\s])\/(?:Users|Volumes)\/[A-Za-z0-9._-]+\//;
    const localOnlyTools = new Set(['ship.sh', 'stage-public.sh', 'publish-opensource.sh', 'paper-pain-audit.py', 'paper-usage.py', 'replay-paper-calls.ts']);
    const shipped = ['src', 'electron', 'site', 'skills', 'templates', 'bin', 'tools', 'fixtures/cases', 'design/installer', 'design/mark/svg']
      .flatMap(walk)
      .filter(f => /\.(?:[cm]?[jt]sx?|css|html|json|md|sh|astro|txt)$/.test(f))
      .filter(f => !(f.startsWith('tools/') && localOnlyTools.has(f.slice(6))));
    const leaks = shipped.filter(f => machinePath.test(readFileSync(f, 'utf8')));
    expect(leaks).toEqual([]);
  });

  it('keeps private working folders out of shipped directories', () => {
    const leaks = ['src', 'electron', 'skills', 'templates'].flatMap(walk)
      .filter(f => /\.(?:[cm]?[jt]sx?|css|html|json|md|astro|txt)$/.test(f))
      .filter(f => /\.maintain\/|docs\/reference\//.test(readFileSync(f, 'utf8')));
    expect(leaks).toEqual([]);
  });

  it('keeps every tool name mentioned in skills/chort/SKILL.md and MCP instructions in sync with the registry', () => {
    const registered = new Set([...Object.keys(examples), projectTool.name]);
    const skill = readFileSync('skills/chort/SKILL.md', 'utf8');
    const mcp = readFileSync('src/core/mcp.ts', 'utf8').match(/const instructions = '([\s\S]*?)';/)?.[1] ?? '';
    const mentioned = new Set([
      ...[...skill.matchAll(/`([a-z]+_[a-z_]+)\s*\(/g)].map(m => m[1]),
      ...[...mcp.matchAll(/\b([a-z]+_[a-z_]+)\b/g)].map(m => m[1]).filter(n => !['layer_name'].includes(n)),
    ]);
    const unknown = [...mentioned].filter(name => !registered.has(name));
    expect(unknown).toEqual([]);
  });

  it('keeps skills/chort-code/SKILL.md within 4 KB and aligned with codeTools', () => {
    const raw = readFileSync('skills/chort-code/SKILL.md', 'utf8');
    expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(4096);
    const known = new Set(codeTools.map(t => t.name));
    const tableTools = [...raw.matchAll(/\|\s*`([a-z]+_[a-z_]+)`\s*\|$/gm)].map(m => m[1]);
    expect(tableTools.length).toBeGreaterThanOrEqual(known.size);
    expect(tableTools.filter(name => !known.has(name))).toEqual([]);
    const actions = [...raw.matchAll(/^\|[^|]*\|[^|]*\|\s*`([a-z]+)`\s*\|[^|]*\|$/gm)].map(m => m[1]);
    expect(actions).toHaveLength(tableTools.length);
    expect(actions.filter(name => !(projectTool.schema.shape.action.options as string[]).includes(name))).toEqual([]);
  });

  it('keeps HANDOFF.md within 6 KB when present', () => {
    if (!existsSync('HANDOFF.md')) return;
    expect(Buffer.byteLength(readFileSync('HANDOFF.md', 'utf8'), 'utf8')).toBeLessThanOrEqual(6144);
  });

  it('keeps public release staging paths valid when present', () => {
    if (!existsSync('tools/stage-public.sh')) return;
    const script = readFileSync('tools/stage-public.sh', 'utf8');
    const dirsBlock = script.match(/dirs = \[([\s\S]*?)\]/)?.[1] ?? '';
    const filesBlock = script.match(/files = \[([\s\S]*?)\]/)?.[1] ?? '';
    const paths = [...(dirsBlock + filesBlock).matchAll(/'([^']+)'/g)].map(m => m[1]);
    expect(paths.length).toBeGreaterThan(0);
    const missing = paths.filter(p => !existsSync(p));
    expect(missing).toEqual([]);
  });

  it('bundles skills, templates/code, and bin/chort.mjs in Electron extraResources', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    const sources = new Set((pkg.build?.extraResources ?? []).map((r: { from: string }) => r.from));
    expect([...sources]).toEqual(expect.arrayContaining(['skills', 'templates/code', 'templates/astro', 'bin/chort.mjs']));
  });

  it('enforces module import boundaries documented in ARCHITECTURE.md', () => {
    const importsOf = (file: string) =>
      [...readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
    const violations: string[] = [];
    for (const file of walk('src/shared').filter(f => /\.[cm]?[jt]sx?$/.test(f))) {
      for (const spec of importsOf(file)) {
        if (spec.startsWith('node:') || /(?:^|\/)(?:core|web|electron|site)(?:\/|$)/.test(spec)) violations.push(`${file} -> ${spec}`);
      }
    }
    for (const file of walk('src/core/doc').filter(f => /\.[cm]?[jt]sx?$/.test(f))) {
      for (const spec of importsOf(file)) {
        if (/(?:^|\/)(?:web|tools|worker|code)(?:\/|$)/.test(spec)) violations.push(`${file} -> ${spec}`);
      }
    }
    for (const file of walk('src/web').filter(f => /\.[cm]?[jt]sx?$/.test(f))) {
      for (const spec of importsOf(file)) {
        if (spec.startsWith('node:') || /(?:^|\/)(?:core|electron|site)(?:\/|$)/.test(spec)) violations.push(`${file} -> ${spec}`);
      }
    }
    for (const spec of importsOf('site/worker.ts')) {
      if (spec.startsWith('node:') || /(?:^|\/)(?:core|electron)(?:\/|$)/.test(spec)) violations.push(`site/worker.ts -> ${spec}`);
    }
    expect(violations).toEqual([]);
  });

  it('excludes release/** and bench/** in vite.config.ts test config', () => {
    const exclude = (viteConfig as { test?: { exclude?: string[] } }).test?.exclude ?? [];
    expect(exclude).toEqual(expect.arrayContaining(['release/**', 'bench/**']));
  });

  it('keeps every file listed under Intentional Shortcuts in ARCHITECTURE.md valid with a shortcut: marker', () => {
    const arch = readFileSync('ARCHITECTURE.md', 'utf8');
    const section = arch.split('## Intentional Shortcuts')[1]?.split('\n## ')[0] ?? '';
    const files = [...section.matchAll(/- `shortcut:` `([^`]+)`/g)].map(m => m[1]);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(existsSync(file), `${file} missing`).toBe(true);
      expect(readFileSync(file, 'utf8'), `${file} lacks shortcut:`).toContain('shortcut:');
    }
  });
});
