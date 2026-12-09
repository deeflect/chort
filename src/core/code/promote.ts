import { access, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import type { createAssets } from '../assets.ts';
import type { createFiles } from '../workspace/files.ts';
import type { createOpenDocuments } from '../workspace/open.ts';
import type { createWorkspaceState } from '../workspace/state.ts';
import type { ExportFormat } from '../export.ts';
import { buildByParent, handoffAssetReader, inspectBoard, slug } from '../handoff.ts';
import { manifestSchema } from '../../shared/code.ts';
import { stripDocumentSuffix } from '../../shared/document-path.ts';
import { getJsx } from '../../shared/jsx.ts';
import { firstPage } from '../../shared/pages.ts';
import { formatTailwindTokensCss, tailwindTokenName } from '../../shared/tokens.ts';
import type { Doc, Node } from '../../shared/types.ts';
import { unknownNode } from '../doc/ops.ts';
import { comments, privateDir } from './comments.ts';
import { id as boardIdSchema, identity, readManifest, type Manifest, type Origin, type PromoteMode, type PromoteResult } from './manifest.ts';
import { replaceFile } from './source.ts';

type Sanitizer = (file: string, items: { id: string; text?: string; svg?: string }[]) => Promise<Record<string, { text?: string; svg?: string }>>;
type Exporter = { render: (file: string, nodeId: string, format: ExportFormat, scale: number) => Promise<{ bytes: Uint8Array; mime: string }> };
type FontLookup = (family: string) => Promise<string | undefined>;

export type PromoteDeps = {
  files: ReturnType<typeof createFiles>;
  open: ReturnType<typeof createOpenDocuments>;
  state: ReturnType<typeof createWorkspaceState>;
  assets: ReturnType<typeof createAssets>;
  template: string;
  exporter?: Exporter;
  sanitize?: Sanitizer;
  fontSource?: FontLookup;
  emitFiles?: () => void;
  emitComment?: (event: { file: string; kind: 'comment' | 'reply'; threadId: string; boardId: string; text: string; at: string }) => void;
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
  const h = Math.round(Math.min(8000, Math.max(240, height ?? 800)));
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
    ...(needsCssCast ? ["import type { CSSProperties as ChortCssProperties } from 'react';", ''] : []),
    `export function ${opts.exportName}() {`,
    '  return (',
    indented,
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
  warnings: string[];
}): string {
  const size = opts.width && opts.height ? `${Math.round(opts.width)} × ${Math.round(opts.height)} px` : 'auto';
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
    '- `screenshot.png`: exact 1x render from the source Canvas artboard.',
    '- `board.jsx`: source Tailwind JSX tree with component and layer comments.',
    '- `manifest.json`: structured node tree, component links, notes, fonts and assets.',
    ...(opts.assets.length ? ['- Assets copied to `public/assets/` (referenced as `/assets/<hash>.<ext>`).'] : []),
    ...(opts.brief ? ['', '## Design brief', opts.brief] : []),
    '',
    '## Designer notes',
    ...(noteLines.length ? noteLines : ['- None.']),
    ...(opts.components.length ? ['', '## Canvas components detected', ...opts.components.map(c => `- ${c.name} (×${c.count})`)] : []),
    ...(opts.fonts.length ? ['', '## Fonts', ...opts.fonts.map(f => `- ${f.family}: weights ${f.weights.join(', ')}${f.source ? ` (${f.source})` : ''}`)] : []),
    '',
    '## Systemize into Code Mode',
    '1. Extract repeated atomic controls into `ui/` (`system.elements`) with hover/active/focus-visible/disabled states.',
    '2. Extract shared multi-element assemblies into `components/` (`system.components`) with desktop + mobile widths.',
    '3. Replace raw arbitrary classes/inline styles in the seed with semantic `tokens.css` utilities, responsive layout, and `motion.ts`.',
    `4. Remove \`"seeded": true\` from this entry's \`origin\` in \`chort.json\` (or run \`chort code origin ${opts.portId} --done\`), then run \`chort code check\` and compare against \`.chort-port/${opts.portId}/screenshot.png\`.`,
    ...(opts.warnings.length ? ['', '## Warnings', ...opts.warnings.map(w => `- ${w}`)] : []),
    '',
  ].join('\n');
}

