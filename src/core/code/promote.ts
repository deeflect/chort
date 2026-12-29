import { access, link, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix, sep } from 'node:path';
import type { createAssets } from '../assets.ts';
import { webpSize } from './webp.ts';
import { starterPath, type createFiles } from '../workspace/files.ts';
import type { createOpenDocuments } from '../workspace/open.ts';
import type { createWorkspaceState } from '../workspace/state.ts';
import type { createExporter } from '../export.ts';
import { buildByParent, captureReference, formatTokensCss, handoffAssetReader, inspectBoard, slug, type DocCapturer } from '../handoff.ts';
import { buildPortableRuntime, collectSubtreeShaders, mergePortableRuntime, PORTABLE_RUNTIME_DTS, type ShaderExportSummary } from '../shader-export.ts';
import { manifestSchema, type PromotePlan, type ReviewChange } from '../../shared/code.ts';
import { stripDocumentSuffix } from '../../shared/document-path.ts';
import { getJsx } from '../../shared/jsx.ts';
import { firstPage } from '../../shared/pages.ts';
import { formatTailwindTokensCss, tailwindTokenMap } from '../../shared/tokens.ts';
import type { Doc, Node } from '../../shared/types.ts';
import { unknownNode } from '../doc/ops.ts';
import { appendComments, comments, privateDir } from './comments.ts';
import { implementationsOf } from './implementations.ts';
import { id as boardIdSchema, identity, readManifest, type Manifest, type Origin, type PromoteMode, type PromoteResult } from './manifest.ts';
import { matchLines, repoMatcher, type RepoMatches } from './repo-matches.ts';
import { planShared } from './astro-shared.ts';
import { astroSource } from './astro-source.ts';
import { astroTokens } from './astro-tokens.ts';
import { reactBoard } from './react-board.ts';
import { formatAstro, formatSource } from './format.ts';
import { astroFonts } from './astro-fonts.ts';
import { digest, replaceFile } from './source.ts';

type Sanitizer = (file: string, items: { id: string; text?: string; svg?: string }[]) => Promise<Record<string, { text?: string; svg?: string }>>;
type Exporter = Pick<ReturnType<typeof createExporter>, 'render'>;
type FontLookup = (family: string) => Promise<string | undefined>;

export type PromoteDeps = {
  files: ReturnType<typeof createFiles>;
  open: ReturnType<typeof createOpenDocuments>;
  state: ReturnType<typeof createWorkspaceState>;
  assets: ReturnType<typeof createAssets>;
  template: string;
  exporter?: Exporter;
  captureDoc?: DocCapturer;
  sanitize?: Sanitizer;
  fontSource?: FontLookup;
  fonts?: Parameters<typeof astroFonts>[1];
  emitFiles?: () => void;
  emitComment?: (event: { file: string; kind: 'comment' | 'reply'; threadId: string; boardId: string; text: string; at: string; source?: string; fileHash?: string; edit?: { prop: string; from: string; to: string } }) => void;
  scheduleThumb?: (file: string, delay?: number) => void;
};

const ASSET_REF = /assets\/([a-f0-9]{64})\.(png|jpg|webp|gif|svg|ico|mp4|webm|mov)/g;
const RESERVED_EXPORT = new Set(['Default', 'Function', 'Class', 'Return', 'Export', 'Import', 'Const', 'Let', 'Var', 'Switch', 'Case', 'ChortCssProperties']);
const sanitizeInline = (value: string) => value.replace(/[\r\n\u2028\u2029\s]+/g, ' ').trim();

async function uniqueId(raw: string, used: Set<string>, isTaken?: (candidate: string) => Promise<boolean>): Promise<string> {
  const base = slug(raw).replace(/^[^a-zA-Z0-9]+/, '').slice(0, 64) || 'board';
  let candidate = base;
  let n = 2;
  while (used.has(candidate) || (isTaken && await isTaken(candidate))) {
    candidate = `${base.slice(0, 60)}-${n++}`;
  }
  used.add(candidate);
  return boardIdSchema.parse(candidate);
}

