import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { SCHEMA_VERSION } from '../src/shared/config.ts';

// design/system is not in the public export.
const root = 'design/system';
type Entry = { id: string; module: string; export: string; source?: string; states?: Record<string, Record<string, unknown>[]> };

describe.skipIf(!existsSync(root))('design system file', () => {
  const read = (file: string) => readFileSync(join(root, file), 'utf8');
  const entries = () => readdirSync(join(root, 'manifest')).filter(name => name.endsWith('.json')).flatMap(name => {
    const part = JSON.parse(read(`manifest/${name}`)) as { boards?: Entry[]; elements?: Entry[]; components?: Entry[] };
    return [...part.boards ?? [], ...part.elements ?? [], ...part.components ?? []];
  });

  const exported = (file: string) => new Set(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).statements.flatMap(node => {
    if (!ts.canHaveModifiers(node) || !ts.getModifiers(node)?.some(item => item.kind === ts.SyntaxKind.ExportKeyword)) return [];
    if (ts.isVariableStatement(node)) return node.declarationList.declarations.map(item => item.name.getText());
    return ts.isFunctionDeclaration(node) && node.name ? [node.name.text] : [];
  }));

  it('points every board, element and component at a real export', () => {
    const all = entries();
    expect(all.length).toBeGreaterThan(0);
    expect(all.flatMap(({ id, module, export: name, source }) => [
      ...!existsSync(module) ? [`${id}: no ${module}`] : !exported(module).has(name) ? [`${id}: ${module} does not export ${name}`] : [],
      ...source && !existsSync(source) ? [`${id}: no ${source}`] : [],
    ])).toEqual([]);
  });

  it('shows every shared component in the gallery', () => {
    // Hosts that a screen mounts once, and whole surfaces with their own boards.
    const internal = new Set(['Agents', 'AgentMenu', 'ErrorNotice', 'Gallery', 'SettingsHost']);
    const dir = 'src/web/app/ui';
    const names = (readdirSync(dir) as string[]).filter(file => file.endsWith('.tsx')).flatMap(file => [...exported(join(dir, file))]).filter(name => /^[A-Z][a-zA-Z]*[a-z]/.test(name));
    const shown = readdirSync(join(dir, 'gallery')).map(file => readFileSync(join(dir, 'gallery', file), 'utf8')).join('\n');
    expect(names).toContain('Button');
    expect(names.filter(name => !internal.has(name) && !new RegExp(`<${name}\\b`).test(shown))).toEqual([]);
    expect([...internal].filter(name => !names.includes(name))).toEqual([]);
  });

  it('drives board states and screens through classes the app still has', () => {
    const app = (readdirSync('src/web/app', { recursive: true }) as string[]).filter(file => /\.(?:tsx?|css)$/.test(file)).map(file => readFileSync(join('src/web/app', file), 'utf8')).join('\n');
    const names = new Set(app.match(/[a-zA-Z][\w-]*/g));
    const selectors = entries().flatMap(({ id, states }) => Object.entries(states ?? {}).flatMap(([state, steps]) =>
      steps.flatMap(step => Object.values(step).filter(value => typeof value === 'string').map((value): [string, string] => [`${id}/${state}`, value as string]))));
    for (const file of readdirSync(join(root, 'screens'))) for (const [, selector] of read(`screens/${file}`).matchAll(/(?:rightClick|press)\('([^']+)'/g)) selectors.push([file, selector]);
    const used = selectors.flatMap(([at, selector]) => [...selector.replace(/\[[^\]]*\]/g, '').matchAll(/\.([a-zA-Z][\w-]*)/g)].map(match => [at, match[1]] as const));
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter(([, name]) => !names.has(name)).map(([at, name]) => `${at}: .${name}`)).toEqual([]);
  });

  it('replays a document in the current schema', () => {
    expect(JSON.parse(read('fixture/overprint.doc.json')).schema).toBe(SCHEMA_VERSION);
  });
});