async function writeSafeFile(root: string, rel: string, data: string | Uint8Array, createOnly = false) {
  const full = join(root, rel);
  const parent = dirname(full);
  await mkdir(parent, { recursive: true });
  const actualParent = await realpath(parent);
  if (actualParent !== root && !actualParent.startsWith(root + sep)) throw Error('Write outside project root');
  if (typeof data === 'string') {
    const prev = createOnly ? undefined : await readFile(full, 'utf8').catch(() => undefined);
    const ok = await replaceFile(full, data, prev);
    if (!ok) throw Error(`Refused to overwrite existing file ${rel}`);
  } else {
    const tmp = join(parent, `.chort-${crypto.randomUUID()}.tmp`);
    try {
      await writeFile(tmp, data, { flag: 'wx' });
      await rename(tmp, full);
    } finally {
      await rm(tmp, { force: true });
    }
  }
}

async function mergeTokens(root: string, doc: Doc, fontImports: string[], isNew: boolean): Promise<number> {
  const tokensPath = join(root, 'tokens.css');
  const existing = await readFile(tokensPath, 'utf8').catch(() => '');
  const entries = Object.entries(doc.tokens);
  if (!entries.length && !fontImports.length) return 0;

  if (isNew && entries.length) {
    const formatted = formatTailwindTokensCss(entries, doc.tokenMeta, entries, doc.themes).css;
    const parts = [
      ...fontImports,
      '@import "tailwindcss";',
      formatted,
      '',
    ];
    if (!await replaceFile(tokensPath, parts.join('\n'), existing || undefined)) throw Error('tokens.css changed while promoting');
    return entries.length;
  }

  let next = existing || '@import "tailwindcss";\n';
  let added = 0;

  const missingFonts = fontImports.filter(imp => !next.includes(imp));
  if (missingFonts.length) {
    next = `${missingFonts.join('\n')}\n${next}`;
  }

  if (entries.length) {
    const defined = new Set([...next.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map(m => m[1]));
    const missingEntries = entries.filter(([name]) => {
      const tw = tailwindTokenName(name, doc.tokenMeta[name]?.type);
      return !defined.has(name) && !defined.has(tw);
    });
    if (missingEntries.length) {
      const missingFormatted = formatTailwindTokensCss(missingEntries, doc.tokenMeta, entries, undefined).css;
      next = `${next.trimEnd()}\n\n/* Promoted from Canvas */\n${missingFormatted}\n`;
      added = missingEntries.length;
    }
  }

  if (next !== existing) {
    if (!await replaceFile(tokensPath, next, existing || undefined)) throw Error('tokens.css changed while promoting');
  }
  return added;
}

async function inspectSourceNode(deps: PromoteDeps, sourceFile: string, doc: Doc, byParent: Map<string, Node[]>, nodeId: string) {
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
  const jsx = getJsx(doc, nodeId, sanitized, { includeNodeIds: false, includeTokens: false, includeRootPositioning: false, format: 'tailwind', pretty: true });
  let screenshot: Uint8Array | string = 'capture unavailable';
  if (deps.exporter) {
    try { screenshot = (await deps.exporter.render(sourceFile, nodeId, 'png', 1)).bytes; }
    catch (err) { screenshot = `capture failed (${(err as Error).message})`; }
  }
  const sourceDir = deps.files.path(sourceFile);
  const inspected = await inspectBoard(
    doc,
    byParent,
    nodeId,
    undefined,
    screenshot,
    handoffAssetReader(deps.assets, sourceDir),
    deps.fontSource,
  );
  return { node, jsx, screenshot, inspected };
}

async function writePortPacket(
  bundleDir: string,
  portId: string,
  data: {
    sourceFile: string;
    rev: number;
    mode: PromoteMode;
    module?: string;
    jsx: string;
    screenshot: Uint8Array | string;
    inspected: Awaited<ReturnType<typeof inspectBoard>>;
    doc: Doc;
    incomingTokensCss?: string;
  },
) {
  const portRoot = await privateDir(bundleDir, '.chort-port');
  const dir = join(portRoot, boardIdSchema.parse(portId));
  await mkdir(dir, { recursive: true });
  const { root, page, width, height, notes, nodes, fonts, assets, warnings } = data.inspected;
  const systemPage = Object.values(data.doc.pages).find(item => item.id !== page?.id && item.name.trim().toLowerCase() === 'system' && item.note);

  const compCounts = new Map<string, number>();
  for (const n of nodes) {
    if (n.componentName) compCounts.set(n.componentName, (compCounts.get(n.componentName) ?? 0) + 1);
  }
  const components = [...compCounts.entries()].map(([name, count]) => ({ name, count }));

  if (typeof data.screenshot !== 'string') {
    await writeSafeFile(bundleDir, `.chort-port/${portId}/screenshot.png`, data.screenshot);
  }
  await writeSafeFile(bundleDir, `.chort-port/${portId}/board.jsx`, `${data.jsx}\n`);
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
    notes,
    components,
    fonts: [...fonts.values()],
    assets,
    warnings,
  };
  await writeSafeFile(bundleDir, `.chort-port/${portId}/manifest.json`, `${JSON.stringify(portManifest, null, 2)}\n`);
  const md = buildPortMarkdown({
    sourceFile: data.sourceFile,
    nodeId: root.id,
    nodeName: root.name,
    rev: data.rev,
    mode: data.mode,
    module: data.module,
    portId,
    width,
    height,
    brief: data.doc.brief?.trim(),
    systemNote: systemPage?.note,
    pageNote: page?.note,
    notes,
    components,
    fonts: [...fonts.values()],
    assets,
    warnings,
  });
  await writeSafeFile(bundleDir, `.chort-port/${portId}/PORT.md`, md);
  if (data.incomingTokensCss) {
    await writeSafeFile(bundleDir, `.chort-port/${portId}/tokens.incoming.css`, data.incomingTokensCss);
  }
}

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