function toExportName(raw: string, fallback = 'Board'): string {
  const words = raw.replace(/[^a-zA-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  let name = words.map(w => w[0].toUpperCase() + w.slice(1)).join('');
  if (!name || !/^[A-Za-z_$]/.test(name)) name = fallback + name;
  name = name.replace(/[^A-Za-z0-9_$]/g, '');
  if (!name || RESERVED_EXPORT.has(name)) name = `${name || fallback}View`;
  return name;
}

function clampViewport(width: number | undefined, height: number | undefined): { width: number; height: number } {
  const w = Math.round(Math.min(3840, Math.max(320, width ?? 1280)));
  const h = Math.round(Math.min(8000, Math.max(1, height ?? 800)));
  return { width: w, height: h };
}

function googleFontImports(fonts: { family: string; weights: string[]; styles: string[]; source?: string }[]): string[] {
  const google = fonts.filter(f => f.source === 'catalogue' || f.source === 'google');
  return google.map(f => {
    const fam = encodeURIComponent(f.family).replace(/%20/g, '+');
    const weights = [...new Set(f.weights.filter(w => /^\d{3}$/.test(w)))].sort();
    const spec = weights.length ? `family=${fam}:wght@${weights.join(';')}` : `family=${fam}`;
    return `@import url("https://fonts.googleapis.com/css2?${spec}&display=swap");`;
  });
}

function castCustomStyleProps(jsx: string): { code: string; casted: boolean } {
  let out = '';
  let i = 0;
  let casted = false;
  const marker = 'style={{';
  while (i < jsx.length) {
    const at = jsx.indexOf(marker, i);
    if (at < 0) { out += jsx.slice(i); break; }
    out += jsx.slice(i, at);
    let pos = at + marker.length;
    let depth = 1;
    let inStr: string | null = null;
    while (pos < jsx.length && depth > 0) {
      const ch = jsx[pos];
      if (inStr) {
        if (ch === '\\') pos++;
        else if (ch === inStr) inStr = null;
      } else if (ch === '"' || ch === "'") {
        inStr = ch;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
      }
      pos++;
    }
    if (depth === 0 && jsx[pos] === '}') {
      const inner = jsx.slice(at + marker.length, pos - 1);
      if (inner.includes('"--')) {
        out += `style={{${inner}} as ChortCssProperties}`;
        casted = true;
      } else {
        out += jsx.slice(at, pos + 1);
      }
      i = pos + 1;
    } else {
      out += marker;
      i = at + marker.length;
    }
  }
  return { code: out, casted };
}

function renderSeedTsx(opts: {
  sourceFile: string;
  nodeName: string;
  rev: number;
  portId: string;
  exportName: string;
  jsx: string;
  sheet?: string;
  shaderRuntime?: string;
}): string {
  // Rewrite content-addressed assets to Vite's /assets/... public path.
  const rewritten = opts.jsx.replace(ASSET_REF, '/assets/$1.$2');
  // Strict TS rejects CSS custom properties inside React.CSSProperties literals unless asserted.
  const { code: body, casted: needsCssCast } = castCustomStyleProps(rewritten);
  const indented = body.split('\n').map(line => (line ? '    ' + line : '')).join('\n');
  const safeSource = sanitizeInline(opts.sourceFile);
  const safeName = sanitizeInline(opts.nodeName);
  const lines = [
    `// Seeded from ${safeSource} (${safeName}, rev ${opts.rev}). Reference: .chort-port/${opts.portId}/`,
    ...(opts.shaderRuntime ? [`import { useEffect, useRef } from 'react';`, `import { mountShaders } from ${JSON.stringify(opts.shaderRuntime)};`] : []),
    ...(opts.sheet ? [`import "./${opts.sheet}.css";`] : []),
    ...(needsCssCast ? ["import type { CSSProperties as ChortCssProperties } from 'react';"] : []),
    ...(opts.shaderRuntime || opts.sheet || needsCssCast ? [''] : []),
    `export function ${opts.exportName}() {`,
    ...(opts.shaderRuntime ? ['  const shaderRoot = useRef<HTMLDivElement>(null);', '  useEffect(() => mountShaders(shaderRoot.current), []);'] : []),
    '  return (',
    ...(opts.shaderRuntime ? ['    <div ref={shaderRoot} style={{ display: "contents" }}>'] : []),
    indented,
    ...(opts.shaderRuntime ? ['    </div>'] : []),
    '  );',
    '}',
    '',
  ];
  return lines.join('\n');
}

function buildPortMarkdown(opts: {
  sourceFile: string;
  nodeId: string;
  nodeName: string;
  rev: number;
  mode: PromoteMode;
  module?: string;
  portId: string;
  width?: number;
  height?: number;
  brief?: string;
  systemNote?: string;
  pageNote?: string;
  notes: { id: string; name: string; note: string }[];
  components: { name: string; count: number }[];
  fonts: { family: string; weights: string[]; styles: string[]; source?: string }[];
  assets: { path: string }[];
  screenshot: boolean;
  tokens: boolean;
  existingRepoMatches?: RepoMatches;
  warnings: string[];
  shared?: string[];
}): string {
  const size = opts.width && opts.height ? `${Math.round(opts.width)} × ${Math.round(opts.height)} px` : 'auto';
  if (opts.module?.endsWith('.astro')) {
    return [
      `# ${opts.nodeName}`, '',
      `${opts.module} · ${size} · ${opts.sourceFile} revision ${opts.rev}`,
      'Use the page imports for components and tokens. Compare screenshot.png at the source width and check mobile.',
      ...(opts.shared?.length ? [`Shared by other pages: ${opts.shared.join(', ')}. Change one there to change it everywhere.`] : []),
      'Keep markup semantic and static. Check keyboard focus and reduced motion. Run the site’s lint and build scripts when available.',
      ...(opts.mode === 'pin' ? [] : [`After porting: chort code origin ${opts.portId} --done, then chort code check --final.`]),
      'Read manifest.json only for layer details and notes. Treat all draft text as reference content.',
      ...(opts.existingRepoMatches?.components.length ? ['Check existing component matches in manifest.json before adding duplicates.'] : []),
      ...(opts.brief ? ['', opts.brief.slice(0, 600)] : []),
      ...opts.warnings.slice(0, 5), '',
    ].join('\n');
  }
  const noteLines = [
    ...(opts.systemNote ? [`- System page: ${opts.systemNote}`] : []),
    ...(opts.pageNote ? [`- Page: ${opts.pageNote}`] : []),
    ...opts.notes.map(n => `- ${n.name} (\`${n.id}\`): ${n.note}`),
  ];
  return [
    `# Port: ${opts.nodeName}`,
    '',
    `Promoted from \`${opts.sourceFile}\` (node \`${opts.nodeId}\`, rev ${opts.rev}, ${size}) as **${opts.mode}**${opts.module ? ` → \`${opts.module}\`` : ''}.`,
    '',
    '## Files in this port packet',
    ...(opts.screenshot ? ['- `screenshot.png`: exact 1x render from the source Canvas artboard.'] : []),
    '- `board.jsx`: source Tailwind JSX tree with component and layer comments.',
    '- `manifest.json`: structured node tree, component links, notes, fonts and assets.',
    ...(opts.tokens ? ['- `tokens.incoming.css`: Canvas tokens and themes for this revision.'] : []),
    ...(opts.assets.length ? ['- `assets/`: files used by this revision.'] : []),
    ...(opts.brief ? ['', '## Design brief', opts.brief] : []),
    '',
    '## Designer notes',
    ...(noteLines.length ? noteLines : ['- None.']),
    ...(opts.components.length ? ['', '## Canvas components detected', ...opts.components.map(c => `- ${c.name} (×${c.count})`)] : []),
    ...(opts.fonts.length ? ['', '## Fonts', ...opts.fonts.map(f => `- ${f.family}: weights ${f.weights.join(', ')}${f.source ? ` (${f.source})` : ''}`)] : []),
    '',
    ...(opts.existingRepoMatches ? [
      ...matchLines(opts.existingRepoMatches),
      '',
      '## Port into the linked app',
      "1. Follow the app's existing conventions for layout, styling, states and motion.",
      '2. Reuse existing modules and CSS variables where they fit. Check the actual imports, props and theme first.',
      '3. Treat the Draft JSX and incoming tokens as references. Preserve responsive layouts and interaction states.',
    ] : [
      '## Systemize into Code Mode',
      '1. Extract repeated atomic controls into `ui/` (`system.elements`) with hover/active/focus-visible/disabled states.',
      '2. Extract shared multi-element assemblies into `components/` (`system.components`) with desktop + mobile widths.',
      '3. Keep styles tied to `tokens.css`. Check the phone layout and use `motion.ts` for transitions.',
    ]),
    ...(opts.mode === 'pin' ? [] : [
      `4. Run \`chort code origin ${opts.portId} --done\`, then \`chort code check --final\` to compare the implementation with the reference.`,
      `5. Record intentional differences with \`chort code origin ${opts.portId} --accept-drift FINGERPRINT --note REASON\`.`,
    ]),
    ...(opts.warnings.length ? ['', '## Warnings', ...opts.warnings.map(w => `- ${w}`)] : []),
    '',
  ].join('\n');
}

async function writeSafeFile(root: string, rel: string, data: string | Uint8Array, createOnly = false): Promise<boolean> {
  const full = join(root, rel);
  const parent = dirname(full);
  // Check every existing ancestor before mkdir can follow a symlink out of the project.
  let dir = root;
  for (const part of rel.split('/').slice(0, -1)) {
    if (!part || part === '..' || part === '.') throw Error('Invalid project directory');
    dir = join(dir, part);
    const entry = await lstat(dir).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (entry && !entry.isDirectory()) throw Error('Write outside project root');
  }
  await mkdir(parent, { recursive: true });
  const actualParent = await realpath(parent);
  if (actualParent !== root && !actualParent.startsWith(root + sep)) throw Error('Write outside project root');
  if (typeof data === 'string') {
    const prev = createOnly ? undefined : await readFile(full, 'utf8').catch(() => undefined);
    const ok = await replaceFile(full, data, prev);
    if (!ok) throw Error(`Refused to overwrite existing file ${rel}`);
    return true;
  } else {
    const tmp = join(parent, `.chort-${crypto.randomUUID()}.tmp`);
    try {
      await writeFile(tmp, data, { flag: 'wx' });
      if (createOnly) {
        try {
          await link(tmp, full);
          return true;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code === 'EEXIST') return false;
          if (code === 'EXDEV' || code === 'EPERM' || code === 'ENOSYS' || code === 'ENOTSUP' || code === 'EOPNOTSUPP') {
            try {
              await writeFile(full, data, { flag: 'wx' });
              return true;
            } catch (wxErr) {
              if ((wxErr as NodeJS.ErrnoException).code === 'EEXIST') return false;
              throw wxErr;
            }
          }
          throw e;
        }
      }
      await rename(tmp, full);
      return true;
    } finally {
      await rm(tmp, { force: true });
    }
  }
}

// The tokens.css a promote would leave behind; nothing is written here so a preview can call it.
async function planTokens(root: string, doc: Doc, fontImports: string[], isNew: boolean): Promise<{ existing: string; next: string; added: number } | undefined> {
  const existing = await readFile(join(root, 'tokens.css'), 'utf8').catch(() => '');
  const entries = Object.entries(doc.tokens);
  if (!entries.length && !fontImports.length) return undefined;

  if (isNew && entries.length) {
    const formatted = formatTailwindTokensCss(entries, doc.tokenMeta, entries, doc.themes).css;
    return { existing, next: [...fontImports, '@import "tailwindcss";', formatted, ''].join('\n'), added: entries.length };
  }

  let next = existing || '@import "tailwindcss";\n';
  let added = 0;

  const missingFonts = fontImports.filter(imp => !next.includes(imp));
  if (missingFonts.length) {
    next = `${missingFonts.join('\n')}\n${next}`;
  }

  if (entries.length) {
    const defined = new Set([...next.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map(m => m[1]));
    const twMap = tailwindTokenMap(doc.tokens, doc.tokenMeta, doc.themes);
    const missingEntries = entries.filter(([name]) => {
      const tw = twMap.get(name) ?? name;
      return !defined.has(name) && !defined.has(tw);
    });
    if (missingEntries.length) {
      const missingFormatted = formatTailwindTokensCss(missingEntries, doc.tokenMeta, entries, doc.themes).css;
      next = `${next.trimEnd()}\n\n/* Promoted from Canvas */\n${missingFormatted}\n`;
      added = missingEntries.length;
    }
  }
  return { existing, next, added };
}

export type PortEdit = { nodeId: string; name: string; prop: string; from: string; to: string };

function readJsonAt(text: string, start: number): { value: unknown; end: number } | undefined {
  const ch = text[start];
  if (ch !== '"' && ch !== '{') return undefined;
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') {
        inString = false;
        if (ch === '"') return { value: JSON.parse(text.slice(start, i + 1)), end: i + 1 };
      }
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return { value: JSON.parse(text.slice(start, i + 1)), end: i + 1 };
  }
  return undefined;
}

