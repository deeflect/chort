import { opendir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { Doc } from '../../shared/types.ts';
import type { Manifest } from './manifest.ts';
import { readSource, scanComponents } from './setup.ts';
import { parseTokens, tokenSources } from './source.ts';

const MAX_ENTRIES = 4096, MAX_STYLESHEETS = 64, MAX_VARIABLES = 2048;
const MAX_MATCHES = 256, MAX_CHOICES = 8;

// Cap discovery itself, including directories and irrelevant files. Never follow a directory link.
async function repoFiles(root: string) {
  const files: string[] = [], dirs = [root];
  let remaining = MAX_ENTRIES, truncated = false;
  for (const dir of dirs) {
    try {
      if (await realpath(dir) !== dir) { truncated = true; continue; }
      for await (const entry of await opendir(dir)) {
        if (--remaining < 0) return { files, truncated: true };
        if (entry.name.startsWith('.') || ['node_modules', 'dist', 'build', 'coverage'].includes(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) dirs.push(path);
        else if (entry.isFile() && /\.(?:[jt]sx|astro|css)$/.test(entry.name)) files.push(relative(root, path));
      }
    } catch { truncated = true; }
  }
  return { files, truncated };
}

type Target = { module: string; export: string; systemId?: string; source?: string };
type Layer = { id: string; name: string; componentName?: string };
type DraftToken = { name: string; value: string; theme?: string };
type Variable = DraftToken & { source: string };
type TokenCandidate = Variable & { by: 'name' | 'value' | 'name and value' };
export type RepoMatches = {
  components: { nodeId: string; name: string; componentName?: string; ambiguous: boolean; candidates: Target[] }[];
  tokens: (DraftToken & { ambiguous: boolean; candidates: TokenCandidate[] })[];
  truncated: boolean;
};

// Snapshot once before planning any new modules. A refresh must not suggest the seed itself.
export async function repoMatcher(root: string, manifest: Manifest, doc: Doc, self?: Target) {
  const scan = await repoFiles(root);
  const byName = new Map<string, Map<string, Target>>();
  function add(name: string, target: Target) {
    if (self?.module === target.module && self.export === target.export) return;
    const choices = byName.get(name) ?? new Map<string, Target>();
    const key = target.module + ':' + target.export;
    if (!choices.has(key)) choices.set(key, target);
    byName.set(name, choices);
  }
  for (const item of [...manifest.system?.elements ?? [], ...manifest.system?.components ?? []]) {
    const target = { module: item.module, export: item.export, systemId: item.id, source: item.source };
    add(item.name, target);
    if (item.export !== 'default') add(item.export, target);
  }
  for (const module of scan.files) {
    const component = /^src\/components\/(?:[^/]+\/)*([A-Z]\w*)\.astro$/.exec(module);
    if (component) add(component[1], { module, export: 'default' });
  }
  const partial = await scanComponents(root, scan.files, (module, items) => {
    for (const item of items) {
      // The setup wizard offers anonymous defaults under a filename-derived label. That isn't an exact name.
      if (!item.inferred) add(item.export === 'default' ? item.name : item.export, { module, export: item.export });
    }
  });
  const { tokens, truncated } = await matchTokens(root, scan.files, doc);
  return (nodes: Layer[]): RepoMatches => {
    const components = [];
    let limited = scan.truncated || partial || truncated;
    for (const { id, name, componentName } of nodes) {
      const choices = new Map(byName.get(name));
      if (componentName) for (const [key, target] of byName.get(componentName) ?? []) choices.set(key, target);
      if (!choices.size) continue;
      if (components.length >= MAX_MATCHES) { limited = true; break; }
      if (choices.size > MAX_CHOICES) limited = true;
      components.push({ nodeId: id, name, componentName, ambiguous: choices.size > 1, candidates: [...choices.values()].slice(0, MAX_CHOICES) });
    }
    return { components, tokens, truncated: limited };
  };
}

async function matchTokens(root: string, files: string[], doc: Doc) {
  const tokens: RepoMatches['tokens'] = [];
  if (!Object.keys(doc.tokens).length) return { tokens, truncated: false };
  const styles = files.filter(file => file.endsWith('.css')).sort((a, b) =>
    Number(tokenSources.includes(b)) - Number(tokenSources.includes(a)) || a.localeCompare(b));
  let truncated = styles.length > MAX_STYLESHEETS;
  const variables = new Map<string, Variable[]>();
  let count = 0;
  for (const source of styles.slice(0, MAX_STYLESHEETS)) {
    try {
      const css = await readSource(root, source);
      if (css === undefined) { truncated = true; continue; }
      for (const { name, value, theme } of parseTokens(css)) {
        if (count++ >= MAX_VARIABLES) break;
        if (name.length > 256 || value.length > 1024) { truncated = true; continue; }
        const variable = { name, value, theme, source };
        for (const key of [`${theme ?? ''}:name:${name}`, `${theme ?? ''}:value:${value}`]) {
          const list = variables.get(key) ?? [];
          list.push(variable);
          variables.set(key, list);
        }
      }
    } catch { truncated = true; }
    if (count > MAX_VARIABLES) { truncated = true; break; }
  }

  for (const [theme, entries] of [['', doc.tokens] as const, ...Object.entries(doc.themes ?? {})]) {
    for (const [name, value] of Object.entries(entries)) {
      const named = variables.get(`${theme}:name:${name}`), valued = variables.get(`${theme}:value:${value.trim()}`);
      const choices = [...new Set([...named ?? [], ...valued ?? []])];
      if (!choices.length) continue;
      if (tokens.length >= MAX_MATCHES) { truncated = true; break; }
      if (choices.length > MAX_CHOICES) truncated = true;
      const candidates: TokenCandidate[] = choices.slice(0, MAX_CHOICES).map(v => ({
        ...v, by: v.name !== name ? 'value' : v.value === value.trim() ? 'name and value' : 'name',
      }));
      tokens.push({ name, value, theme: theme || undefined, ambiguous: choices.length > 1, candidates });
    }
  }
  return { tokens, truncated };
}

export function matchLines(matches: RepoMatches) {
  const inline = (s: string) => '`' + s.replace(/[\r\n`]/g, ' ') + '`';
  const label = (ambiguous: boolean) => ambiguous ? ' (ambiguous)' : '';
  return [
    '## Existing repo matches',
    'Verify these exact matches in the app before reusing them. Leave ambiguous choices open for review.',
    ...(matches.truncated ? ['The scan was limited. Some files or candidates were skipped.'] : []),
    ...matches.components.map(c => {
      const targets = c.candidates.map(t => {
        const system = t.systemId ? ` (system ${inline(t.systemId)}${t.source ? ', source ' + inline(t.source) : ''})` : '';
        return inline(t.module + '#' + t.export) + system;
      });
      const main = c.componentName && c.componentName !== c.name ? ` from ${inline(c.componentName)}` : '';
      return `- ${inline(c.name)}${main} (${inline(c.nodeId)})${label(c.ambiguous)} → ${targets.join(', ')}`;
    }),
    ...matches.tokens.map(t => {
      const targets = t.candidates.map(v => `${inline(v.name + ': ' + v.value)} in ${inline(v.source)} (by ${v.by})`);
      const theme = t.theme ? ' in ' + inline(t.theme) : '';
      return `- ${inline(t.name + ': ' + t.value)}${theme}${label(t.ambiguous)} → ${targets.join(', ')}`;
    }),
    ...(!matches.components.length && !matches.tokens.length ? ['No exact matches found.'] : []),
  ];
}