export async function promoteToCode(
  deps: PromoteDeps,
  args: {
    sourceFile: string;
    nodeIds?: string[];
    target?: { file: string; mode?: PromoteMode; targetBoardId?: string };
    name?: string;
    includeTokens?: boolean;
  },
): Promise<PromoteResult> {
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
  }

  let targetFile: string;
  let created = false;
  if (args.target?.file) {
    targetFile = await deps.files.resolveFileId(args.target.file);
    if (!targetFile.endsWith('.chort-code')) throw Error('Target must be a .chort-code project');
  } else {
    const baseName = args.name?.trim() || stripDocumentSuffix(sourceFile.split('/').pop() ?? 'Untitled');
    const info = await deps.files.createCode(baseName, deps.template);
    targetFile = info.file;
    created = true;
  }

  const { dir: rawDir, docPath } = await deps.files.located(targetFile);
  const dir = await realpath(rawDir);
  const stamp = await identity(dir);

  if (created) {
    await deps.state.update(s => {
      s.codeTrust ??= {};
      s.codeTrust[stamp] = { identity: stamp };
    });
  } else {
    const grant = deps.state.get().codeTrust?.[stamp];
    if (grant?.identity !== stamp) {
      throw Error('Trust this Code project first (run "chort code trust <file>" or click Trust in the chort window)');
    }
  }

  try {
    const rawManifest = await readFile(docPath, 'utf8');
    const current = await readManifest(docPath);

    let root = dir;
    if (current.linkedRoot) {
      const grant = deps.state.get().codeTrust?.[stamp];
      const link = grant?.link;
      if (!link || link.alias !== current.linkedRoot || await realpath(link.root) !== link.root || await identity(link.root) !== link.identity) {
        throw Error('Link the trusted repo checkout first');
      }
      root = link.root;
    }

    const mode: PromoteMode = args.target?.mode ?? 'board';
    const usedIds = new Set<string>([
      ...current.boards.map(b => b.id),
      ...(current.system?.elements ?? []).map(e => e.id),
      ...(current.system?.components ?? []).map(c => c.id),
    ]);

    const modulePathFor = (itemId: string) =>
      mode === 'element'
        ? `ui/${itemId}.tsx`
        : mode === 'component'
          ? `components/${itemId}.tsx`
          : `boards/${itemId}.board.tsx`;

    const isIdTakenOnDisk = async (candidate: string) => {
      const portExists = await access(join(dir, '.chort-port', candidate)).then(() => true, () => false);
      if (portExists) return true;
      if (mode === 'pin') return false;
      return access(join(root, modulePathFor(candidate))).then(() => true, () => false);
    };

    const results: PromoteResult['items'] = [];
    const allWarnings: string[] = [];
    const allFonts = new Map<string, { family: string; weights: string[]; styles: string[]; source?: string }>();
    let assetsCopied = 0;

    const copiedAssets = new Set<string>();
    const ensureAssets = async (assetBytes: Map<string, Uint8Array>) => {
      for (const [assetPath, bytes] of assetBytes) {
        if (copiedAssets.has(assetPath)) continue;
        copiedAssets.add(assetPath);
        const match = /^assets\/([a-f0-9]{64})\.([a-z0-9]+)$/.exec(assetPath);
        if (!match) continue;
        const destRel = `public/assets/${match[1]}.${match[2]}`;
        const exists = await access(join(root, destRel)).then(() => true, () => false);
        if (!exists) {
          await writeSafeFile(root, destRel, bytes);
          assetsCopied++;
        }
      }
    };

    for (const nodeId of nodeIds) {
      const { node, jsx, screenshot, inspected } = await inspectSourceNode(deps, sourceFile, doc, byParent, nodeId);
      allWarnings.push(...inspected.warnings);
      for (const font of inspected.fonts.values()) {
        const merged = allFonts.get(font.family) ?? { family: font.family, weights: [], styles: [], ...(font.source ? { source: font.source } : {}) };
        for (const w of font.weights) if (!merged.weights.includes(w)) merged.weights.push(w);
        for (const s of font.styles) if (!merged.styles.includes(s)) merged.styles.push(s);
        allFonts.set(font.family, merged);
      }
      await ensureAssets(inspected.assetBytes);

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

      if (mode === 'pin') {
        const targetBoard = (args.target?.targetBoardId
          ? current.boards.find(b => b.id === args.target!.targetBoardId)
          : current.boards[0]);
        if (!targetBoard) throw Error('Target Code project has no boards to attach a port pin to');
        const incomingTokens = Object.keys(doc.tokens).length
          ? `${formatTailwindTokensCss(Object.entries(doc.tokens), doc.tokenMeta, Object.entries(doc.tokens), doc.themes).css}\n`
          : undefined;
        await writePortPacket(dir, portId, {
          sourceFile, rev, mode, module: targetBoard.module, jsx, screenshot, inspected, doc, incomingTokensCss: incomingTokens,
        });
        const pinText = `Port "${safeNodeName}" from ${sourceFile} (rev ${rev}) into this board. Spec & screenshot: .chort-port/${portId}/PORT.md`;
        const thread = await comments(dir, 'comment', {
          boardId: targetBoard.id,
          source: `${targetBoard.module}:1:1`,
          text: pinText,
        }) as { id: string; boardId: string; messages: { text: string; at: string }[] };
        const last = thread.messages.at(-1);
        if (last) deps.emitComment?.({ file: targetFile, kind: 'comment', threadId: thread.id, boardId: thread.boardId, text: last.text, at: last.at });
        results.push({ id: targetBoard.id, kind: 'pin', module: targetBoard.module, portId, threadId: thread.id });
        continue;
      }

      const exportName = toExportName(node.name, mode === 'board' ? 'Board' : 'Item');
      const relModule = modulePathFor(itemId);
      const tsx = renderSeedTsx({ sourceFile, nodeName: safeNodeName, rev, portId, exportName, jsx });
      await writeSafeFile(root, relModule, tsx, true);
      await writePortPacket(dir, portId, { sourceFile, rev, mode, module: relModule, jsx, screenshot, inspected, doc });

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
      results.push({ id: itemId, kind: mode, module: relModule, portId });
    }

    // Replace template starter welcome board (and update main.tsx) on newly created projects.
    if (created && mode === 'board' && results.length > 0) {
      const idx = current.boards.findIndex(b => b.id === 'welcome' && b.module === 'boards/welcome.board.tsx');
      if (idx >= 0) {
        current.boards.splice(idx, 1);
        await rm(join(root, 'boards/welcome.board.tsx'), { force: true }).catch(() => {});
        const firstBoard = current.boards[0];
        if (firstBoard) {
          const importPath = './' + firstBoard.module.replace(/\.tsx$/, '');
          const nextMain = [
            "import { createRoot } from 'react-dom/client';",
            `import { ${firstBoard.export} } from '${importPath}';`,
            "import './tokens.css';",
            '',
            `createRoot(document.getElementById('root')!).render(<${firstBoard.export} />);`,
            '',
          ].join('\n');
          await writeSafeFile(root, 'main.tsx', nextMain);
        }
      }
    }

    let tokensAdded = 0;
    if (mode !== 'pin' && args.includeTokens !== false) {
      const fontImports = googleFontImports([...allFonts.values()]);
      tokensAdded = await mergeTokens(root, doc, fontImports, created);
    }

    if (mode !== 'pin') {
      const validated = manifestSchema.parse(current);
      const nextManifest = JSON.stringify(validated, null, 2) + '\n';
      if (!await replaceFile(docPath, nextManifest, rawManifest)) throw Error('Manifest changed while promoting');
      deps.scheduleThumb?.(targetFile, 400);
    }
    deps.emitFiles?.();

    return {
      file: targetFile,
      created,
      items: results,
      tokensAdded,
      assetsCopied,
      warnings: [...new Set(allWarnings)],
    };
  } catch (err) {
    if (created) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      await deps.state.update(s => { if (s.codeTrust) delete s.codeTrust[stamp]; }).catch(() => {});
      deps.emitFiles?.();
    }
    throw err;
  }
}