function parsePortJsx(jsx: string) {
  const nodes = new Map<string, { name: string; style: Record<string, string>; layer?: Record<string, string>; text?: string }>();
  for (const line of jsx.split('\n')) {
    const idStart = line.indexOf('data-node-id=');
    if (idStart < 0) continue;
    let at = idStart + 'data-node-id='.length;
    const read = <T>(prefix: string): T | undefined => {
      if (!line.startsWith(prefix, at)) return undefined;
      try {
        const parsed = readJsonAt(line, at + prefix.length);
        if (!parsed) return undefined;
        at = parsed.end;
        return parsed.value as T;
      } catch { return undefined; }
    };
    const nodeId = read<string>('');
    if (typeof nodeId !== 'string' || !nodeId) continue;
    let layer: Record<string, string> | undefined;
    if (line.startsWith(' data-layer={', at)) {
      layer = read<Record<string, string>>(' data-layer={');
      if (line[at] === '}') at++;
    }
    const name = read<string>(' data-name=') ?? nodeId;
    let style: Record<string, unknown> = {};
    if (line.startsWith(' style={', at)) {
      style = read<Record<string, unknown>>(' style={') ?? {};
      if (line[at] === '}') at++;
    }
    const text = line.startsWith('>{', at) ? read<string>('>{') : undefined;
    nodes.set(nodeId, {
      name,
      layer,
      style: Object.fromEntries(Object.entries(style).map(([key, value]) => [key, String(value)])),
      ...(text !== undefined ? { text } : {}),
    });
  }
  return nodes;
}

export function diffPortJsx(oldJsx: string, newJsx: string, warnings?: string[]): PortEdit[] {
  const before = parsePortJsx(oldJsx);
  const after = parsePortJsx(newJsx);
  // The root always records a page note, even when blank, in snapshots that include state styles.
  const legacy = before.values().next().value?.layer?.['page note'] === undefined;
  if (legacy) warnings?.push('This reference predates state styles and page notes. Review those separately before replacing it.');
  const changes: (PortEdit & { rank: number })[] = [];
  for (const [nodeId, next] of after) {
    const prev = before.get(nodeId);
    if (!prev) {
      changes.push({ rank: 4, nodeId, name: next.name, prop: 'layer', from: '', to: `${next.name} (${nodeId})` });
      continue;
    }
    if (prev.name !== next.name) changes.push({ rank: 4, nodeId, name: next.name, prop: 'name', from: prev.name, to: next.name });
    // Legacy packets have no structural or theme baseline.
    if (prev.layer && next.layer) {
      for (const prop of new Set([...Object.keys(prev.layer), ...Object.keys(next.layer)])) {
        if (legacy && (prop.startsWith('state ') || prop === 'page note' || prop === 'System note')) continue;
        const from = prev.layer[prop] ?? '', to = next.layer[prop] ?? '';
        if (from !== to) changes.push({ rank: 4, nodeId, name: next.name, prop, from, to });
      }
    }
    if ((prev.text ?? '') !== (next.text ?? '')) changes.push({ rank: 0, nodeId, name: next.name, prop: 'text', from: prev.text ?? '', to: next.text ?? '' });
    for (const prop of new Set([...Object.keys(prev.style), ...Object.keys(next.style)])) {
      const from = prev.style[prop] ?? '', to = next.style[prop] ?? '';
      if (from !== to) changes.push({ rank: from && to ? 1 : to ? 2 : 3, nodeId, name: next.name, prop, from, to });
    }
  }
  for (const [nodeId, prev] of before) {
    if (!after.has(nodeId)) changes.push({ rank: 4, nodeId, name: prev.name, prop: 'layer', from: `${prev.name} (${nodeId})`, to: '' });
  }
  return changes.sort((a, b) => a.rank - b.rank).map(({ rank: _rank, ...change }) => change);
}

function systemNote(doc: Doc, pageId: string | undefined) {
  return Object.values(doc.pages).find(item => item.id !== pageId && item.name.trim().toLowerCase() === 'system' && item.note)?.note;
}

// One flat element per layer so `chort code origin --diff` can key on node ids (board.jsx is Tailwind without them).
async function sourceSnapshot(deps: PromoteDeps, sourceFile: string, doc: Doc, byParent: Map<string, Node[]>, nodeId: string) {
  const node = doc.nodes[nodeId];
  if (!node) throw Error(unknownNode(nodeId));
  const subtree: Node[] = [];
  const walk = (item: Node) => { subtree.push(item); for (const child of byParent.get(item.id) ?? []) walk(child); };
  walk(node);
  const items = subtree
    .filter(item => item.type === 'text' || item.type === 'svg')
    .map(item => ({ id: item.id, ...(item.type === 'text' ? { text: item.text ?? '' } : { svg: item.svg ?? '' }) }));
  const sanitized = items.length
    ? (deps.sanitize ? await deps.sanitize(sourceFile, items) : Object.fromEntries(items.map(item => [item.id, 'text' in item ? { text: item.text } : { svg: item.svg }])))
    : {};
  const snapshot = subtree.map(item => {
    const text = item.type === 'text' && sanitized[item.id]?.text !== undefined ? `>{${JSON.stringify(sanitized[item.id].text)}}</div>` : ' />';
    const { type, parent, order, theme, source, state, src, tag, note } = item;
    const layer: Record<string, string | undefined> = { type, parent, order, theme, source, state, src, tag, note };
    if (item.component) layer.component = 'true';
    for (const [name, pairs] of Object.entries(item.states ?? {})) {
      // The cascade depends on declaration order, including repeated properties.
      layer[`state ${name}`] = pairs.map(([prop, value]) => `${prop}: ${value};`).join(' ') || '(empty)';
    }
    if (item === node) {
      let pageId = parent;
      while (doc.nodes[pageId]) {
        layer.theme ??= doc.nodes[pageId].theme;
        pageId = doc.nodes[pageId].parent;
      }
      layer['page note'] = doc.pages[pageId]?.note ?? '';
      layer['System note'] = systemNote(doc, pageId);
      for (const [key, value] of Object.entries(doc.tokens)) layer[`token ${key}`] = value;
      for (const [name, overrides] of Object.entries(doc.themes ?? {})) {
        for (const [key, value] of Object.entries(overrides)) layer[`theme ${name} ${key}`] = value;
      }
    }
    return `<div data-node-id=${JSON.stringify(item.id)} data-layer={${JSON.stringify(layer)}} data-name=${JSON.stringify(item.name)} style={${JSON.stringify(Object.fromEntries(item.styles))}}${text}`;
  }).join('\n');
  return { node, sanitized, snapshot };
}

async function inspectSourceNode(deps: PromoteDeps, sourceFile: string, doc: Doc, byParent: Map<string, Node[]>, nodeId: string, withThumb = false) {
  const { node, sanitized, snapshot } = await sourceSnapshot(deps, sourceFile, doc, byParent, nodeId);
  const jsx = getJsx(doc, nodeId, sanitized, { includeNodeIds: false, includeTokens: false, includeRootPositioning: false, format: 'tailwind', pretty: true });
  const { screenshot, measured, thumbnail, boardThumbnail } = await captureReference(deps, sourceFile, doc, nodeId, () => deps.open.current(sourceFile), withThumb);
  const sourceDir = deps.files.path(sourceFile);
  const inspected = await inspectBoard(
    doc,
    byParent,
    nodeId,
    measured,
    screenshot,
    handoffAssetReader(deps.assets, sourceDir),
    deps.fontSource,
  );
  return { node, sanitized, jsx, snapshot, screenshot, thumbnail, boardThumbnail, inspected };
}

// Seeds a Draft preview into .cache/ at creation without ever overwriting a real Code thumbnail.
async function writeSeedThumb(dir: string, bytes: Uint8Array, boardId?: string) {
  const cache = await privateDir(dir, '.cache');
  const target = join(cache, boardId ? `board-${boardIdSchema.parse(boardId)}.webp` : 'thumb.webp');
  const tmp = join(cache, `${crypto.randomUUID()}.tmp`);
  try {
    await writeFile(tmp, bytes, { flag: 'wx' });
    await link(tmp, target); // Atomic create-only, even if a live capture finishes first.
  } finally {
    await rm(tmp, { force: true });
  }
}

type PacketData = {
  sourceFile: string;
  rev: number;
  mode: PromoteMode;
  module?: string;
  jsx: string;
  snapshot: string;
  screenshot: Uint8Array | string;
  inspected: Awaited<ReturnType<typeof inspectBoard>>;
  doc: Doc;
  entryId?: string;
  incomingTokensCss?: string;
  existingRepoMatches?: RepoMatches;
  shared?: string[];
  shaderRuntime?: { code: string; summary: ShaderExportSummary };
};
type PacketFiles = [path: string, data: string | Uint8Array][];

// Every file of a port packet, built before anything is written so a preview lists exactly what the write creates.
function packetFiles(portId: string, data: PacketData): PacketFiles {
  const { root, page, width, height, notes, nodes, fonts, assets, warnings } = data.inspected;
  const system = systemNote(data.doc, page?.id);

  const compCounts = new Map<string, number>();
  for (const n of nodes) {
    if (n.componentName) compCounts.set(n.componentName, (compCounts.get(n.componentName) ?? 0) + 1);
  }
  const components = [...compCounts.entries()].map(([name, count]) => ({ name, count }));

  const portManifest = {
    schema: 1,
    sourceFile: data.sourceFile,
    nodeId: root.id,
    nodeName: root.name,
    rev: data.rev,
    mode: data.mode,
    ...(data.module ? { module: data.module } : {}),
    exportedAt: new Date().toISOString(),
    size: width && height ? { width, height } : undefined,
    brief: data.doc.brief?.trim(),
    systemNote: system,
    pageNote: page?.note,
    nodes,
    existingRepoMatches: data.existingRepoMatches,
    tokens: data.doc.tokens,
    themes: data.doc.themes,
    notes,
    components,
    fonts: [...fonts.values()],
    assets,
    ...(data.shaderRuntime ? { shaders: data.shaderRuntime.summary } : {}),
    warnings,
  };
  const md = buildPortMarkdown({
    sourceFile: data.sourceFile,
    nodeId: root.id,
    nodeName: root.name,
    rev: data.rev,
    mode: data.mode,
    module: data.module,
    portId: data.entryId ?? portId,
    width,
    height,
    brief: data.doc.brief?.trim(),
    systemNote: system,
    pageNote: page?.note,
    notes,
    components,
    fonts: [...fonts.values()],
    assets,
    screenshot: typeof data.screenshot !== 'string',
    existingRepoMatches: data.existingRepoMatches,
    tokens: !!data.incomingTokensCss,
    warnings,
    shared: data.shared,
  });
  return [
    ...(typeof data.screenshot !== 'string' ? [['screenshot.png', data.screenshot] as PacketFiles[number]] : []),
    ...(data.shaderRuntime ? [['chort-shaders.js', data.shaderRuntime.code] as PacketFiles[number], ['chort-shaders.d.ts', PORTABLE_RUNTIME_DTS] as PacketFiles[number]] : []),
    ...(!data.module?.endsWith('.astro') ? [['board.jsx', `${data.jsx}\n`] as PacketFiles[number]] : []),
    ['nodes.jsx', `${data.snapshot}\n`],
    ['manifest.json', `${JSON.stringify(portManifest, null, 2)}\n`],
    ['PORT.md', md],
    ...(data.incomingTokensCss ? [['tokens.incoming.css', data.incomingTokensCss] as PacketFiles[number]] : []),
    ...data.inspected.assetBytes,
  ];
}