export async function updateOrigin(
  deps: PromoteDeps,
  args: { file: string; id: string; action: 'refresh' | 'clear-seeded' | 'unlink' },
): Promise<{ ok: true; origin?: Origin }> {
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

  if (args.action === 'unlink') {
    delete entry.origin;
  } else if (args.action === 'clear-seeded') {
    delete entry.origin.seeded;
  } else {
    const sourceFile = await deps.files.resolveFileId(entry.origin.file);
    const openDoc = await deps.open.get(sourceFile);
    const doc = openDoc.store.snapshot();
    const byParent = buildByParent(doc);
    const { node, jsx, screenshot, inspected } = await inspectSourceNode(deps, sourceFile, doc, byParent, entry.origin.nodeId);
    const portId = entry.origin.portId ?? boardIdSchema.parse(entry.id);
    const mode: PromoteMode = manifest.system?.elements?.some(e => e.id === entry.id)
      ? 'element'
      : manifest.system?.components?.some(c => c.id === entry.id)
        ? 'component'
        : 'board';
    await writePortPacket(dir, portId, {
      sourceFile,
      rev: openDoc.store.rev,
      mode,
      module: entry.module,
      jsx,
      screenshot,
      inspected,
      doc,
    });
    entry.origin = {
      ...entry.origin,
      nodeName: sanitizeInline(node.name).slice(0, 200) || entry.id,
      rev: openDoc.store.rev,
      portId,
    };
  }

  const validated = manifestSchema.parse(manifest);
  if (!await replaceFile(docPath, JSON.stringify(validated, null, 2) + '\n', rawManifest)) {
    throw Error('Manifest changed while updating origin');
  }
  return { ok: true, ...(entry.origin ? { origin: entry.origin } : {}) };
}