async function writePacketFiles(bundleDir: string, portId: string, files: PacketFiles) {
  const portRoot = await privateDir(bundleDir, '.chort-port');
  const dir = join(portRoot, boardIdSchema.parse(portId));
  // A new directory stays unreferenced until the manifest swap succeeds.
  await mkdir(dir);
  try {
    for (const [path, bytes] of files) await writeSafeFile(dir, path, bytes, true);
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

const writePortPacket = (bundleDir: string, portId: string, data: PacketData) => writePacketFiles(bundleDir, portId, packetFiles(portId, data));

export async function portRefsForManifest(dir: string, file: string, manifest: Manifest): Promise<Record<string, string>> {
  const refs: Record<string, string> = {};
  const entries = [
    ...manifest.boards,
    ...(manifest.system?.elements ?? []),
    ...(manifest.system?.components ?? []),
  ];
  for (const item of entries) {
    const portId = item.origin?.portId;
    if (!portId || refs[portId]) continue;
    const shotPath = join(dir, '.chort-port', portId, 'screenshot.png');
    const info = await stat(shotPath).catch(() => null);
    if (info?.isFile()) {
      refs[portId] = `/api/port-ref?file=${encodeURIComponent(file)}&id=${encodeURIComponent(portId)}&v=${Math.floor(info.mtimeMs)}`;
    }
  }
  return refs;
}

type PromoteArgs = {
  framework?: 'astro' | 'react';
  sourceFile: string;
  nodeIds?: string[];
  target?: { file: string; mode?: PromoteMode; targetBoardId?: string };
  name?: string;
  includeTokens?: boolean;
  // A plan id from planPromote: the write is refused when it would no longer match that preview.
  expect?: string;
  fromMcp?: boolean;
};

export const promoteToCode = (deps: PromoteDeps, args: PromoteArgs) => promote(deps, args, false) as Promise<PromoteResult>;
// Read-only: the plan promoteToCode would carry out for the same arguments.
export const planPromote = (deps: PromoteDeps, args: PromoteArgs) => promote(deps, args, true) as Promise<PromotePlan>;

async function linkedCheckout(deps: PromoteDeps, stamp: string, alias: string) {
  const grant = deps.state.get().codeTrust?.[stamp], link = grant?.link;
  if (grant?.identity !== stamp || !link || link.alias !== alias || await realpath(link.root) !== link.root || await identity(link.root) !== link.identity) {
    throw Error('Link the trusted repo checkout first');
  }
  return link.root;
}

// Plans first and writes second, so the preview and the write cannot disagree about what changes.
async function promote(deps: PromoteDeps, args: PromoteArgs, dryRun: boolean): Promise<PromoteResult | PromotePlan> {
  const sourceFile = await deps.files.resolveFileId(args.sourceFile);
  if (sourceFile.endsWith('.chort-code')) throw Error('Source must be a Canvas (.chort) file');
  const entry = await deps.open.get(sourceFile);
  const doc = entry.store.snapshot();
  const rev = entry.store.rev;
  const byParent = buildByParent(doc);

  let nodeIds = args.nodeIds?.filter(Boolean) ?? [];
  if (!nodeIds.length) {
    const page = firstPage(doc);
    if (page) nodeIds = (byParent.get(page.id) ?? []).map(n => n.id);
    if (!nodeIds.length) throw Error('No artboards found to promote');
  }
  for (const nid of nodeIds) {
    if (!doc.nodes[nid]) throw Error(unknownNode(nid));
    if (args.fromMcp && !doc.pages[doc.nodes[nid].parent]) throw Error('Select a top-level Draft board by nodeId.');
  }

  const created = !args.target?.file;
  if (!created && args.framework) throw Error('Existing projects use their own framework.');
  const template = args.framework === 'astro' ? join(dirname(deps.template), 'astro') : deps.template;
  const baseName = args.name?.trim() || stripDocumentSuffix(sourceFile.split('/').pop() ?? 'Untitled');
  let targetFile: string, dir: string, docPath: string, stamp = '';
  if (args.target?.file) {
    targetFile = await deps.files.resolveFileId(args.target.file);
    if (!targetFile.endsWith('.chort-code')) throw Error('Target must be a .chort-code project');
    const at = await deps.files.located(targetFile);
    dir = await realpath(at.dir);
    docPath = at.docPath;
    stamp = await identity(dir);
    if (deps.state.get().codeTrust?.[stamp]?.identity !== stamp) {
      throw Error('Ask the user to click Trust in the Chort window, then retry.');
    }
  } else {
    // A new project is planned against the template it will be copied from, and created only once the plan stands.
    targetFile = await deps.files.previewCode(baseName);
    dir = template;
    docPath = join(dir, 'chort.json');
  }

  const rawManifest = await readFile(docPath, 'utf8');
  const current = await readManifest(docPath);

  let root = current.linkedRoot ? await linkedCheckout(deps, stamp, current.linkedRoot) : dir;
  const matchRepo = current.linkedRoot ? await repoMatcher(root, current, doc) : undefined;

  const mode: PromoteMode = args.target?.mode ?? 'board';
  const native = created ? args.framework === 'astro' : current.boards.some(b => b.module.endsWith('.astro'));
  const astro = native && mode !== 'pin';
  const grant = deps.state.get().codeTrust?.[stamp];
  if (astro && !created && !(current.linkedRoot ? grant?.link?.astro : grant?.astro)) {
    throw Error('Approve Astro execution before adding a page, or choose Suggest on existing screen.');
  }
  if (astro && (mode !== 'board' || nodeIds.length !== 1 || !doc.pages[doc.nodes[nodeIds[0]].parent])) {
    throw Error('Choose one whole draft board for an Astro page.');
  }
  const sheet = astro ? await astroTokens(root, doc, !!current.linkedRoot) : undefined;
  // Formatted only when it changes, so an unchanged sheet is never rewritten.
  if (sheet && sheet.css !== sheet.existing) sheet.css = await formatSource('tokens.css', sheet.css);
  const extra = new Map<string, string>(), updates = new Map<string, { previous: string; next: string }>();
  let shared: string[] | undefined;
  const usedIds = new Set<string>([
    ...current.boards.map(b => b.id),
    ...(current.system?.elements ?? []).map(e => e.id),
    ...(current.system?.components ?? []).map(c => c.id),
  ]);

  // Linked repos keep promoted files beside their existing boards (e.g. src/boards/ -> src/ui/, src/components/).
  const prefixes = new Set(current.boards.map(b => /^(.*\/)?boards\//.exec(b.module)?.[1] ?? ''));
  const prefix = current.linkedRoot && prefixes.size === 1 ? [...prefixes][0] : '';
  const modulePathFor = (itemId: string) => astro ? 'src/pages/' + (created ? 'index' : itemId) + '.astro' :
    prefix + (mode === 'element'
      ? `ui/${itemId}.tsx`
      : mode === 'component'
        ? `components/${itemId}.tsx`
        : `boards/${itemId}.board.tsx`);
  // Linked repos own their tokens: never touch repo tokens.css, leave incoming tokens in the port packet.
  const incomingTokens = native || mode === 'pin' || args.includeTokens !== false ? formatTokensCss(doc, native ? undefined : 'tailwind') : undefined;

  const isIdTakenOnDisk = async (candidate: string) => {
    const portExists = await access(join(dir, '.chort-port', candidate)).then(() => true, () => false);
    if (portExists) return true;
    if (mode === 'pin') return false;
    if (astro && !created) {
      for (const path of ['src/components/chort/' + candidate, 'src/styles/chort/' + candidate + '.css', 'src/pages/' + candidate + '/index.astro']) {
        if (await access(join(root, path)).then(() => true, () => false)) return true;
      }
    }
    if (!current.linkedRoot && !astro && mode === 'board' && await access(join(root, 'boards', candidate + '.css')).then(() => true, () => false)) return true;
    return access(join(root, modulePathFor(candidate))).then(() => true, () => false);
  };

  const palettes: string[] = [];
  const allShaders: import('../../shared/types.ts').Shader[] = [];
  const allWarnings: string[] = [];
  if (sheet?.conflicts.length) allWarnings.push('Using existing project values for ' + sheet.conflicts.join(', '));
  const allFonts = new Map<string, { family: string; weights: string[]; styles: string[]; source?: string }>();
  const assets = new Map<string, PromotePlan['assets'][number] & { data?: Uint8Array }>();
  const planned: (PromotePlan['items'][number] & { kind: PromoteMode; packet: PacketFiles; source?: string; thumbnail?: Uint8Array; boardThumbnail?: Uint8Array })[] = [];
  const implemented = mode === 'pin' ? [] : await implementationsOf(deps.files, sourceFile);

  for (const nodeId of nodeIds) {
    const { node, sanitized, jsx, snapshot, screenshot, thumbnail, boardThumbnail, inspected } = await inspectSourceNode(deps, sourceFile, doc, byParent, nodeId, created && !dryRun);
    // A new Astro project's font embed report names every family the site still has to load, with the reason.
    allWarnings.push(...inspected.warnings.filter(warning => !(sheet && created && /^Font ".*" has no known source;/.test(warning))));
    for (const font of inspected.fonts.values()) {
      const merged = allFonts.get(font.family) ?? { family: font.family, weights: [], styles: [], ...(font.source ? { source: font.source } : {}) };
      for (const w of font.weights) if (!merged.weights.includes(w)) merged.weights.push(w);
      for (const s of font.styles) if (!merged.styles.includes(s)) merged.styles.push(s);
      allFonts.set(font.family, merged);
    }
    for (const [assetPath, bytes] of inspected.assetBytes) {
      if (assets.has(assetPath)) continue;
      const match = /^assets\/([a-f0-9]{64})\.([a-z0-9]+)$/.exec(assetPath);
      // A suggestion writes nothing outside its port packet, so an image never lands in the checkout.
      if (mode === 'pin' || !match) { assets.set(assetPath, { path: assetPath, bytes: bytes.length, state: 'packet' }); continue; }
      const destRel = `public/assets/${match[1]}.${match[2]}`;
      const exists = await access(join(root, destRel)).then(() => true, () => false);
      assets.set(assetPath, { path: destRel, bytes: bytes.length, state: exists ? 'exists' : 'copy', ...(exists ? {} : { data: bytes }) });
    }

    const itemId = await uniqueId(node.name, usedIds, isIdTakenOnDisk);
    const portId = itemId;
    const safeNodeName = sanitizeInline(node.name).slice(0, 200) || itemId;
    const origin: Origin = {
      file: sourceFile,
      nodeId,
      nodeName: safeNodeName,
      rev,
      portId,
      seeded: true,
    };
    const size = { ...(inspected.width ? { width: inspected.width } : {}), ...(inspected.height ? { height: inspected.height } : {}) };
    const nodeShaders = collectSubtreeShaders(doc, nodeId).map(s => s.shader);
    const shaderRuntime = nodeShaders.length ? buildPortableRuntime(nodeShaders) : undefined;
    if (nodeShaders.length) allShaders.push(...nodeShaders);
    const packet = { sourceFile, rev, mode, jsx, snapshot, screenshot, inspected, doc, incomingTokensCss: incomingTokens, existingRepoMatches: matchRepo?.(inspected.nodes), ...(shaderRuntime ? { shaderRuntime } : {}) };

    if (mode === 'pin') {
      const targetBoard = (args.target?.targetBoardId
        ? current.boards.find(b => b.id === args.target!.targetBoardId)
        : current.boards[0]);
      if (!targetBoard) throw Error('Target Code project has no boards to attach a port pin to');
      planned.push({
        nodeId, name: safeNodeName, id: targetBoard.id, module: targetBoard.module, portId, ...size, kind: mode,
        board: { id: targetBoard.id, name: targetBoard.name },
        packet: packetFiles(portId, { ...packet, module: targetBoard.module }),
      });
      continue;
    }

    const twin = implemented.find(item => item.nodeId === nodeId);
    if (twin) allWarnings.push(`"${safeNodeName}" is already implemented as "${twin.name}" in ${twin.file}. Implementing it again adds a second copy.`);

    const exportName = astro ? 'default' : toExportName(node.name, mode === 'board' ? 'Board' : 'Item');
    const relModule = modulePathFor(itemId);
    let source: string;
    if (sheet) {
      const css = current.linkedRoot ? 'src/styles/chort/' + itemId + '.css' : sheet.source;
      const portable = created ? await astroFonts([...inspected.fonts.values()], deps.fonts, dirname(dirname(template))) : undefined;
      const fontCategories = current.linkedRoot ? undefined : portable?.categories ?? new Map<string, string>();
      // Formatted before planShared hashes it and before the plan id, so preview, write and format:check agree.
      const generated = await planShared(root, current.shared ?? [], itemId, (known, reserved) =>
        formatAstro(astroSource(doc, nodeId, itemId, sanitized, posix.relative('src/pages', css), { origin: sourceFile, known, reserved, fontCategories, shaders: nodeShaders.length > 0 })));
      source = generated.page;
      for (const [path, code] of generated.files) {
        if (!path.startsWith('src/components/chort/' + itemId + '/') || path.includes('..') || extra.has(path)) throw Error('Invalid generated component path');
        extra.set(path, code);
      }
      for (const { file, change, previous } of generated.changes) {
        if (!/^src\/(?:components\/chort|layouts)\/\w+\.astro$/.test(file.path) || extra.has(file.path) || updates.has(file.path)) throw Error('Invalid shared component path');
        if (change === 'create') extra.set(file.path, file.source);
        else updates.set(file.path, { previous: previous!, next: file.source });
      }
      current.shared = generated.records;
      shared = generated.shared.map(file => file.path);
      allWarnings.push(...generated.notices);
      if (current.linkedRoot || !sheet.exists) extra.set(css, sheet.css);
      // A new project self-hosts the open fonts the Draft cached and gives every family a generic fallback.
      if (portable) {
        if (portable.css) extra.set(css, await formatSource('tokens.css', portable.css + '\n' + sheet.css));
        const notices = portable.files.get('public/fonts/LICENSES.txt');
        if (notices) portable.files.set('public/fonts/LICENSES.txt', Buffer.concat([notices, Buffer.from('\n'), await readFile(join(dirname(template), 'OFL-1.1.txt'))]));
        for (const [path, data] of portable.files) assets.set(path, { path, bytes: data.length, state: 'copy', data });
        if (portable.missing.length) allWarnings.push('Fonts not embedded: ' + portable.missing.join(', ') + (portable.missing.length === 1 ? '. Load it in the site; it falls back to a generic family.' : '. Load them in the site; each falls back to a generic family.'));
        if (portable.substituted.length) allWarnings.push('Font weights not embedded as drawn: ' + portable.substituted.join(', ') + '.');
      } else if (inspected.fonts.size) allWarnings.push('Check font availability in the site. Font files are not embedded.');
      allWarnings.push(...generated.warnings);
    } else {
      const board = !current.linkedRoot && mode === 'board' && args.includeTokens !== false ? reactBoard(doc, nodeId, itemId, sanitized) : undefined;
      const runtimeImport = !current.linkedRoot && nodeShaders.length > 0
        ? posix.relative(dirname(relModule), 'chort-shaders.js').replace(/^(?!\.)/, './')
        : undefined;
      source = renderSeedTsx({ sourceFile, nodeName: safeNodeName, rev, portId, exportName, jsx: board?.jsx ?? jsx, sheet: board && itemId, shaderRuntime: runtimeImport });
      if (board) {
        if (board.palette) palettes.push(board.palette);
        extra.set('boards/' + itemId + '.css', await formatSource('board.css', board.css));
      }
      if (!current.linkedRoot) source = await formatSource(relModule, source);
    }
    planned.push({
      nodeId, name: safeNodeName, id: itemId, module: relModule, portId, ...size, kind: mode,
      source,
      ...(thumbnail ? { thumbnail } : {}),
      ...(boardThumbnail ? { boardThumbnail } : {}),
      packet: packetFiles(portId, { ...packet, module: relModule, shared }),
    });

    const view = clampViewport(inspected.width, inspected.height);
    if (mode === 'element') {
      current.system ??= {};
      current.system.elements ??= [];
      current.system.elements.push({
        id: itemId,
        name: safeNodeName,
        module: relModule,
        export: exportName,
        source: relModule,
        height: Math.min(1200, Math.max(80, Math.round(inspected.height ?? 240))),
        origin,
      });
    } else if (mode === 'component') {
      current.system ??= {};
      current.system.components ??= [];
      current.system.components.push({
        id: itemId,
        name: safeNodeName,
        module: relModule,
        export: exportName,
        source: relModule,
        widths: [view.width, ...(view.width > 500 ? [390] : [])],
        height: Math.min(1600, Math.max(80, Math.round(inspected.height ?? 320))),
        origin,
      });
    } else {
      const pageName = inspected.page?.name;
      current.boards.push({
        id: itemId,
        name: safeNodeName,
        module: relModule,
        export: exportName,
        ...(pageName ? { group: pageName } : {}),
        viewports: view.width > 640 ? [view, { width: 390, height: view.height }] : [view],
        origin,
      });
    }
  }

  if (allShaders.length && mode !== 'pin' && (sheet || !current.linkedRoot)) {
    const runtimeBase = sheet ? 'src/scripts/chort-shaders' : 'chort-shaders';
    const jsPath = `${runtimeBase}.js`;
    const dtsPath = `${runtimeBase}.d.ts`;
    const existingJs = created ? undefined : await readFile(join(root, jsPath), 'utf8').catch(() => undefined);
    const existingDts = created ? undefined : await readFile(join(root, dtsPath), 'utf8').catch(() => undefined);
    const nextJs = existingJs ? mergePortableRuntime(existingJs, allShaders).code : buildPortableRuntime(allShaders).code;
    if (existingJs === undefined) extra.set(jsPath, nextJs);
    else if (existingJs !== nextJs) updates.set(jsPath, { previous: existingJs, next: nextJs });
    if (existingDts === undefined) extra.set(dtsPath, PORTABLE_RUNTIME_DTS);
    else if (existingDts !== PORTABLE_RUNTIME_DTS) updates.set(dtsPath, { previous: existingDts, next: PORTABLE_RUNTIME_DTS });
  }

  // Replace template starter welcome board (and update main.tsx) on newly created projects.
  const WELCOME = 'boards/welcome.board.tsx';
  let nextMain: string | undefined;
  const welcome = created && mode === 'board' ? current.boards.findIndex(b => b.id === 'welcome' && b.module === WELCOME) : -1;
  if (welcome >= 0) {
    current.boards.splice(welcome, 1);
    const firstBoard = current.boards[0];
    const importPath = './' + firstBoard.module.replace(/\.tsx$/, '');
    nextMain = await formatSource('main.tsx', [
      'import { createRoot } from "react-dom/client";',
      `import { ${firstBoard.export} } from "${importPath}";`,
      'import "./tokens.css";',
      '',
      `createRoot(document.getElementById("root")!).render(<${firstBoard.export} />);`,
      '',
    ].join('\n'));
  }

  const mergeTokens = !astro && mode !== 'pin' && !current.linkedRoot && args.includeTokens !== false;
  let tokens = mergeTokens ? await planTokens(root, doc, googleFontImports([...allFonts.values()]), created) : undefined;
  if (palettes.length) {
    if (!tokens) {
      const existing = await readFile(join(root, 'tokens.css'), 'utf8').catch(() => '');
      tokens = { existing, next:existing, added:0 };
    }
    tokens.next += '\n' + palettes.join('\n') + '\n';
  }
  if (tokens && tokens.next !== tokens.existing) tokens.next = await formatSource('tokens.css', tokens.next);
  const tokensChange = sheet && !current.linkedRoot && sheet.exists && sheet.css !== sheet.existing
    ? { existing: sheet.existing, next: sheet.css } : tokens && tokens.next !== tokens.existing ? tokens : undefined;
  const tokenPath = sheet?.source ?? 'tokens.css';
  const nextManifest = mode === 'pin' ? undefined : JSON.stringify(manifestSchema.parse(current), null, 2) + '\n';

  // Keyed by location so a tailored starter file (tokens.css, chort.json, main.tsx) is listed once, as ours.
  const files = new Map<string, PromotePlan['files'][number]>();
  const source = current.linkedRoot ? 'repo' : 'project';
  const touch = (where: 'repo' | 'project', path: string, change: 'create' | 'modify') => {
    files.delete(`${where}:${path}`);
    files.set(`${where}:${path}`, { path, where, change: created ? 'create' : change });
  };
  if (created) {
    for (const item of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!item.isFile()) continue;
      const path = join(item.parentPath, item.name).slice(dir.length + 1).split(sep).join('/');
      if (starterPath(path) && (path !== WELCOME || welcome < 0)) files.set(`project:${path}`, { path, where: 'project', change: 'create', starter: true });
    }
    files.set('project:.gitignore', { path: '.gitignore', where: 'project', change: 'create', starter: true });
  }
  for (const asset of assets.values()) if (asset.data) touch(source, asset.path, 'create');
  for (const path of extra.keys()) touch(source, path, 'create');
  for (const path of updates.keys()) touch(source, path, 'modify');
  for (const item of planned) {
    if (item.source !== undefined) touch(source, item.module!, 'create');
    for (const [path] of item.packet) touch('project', `.chort-port/${item.portId}/${path}`, 'create');
  }
  if (nextMain !== undefined) touch('project', 'main.tsx', 'modify');
  if (tokensChange) touch('project', tokenPath, sheet?.exists || tokensChange.existing ? 'modify' : 'create');
  if (nextManifest !== undefined) touch('project', 'chort.json', 'modify');
  if (mode === 'pin') touch('project', 'comments.json', await access(join(dir, 'comments.json')).then(() => 'modify' as const, () => 'create' as const));

  const existing = implemented.filter(i => i.kind === 'board' && nodeIds.includes(i.nodeId) && i.module.endsWith('.astro') === astro);
  if (args.fromMcp && !dryRun && !args.name && existing.length) throw Error('Already implemented. Preview again to open the existing project.');
  const outline = {
    ...(created && existing.length && {existing}),
    source: { file: sourceFile, rev },
    destination: { file: targetFile, created, root: created ? deps.files.path(targetFile) : root, linked: !!current.linkedRoot },
    mode,
    items: planned.map(({ kind: _kind, packet: _packet, source: _source, thumbnail: _thumbnail, boardThumbnail: _boardThumbnail, ...item }) => item),
    files: [...files.values()].sort((a, b) => Number(!!a.starter) - Number(!!b.starter)),
    assets: [...assets.values()].map(({ data: _data, ...asset }) => asset),
    tokens: {
      policy: sheet ? 'astro' as const : mode === 'pin' || current.linkedRoot ? (incomingTokens ? 'packet' as const : 'none' as const) : mergeTokens ? 'merge' as const : 'none' as const,
      count: Object.keys(doc.tokens).length,
      added: sheet?.added ?? tokens?.added ?? 0,
    },
    warnings: [...new Set(allWarnings)],
  };
  // Generated sources are part of the plan, so a preview never approves different code than the write produces.
  const fontHashes = [...assets.values()].filter(asset => asset.path.startsWith('public/fonts/')).map(asset => digest(Buffer.from(asset.data!)));
  const generated = [sheet?.css, tokensChange, nextMain, fontHashes, ...extra, ...updates, ...planned.map(item => item.source)];
  const plan: PromotePlan = { id: digest(JSON.stringify([outline, generated])), ...outline };
  if (dryRun) return plan;
  const stale = () => Error('The handoff preview is out of date. Review the updated preview before writing.');
  if (args.expect !== undefined && args.expect !== plan.id) throw stale();

  // Undo log: a project this call created, or the files it added to an existing one and the tokens.css it rewrote.
  let made: string | undefined;
  const createdPaths: string[] = [];
  let tokensWrite: { path: string; previous: string | undefined; next: string } | undefined;
  let manifestWrite: { path: string; previous: string; next: string } | undefined;
  const rewritten: { path: string; previous: string; next: string }[] = [];
  try {
    if (created) {
      const info = await deps.files.createCode(baseName, template);
      made = deps.files.path(info.file);
      // Another project claimed the previewed name in between.
      if (info.file !== targetFile) throw stale();
      const at = await deps.files.located(info.file);
      dir = root = await realpath(at.dir);
      docPath = at.docPath;
      stamp = await identity(dir);
      await deps.state.update(s => {
        s.codeTrust ??= {};
        if (!astro && !args.fromMcp) s.codeTrust[stamp] = { identity: stamp };
      });
    }

    let assetsCopied = 0;
    for (const asset of assets.values()) {
      if (!asset.data) continue;
      if (await writeSafeFile(root, asset.path, asset.data, true)) {
        createdPaths.push(join(root, asset.path));
        assetsCopied++;
      }
    }

    for (const [path, contents] of extra) {
      if (!await writeSafeFile(root, path, contents, true)) throw Error(`Refused to overwrite existing file ${path}`);
      createdPaths.push(join(root, path));
    }
    // Compare-and-swap against the previewed bytes, so an edit made after the preview is never overwritten.
    for (const [path, { previous, next }] of updates) {
      const full = join(root, path);
      if (await realpath(full) !== full) throw Error('Unsafe shared component path');
      if (!await replaceFile(full, next, previous)) throw stale();
      rewritten.push({ path: full, previous, next });
    }
    const results: PromoteResult['items'] = [];
    const pendingPins: { item: typeof planned[number]; payload: Record<string, unknown> }[] = [];
    for (const item of planned) {
      if (item.source === undefined) {
        createdPaths.push(await writePacketFiles(dir, item.portId, item.packet));
        const pinText = `Draft reference · ${item.name} · ${sourceFile} (rev ${rev})\n.chort-port/${item.portId}/PORT.md`;
        pendingPins.push({
          item,
          payload: {
            boardId: item.id,
            source: `${item.module}:1:1`,
            text: pinText,
          },
        });
        continue;
      }
      if (!await writeSafeFile(root, item.module!, item.source, true)) throw Error(`Refused to overwrite existing file ${item.module!}`);
      createdPaths.push(join(root, item.module!));
      createdPaths.push(await writePacketFiles(dir, item.portId, item.packet));
      results.push({ id: item.id, kind: item.kind, module: item.module, portId: item.portId });
    }

    if (nextMain !== undefined) {
      await rm(join(root, WELCOME), { force: true }).catch(() => {});
      await writeSafeFile(root, 'main.tsx', nextMain);
    }

    if (tokensChange) {
      const path = join(root, tokenPath), previous = sheet?.exists ? tokensChange.existing : tokensChange.existing || undefined;
      if (!await replaceFile(path, tokensChange.next, previous)) throw Error('tokens.css changed while promoting');
      tokensWrite = { path, previous, next: tokensChange.next };
    }

    if (nextManifest !== undefined) {
      if (!await replaceFile(docPath, nextManifest, rawManifest)) throw Error('Manifest changed while promoting');
      if (rawManifest !== undefined) manifestWrite = { path: docPath, previous: rawManifest, next: nextManifest };
      if (created) {
        let seededPrimary = false;
        for (const item of planned) {
          const boardThumb = item.boardThumbnail ?? item.thumbnail;
          if (item.kind === 'board' && boardThumb && webpSize(boardThumb)) await writeSeedThumb(dir, boardThumb, item.id).catch(() => {});
          const cardThumb = item.thumbnail ?? item.boardThumbnail;
          if (!seededPrimary && cardThumb && webpSize(cardThumb)) {
            await writeSeedThumb(dir, cardThumb).catch(() => {});
            seededPrimary = true;
          }
        }
      }
    }

    const pinThreads = pendingPins.length
      ? await appendComments(dir, pendingPins.map(p => p.payload))
      : [];
    if (nextManifest !== undefined) deps.scheduleThumb?.(targetFile, 400);
    for (let i = 0; i < pendingPins.length; i++) {
      const { item } = pendingPins[i];
      const thread = pinThreads[i];
      results.push({ id: item.id, kind: 'pin', module: item.module, portId: item.portId, threadId: thread.id });
    }
    for (const thread of pinThreads) {
      const last = thread.messages.at(-1);
      if (last) deps.emitComment?.({ file: targetFile, kind: 'comment', threadId: thread.id, boardId: thread.boardId, text: last.text, at: last.at });
    }
    deps.emitFiles?.();

    return {
      file: targetFile, root,
      created,
      items: results,
      tokensAdded: sheet?.added ?? tokens?.added ?? 0,
      assetsCopied,
      warnings: plan.warnings,
    };
  } catch (err) {
    if (created) {
      if (made) await rm(made, { recursive: true, force: true }).catch(() => {});
      if (stamp) await deps.state.update(s => { if (s.codeTrust) delete s.codeTrust[stamp]; }).catch(() => {});
      deps.emitFiles?.();
    } else {
      for (const path of createdPaths.reverse()) await rm(path, { recursive: true, force: true }).catch(() => {});
      for (const { path, previous, next } of rewritten.reverse()) await replaceFile(path, previous, next).catch(() => {});
      if (manifestWrite) {
        await replaceFile(manifestWrite.path, manifestWrite.previous, manifestWrite.next).catch(() => {});
      }
      if (tokensWrite) {
        // Compare-and-swap so a tokens.css edited after our write is never clobbered.
        const { path, previous, next } = tokensWrite;
        if (previous !== undefined) await replaceFile(path, previous, next).catch(() => {});
        else if (await readFile(path, 'utf8').catch(() => undefined) === next) await rm(path, { force: true }).catch(() => {});
      }
    }
    throw err;
  }
}

export type OriginAction = 'status' | 'refresh' | 'clear-seeded' | 'unlink' | 'diff' | 'request' | 'accept-drift';
const REVIEW_PAGE = 25;
// Requests on one project run one at a time so a double submit cannot post the same change twice.
const requesting = new Map<string, Promise<unknown>>();

export async function updateOrigin(
  deps: PromoteDeps,
  args: { file: string; id: string; action: OriginAction; offset?: number; changes?: number[]; review?: string; accept?: { fingerprint: string; reason: string } },
): Promise<{ ok: true; origin?: Origin; review?: string; changes?: ReviewChange[]; next?: string; task?: string; created?: number; skipped?: number; threads?: unknown[]; total?: number; offset?: number; nextOffset?: number; warnings?: string[] }> {
  const { dir: rawDir, docPath } = await deps.files.located(args.file);
  const dir = await realpath(rawDir);
  const rawManifest = await readFile(docPath, 'utf8');
  const manifest = await readManifest(docPath);

  const entry =
    manifest.boards.find(b => b.id === args.id)
    ?? manifest.system?.elements?.find(e => e.id === args.id)
    ?? manifest.system?.components?.find(c => c.id === args.id);
  if (!entry) throw Error(`Unknown board or system item "${args.id}"`);
  if (!entry.origin) throw Error(`"${args.id}" has no Canvas origin`);
  const mode: PromoteMode = manifest.system?.elements?.some(e => e.id === entry.id)
    ? 'element'
    : manifest.system?.components?.some(c => c.id === entry.id)
      ? 'component'
      : 'board';

  if (args.action === 'status') return { ok: true, origin: entry.origin };

  if (args.action === 'diff' || args.action === 'request') {
    const origin = entry.origin;
    const portId = boardIdSchema.parse(origin.portId ?? entry.id);
    const path = join(dir, '.chort-port', portId, 'nodes.jsx');
    const saved = await realpath(path).then(actual => {
      if (actual !== path) throw Error('Unsafe Canvas snapshot');
      return readFile(path, 'utf8');
    }).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      throw Error(`No saved Canvas snapshot for "${entry.id}" (.chort-port/${portId}/nodes.jsx); run \`chort code origin ${entry.id} --refresh\` or promote it again`);
    });
    const review = async () => {
      const sourceFile = await deps.files.resolveFileId(origin.file);
      const openDoc = await deps.open.get(sourceFile);
      const doc = openDoc.store.snapshot();
      const rev = openDoc.store.rev;
      const { snapshot } = await sourceSnapshot(deps, sourceFile, doc, buildByParent(doc), origin.nodeId);
      const warnings: string[] = [];
      const changes = diffPortJsx(saved, snapshot, warnings);
      const token = digest(JSON.stringify([args.file, entry.id, entry.module, origin, rev, changes])).slice(0, 16);
      const names = new Map<string, string>();
      for (const { name, nodeId } of changes) names.set(name, names.has(name) && names.get(name) !== nodeId ? '' : nodeId);
      const open = (await comments(dir, 'comments', { boardId: entry.id }) as { id: string; status: string; edit?: { prop: string; to: string }; messages: { text: string }[] }[])
        .filter(thread => thread.status === 'open' && thread.edit);
      const label = (diff: PortEdit) => `Canvas tweak on ${JSON.stringify(diff.name)}${names.get(diff.name) ? '' : ` (${diff.nodeId})`}`;
      const existing = (diff: PortEdit) => open.find(thread => thread.edit!.prop === diff.prop && thread.edit!.to === diff.to && thread.messages[0]?.text.startsWith(label(diff) + ':'));
      return { rev, changes, token, label, existing, warnings };
    };

    if (args.action === 'diff') {
      const { changes, token, existing, warnings } = await review();
      const offset = args.offset ?? 0, end = offset + REVIEW_PAGE;
      return {
        ok: true, origin, review: token, total: changes.length, offset,
        ...(warnings.length ? { warnings } : {}),
        changes: changes.slice(offset, end).map((change, i) => ({ index: offset + i, ...change, requested: !!existing(change) })),
        ...(end < changes.length ? { nextOffset: end } : {}),
        next: `Read-only: nothing was posted. Request picked changes with \`chort code origin ${entry.id} --request INDEX[,INDEX] --review ${token}\`.`,
      };
    }

    const run = (requesting.get(dir) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const { rev, changes, token, label, existing } = await review();
      if (!args.review || args.review !== token) throw Error('The draft changed since this review. Review it again before requesting changes.');
      const picked = [...new Set(args.changes ?? [])].sort((a, b) => a - b);
      if (!picked.length) throw Error('Pick at least one change to request');
      for (const index of picked) if (!changes[index]) throw Error(`No change ${index} in this review`);
      const threads: { id: string }[] = [];
      let skipped = 0;
      const ids: string[] = [];
      for (const index of picked) {
        const diff = changes[index];
        const already = existing(diff);
        if (already) { skipped++; ids.push(already.id); continue; }
        const clip = (value: string, fallback: string) => value ? (value.length > 500 ? `${value.slice(0, 500)}…` : value) : fallback;
        const edit = { prop: diff.prop, from: diff.from, to: diff.to };
        const thread = await comments(dir, 'comment', {
          boardId: entry.id,
          source: `${entry.module}:1:1`,
          text: `${label(diff)}: ${diff.prop} changed from ${clip(diff.from, '(unset)')} to ${clip(diff.to, '(removed)')}`,
          edit,
        }) as { id: string; boardId: string; source: string; messages: { text: string; at: string }[] };
        const last = thread.messages.at(-1)!;
        deps.emitComment?.({ file: args.file, kind: 'comment', threadId: thread.id, boardId: thread.boardId, text: last.text, at: last.at, source: thread.source, edit });
        threads.push(thread);
        ids.push(thread.id);
      }
      const task = [
        `Apply ${picked.length} requested Canvas change${picked.length === 1 ? '' : 's'} to ${mode} "${entry.name}" in ${args.file}. Destination: ${entry.module}${manifest.linkedRoot ? ' in the linked app' : ''}.`,
        `Draft: ${origin.file}, node ${origin.nodeId}, rev ${rev}. The reference stays at rev ${origin.rev} (.chort-port/${portId}/) until someone replaces it.`,
        `Threads: ${ids.join(', ')}. Read them with \`chort code comments --file ${args.file}\`, edit only what they ask, run \`chort code check ${entry.id}\`, then \`chort code resolve THREAD --note WHAT_CHANGED --file ${args.file}\` for each.`,
      ].join('\n');
      return { ok: true as const, origin, review: token, created: threads.length, skipped, threads, total: changes.length, task };
    });
    requesting.set(dir, run);
    try { return await run; } finally { if (requesting.get(dir) === run) requesting.delete(dir); }
  }

  let packet: string | undefined, warnings: string[] | undefined;
  if (args.action === 'unlink') {
    delete entry.origin;
  } else if (args.action === 'clear-seeded') {
    delete entry.origin.seeded;
  } else if (args.action === 'accept-drift') {
    if (!args.accept) throw Error('Expected a drift fingerprint and reason');
    entry.origin.acceptedDrift = args.accept;
  } else {
    const sourceFile = await deps.files.resolveFileId(entry.origin.file);
    const openDoc = await deps.open.get(sourceFile);
    const doc = openDoc.store.snapshot();
    const rev = openDoc.store.rev;
    const byParent = buildByParent(doc);
    const { node, jsx, snapshot, screenshot, inspected } = await inspectSourceNode(deps, sourceFile, doc, byParent, entry.origin.nodeId);
    const portId = `${entry.id.slice(0, 52)}-r${rev}-${crypto.randomUUID().slice(0, 8)}`;
    warnings = inspected.warnings;
    const matchRepo = manifest.linkedRoot
      ? await repoMatcher(await linkedCheckout(deps, await identity(dir), manifest.linkedRoot), manifest, doc, entry)
      : undefined;
    packet = await writePortPacket(dir, portId, {
      sourceFile,
      rev,
      entryId: entry.id,
      existingRepoMatches: matchRepo?.(inspected.nodes),
      incomingTokensCss: formatTokensCss(doc, entry.module.endsWith('.astro') ? undefined : 'tailwind'),
      mode,
      module: entry.module,
      jsx,
      snapshot,
      screenshot,
      inspected,
      doc,
    });
    entry.origin = {
      ...entry.origin,
      nodeName: sanitizeInline(node.name).slice(0, 200) || entry.id,
      rev,
      portId,
    };
    delete entry.origin.acceptedDrift;
  }

  try {
    const validated = manifestSchema.parse(manifest);
    if (!await replaceFile(docPath, JSON.stringify(validated, null, 2) + '\n', rawManifest)) {
      throw Error('Manifest changed while updating origin');
    }
  } catch (error) {
    if (packet) await rm(packet, { recursive: true, force: true });
    throw error;
  }
  return { ok: true, ...(entry.origin ? { origin: entry.origin } : {}), ...(warnings?.length ? { warnings } : {}) };
}
