import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Doc, Node } from '../shared/types.ts';
import { isBoundary, mainOf, stateStyles } from '../shared/states.ts';
import { formatShadcnTokensCss, formatTailwindTokensCss, formatThemeBlocksCss, isSafeTokenDeclaration } from '../shared/tokens.ts';
import type { Capture } from './export.ts';
import { unknownNode } from './doc/ops.ts';
import { buildPortableRuntime, collectSubtreeShaders, PORTABLE_RUNTIME_DTS } from './shader-export.ts';

// A note's later lines stay inside its Markdown bullet.
const indent = (note: string) => note.replace(/\r?\n/g, '\n  ');

export type HandoffFormat = 'inline-styles' | 'tailwind' | 'shadcn';
export type HandoffInput = {
  doc: Doc; nodeId: string; file: string; fileId: string; rev: number; jsx: string; exportedAt: string;
  format?: HandoffFormat;
  readAsset: (path: string) => Promise<Uint8Array | undefined>; // path is the doc's own `assets/<hash>.<ext>`
  fontSource?: (family: string) => Promise<string | undefined>;
  measured?: { width: number; height: number };
  screenshot: Uint8Array | string; // PNG bytes, or why it was skipped
};
export type BatchHandoffBoardInput = {
  nodeId: string; jsx: string; measured?: { width: number; height: number }; screenshot: Uint8Array | string;
};
export type BatchHandoffInput = {
  doc: Doc; boards: BatchHandoffBoardInput[]; file: string; fileId: string; rev: number; exportedAt: string;
  format?: HandoffFormat;
  readAsset: (path: string) => Promise<Uint8Array | undefined>;
  fontSource?: (family: string) => Promise<string | undefined>;
};
export type HandoffFont = { family: string; weights: string[]; styles: string[]; source?: string; faces?: [weight: string, style: string][] };
export type DocCapturer = (file: string, doc: Doc, nodeId: string, scale?: number, options?: { withThumb?: boolean }) => Promise<{ bytes: Uint8Array; mime: string; width: number; height: number; thumbnail?: Uint8Array; boardThumbnail?: Uint8Array }>;

export async function captureReference(
  deps: { captureDoc?: DocCapturer; exporter?: { render: (file: string, nodeId: string, format: 'png' | 'webp', scale: number, seconds?: number, options?: Parameters<Capture>[4]) => Promise<{ bytes: Uint8Array; mime?: string }> } },
  file: string, doc: Doc, nodeId: string, current: () => Doc | undefined, withThumb = false,
): Promise<Pick<HandoffInput, 'screenshot' | 'measured'> & { thumbnail?: Uint8Array; boardThumbnail?: Uint8Array }> {
  try {
    if (deps.captureDoc) {
      const { bytes, width, height, thumbnail, boardThumbnail } = await deps.captureDoc(file, doc, nodeId, 1, withThumb ? { withThumb: true } : undefined);
      return { screenshot: bytes, measured: { width, height }, ...(thumbnail ? { thumbnail } : {}), ...(boardThumbnail ? { boardThumbnail } : {}) };
    }
    if (!deps.exporter) return { screenshot: 'no renderer was available' };
    const { bytes } = await deps.exporter.render(file, nodeId, 'png', 1);
    if (current() !== doc) return { screenshot: 'Canvas changed during capture' };
    let thumbnail: Uint8Array | undefined, boardThumbnail: Uint8Array | undefined;
    if (withThumb) {
      try {
        const shot = await deps.exporter.render(file, nodeId, 'webp', 1, 5, { maxLongEdge: 480, maxAspect: 10 / 16 });
        if (current() === doc && shot.mime === 'image/webp') thumbnail = shot.bytes;
      } catch { /* Best-effort thumbnail preview. */ }
      try {
        const boardShot = await deps.exporter.render(file, nodeId, 'webp', 1, 5, { maxLongEdge: 2400 });
        if (current() === doc && boardShot.mime === 'image/webp') boardThumbnail = boardShot.bytes;
      } catch { /* Best-effort board preview. */ }
    }
    return { screenshot: bytes, ...(thumbnail ? { thumbnail } : {}), ...(boardThumbnail ? { boardThumbnail } : {}) };
  } catch (error) { return { screenshot: `capture failed (${(error as Error).message})` }; }
}

const assetRef = /assets\/[a-f0-9]{64}\.(?:png|jpg|webp|gif|svg|ico|mp4|webm|mov)/g;
const generic = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'emoji', 'math', 'inherit', 'initial', 'unset']);
const weightWord: Record<string, string> = { normal: '400', bold: '700' };
const ordered = (nodes: Node[]) => nodes.sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0);
export const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'board';

type CheckedAssets = { resolve: (fileDir: string, hash: string, ext?: string) => Promise<{ path: string }>; exportsDir: (fileDir: string) => Promise<string> };

// Reads a bundle asset only through the checked resolver; a refusal becomes the missing-asset warning.
export const handoffAssetReader = (assets: CheckedAssets, fileDir: string) => async (path: string) => {
  const match = /^assets\/([a-f0-9]{64})\.([a-z0-9]+)$/.exec(path);
  if (!match) return undefined;
  try { return await readFile((await assets.resolve(fileDir, match[1], match[2])).path); } catch { return undefined; }
};

// The one writer for both entry points: each export gets a fresh folder, so an earlier bundle is never replaced.
export async function writeHandoff(assets: CheckedAssets, fileDir: string, name: string, rev: number, files: Record<string, string | Uint8Array>, signal?: AbortSignal) {
  const exportsDir = await assets.exportsDir(fileDir);
  const id = randomUUID();
  const folder = join(exportsDir, `handoff-${slug(name)}-r${rev}-${id.slice(0, 8)}`), temp = join(exportsDir, `.${id}.tmp`);
  try {
    for (const [file, data] of Object.entries(files)) { await mkdir(dirname(join(temp, file)), { recursive: true }); await writeFile(join(temp, file), data, { flag: 'wx' }); }
    signal?.throwIfAborted();
    await rename(temp, folder);
  } finally { await rm(temp, { recursive: true, force: true }); }
  return folder;
}

export function buildByParent(doc: Doc): Map<string, Node[]> {
  const byParent = new Map<string, Node[]>();
  for (const node of ordered(Object.values(doc.nodes))) {
    let list = byParent.get(node.parent);
    if (!list) { list = []; byParent.set(node.parent, list); }
    list.push(node);
  }
  return byParent;
}

export function formatTokensCss(doc: Doc, format?: HandoffFormat): string | undefined {
  const tokens = Object.entries(doc.tokens).filter(([name, value]) => isSafeTokenDeclaration(name, value));
  if (!tokens.length) return undefined;
  if (format === 'shadcn') return `${formatShadcnTokensCss(tokens, doc.tokenMeta, tokens, doc.themes).css}\n`;
  if (format === 'tailwind') return `${formatTailwindTokensCss(tokens, doc.tokenMeta, tokens, doc.themes).css}\n`;
  const blocks = [`:root {\n${tokens.map(([name, value]) => `  ${name}: ${value};`).join('\n')}\n}`, ...formatThemeBlocksCss(doc.themes, undefined, { entries: tokens, included: new Set(tokens.map(([name]) => name)) })];
  return `${blocks.join('\n\n')}\n`;
}

const SHADCN_PORT_RULES = [
  '- Merge `tokens.css` into the app’s Tailwind v4 CSS file (`tailwindCssFile` from `npx shadcn@latest info`) so semantic theme tokens (`:root` + `@theme inline`) drive every component.',
  '- Map UI controls (buttons, inputs, fields, cards, tabs, dialogs, selects, badges, tables, menus, alerts, empty states) to the app’s shadcn/ui components (`components/ui/*`) and variants (`cva`), not raw markup or arbitrary `[prop:val]` classes copied from `board.jsx`.',
  '- Use `className` on components for layout only; put reusable visual differences into component variants, and keep bespoke visuals/hero sections in page markup.',
  '- Run the project linter (`@shadcn/lint` when configured) before the screenshot check.',
];

export async function inspectBoard(
  doc: Doc,
  byParent: Map<string, Node[]>,
  nodeId: string,
  measured: { width: number; height: number } | undefined,
  screenshot: Uint8Array | string,
  readAsset: (path: string) => Promise<Uint8Array | undefined>,
  fontSource?: (family: string) => Promise<string | undefined>,
  assetCache = new Map<string, Uint8Array | undefined>(),
  fontCache = new Map<string, string | undefined>(),
) {
  const root = doc.nodes[nodeId];
  if (!root) throw Error(unknownNode(nodeId));
  const warnings: string[] = [];
  const kids = (id: string) => byParent.get(id) ?? [];
  const ancestors: Node[] = [];
  for (let parent = doc.nodes[root.parent]; parent; parent = doc.nodes[parent.parent]) ancestors.unshift(parent);
  const page = doc.pages[(ancestors[0] ?? root).parent];
  const subtree: Node[] = [];
  const walk = (node: Node) => { subtree.push(node); kids(node.id).forEach(walk); };
  walk(root);

  const resolve = (value: string, theme?: string, depth = 0): string => depth > 5 ? value : value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,([^)]*))?\)/g, (_, name: string, fallback?: string) => resolve((theme ? doc.themes?.[theme]?.[name] : undefined) ?? doc.tokens[name] ?? fallback?.trim() ?? '', theme, depth + 1));
  const firstFamily = (stack: string) => stack.split(',').map(item => item.trim().replace(/^["']|["']$/g, '')).find(item => item && !generic.has(item.toLowerCase()) && !item.toLowerCase().startsWith('ui-'));
  const themes = new Map<string, string | undefined>();
  for (const node of [...ancestors, ...subtree]) themes.set(node.id, node.theme ?? themes.get(node.parent));
  type Face = { family?: string; weight: string; style: string };
  const initial: Face = { family: undefined, weight: '400', style: 'normal' };
  const apply = (node: Node, inherited: Face, styles = node.styles): Face => {
    const face = { ...inherited };
    for (const [name, raw] of styles) {
      if (!/^font(?:-family|-weight|-style)?$/.test(name)) continue;
      const value = resolve(raw, themes.get(node.id)).replace(/\s*!important\s*$/i, '').trim();
      const keyword = value.toLowerCase();
      const reset = keyword === 'initial' ? initial : /^(inherit|unset|revert|revert-layer)$/.test(keyword) ? inherited : undefined;
      if (name === 'font-family') face.family = reset ? reset.family : firstFamily(value);
      if (name === 'font-weight') face.weight = reset?.weight ?? weightWord[keyword] ?? value;
      if (name === 'font-style') face.style = reset?.style ?? keyword;
      if (name === 'font') {
        if (reset) { Object.assign(face, reset); continue; }
        // shortcut: shorthand split on the size token only; system-font keywords (caption, menu…) are ignored.
        const match = /^(.*?)(?:^|\s)[\d.]+(?:px|em|rem|%|pt)(?:\/\S+)?\s+(.+)$/.exec(value);
        if (!match) continue;
        face.family = firstFamily(match[2]);
        face.style = /\b(italic|oblique)\b/.exec(match[1])?.[1] ?? 'normal';
        face.weight = /\b([1-9]00)\b/.exec(match[1])?.[1] ?? weightWord[/\bbold\b/.test(match[1]) ? 'bold' : 'normal'];
      }
    }
    return face;
  };
  let base = initial;
  for (const node of ancestors) base = apply(node, base);
  const fonts = new Map<string, HandoffFont>();
  const declares = (styles: Node['styles']) => styles.some(([name]) => name === 'font' || name.startsWith('font-'));
  const record = ({ family, weight, style }: Face) => {
    if (!family) return;
    const font: HandoffFont = fonts.get(family) ?? { family, weights: [], styles: [] };
    if (!font.weights.includes(weight)) font.weights.push(weight);
    if (!font.styles.includes(style)) font.styles.push(style);
    const faces = font.faces ??= [];
    if (!faces.some(([w, s]) => w === weight && s === style)) faces.push([weight, style]);
    fonts.set(family, font);
  };
  const visit = (node: Node, inherited: Map<string, Face[]>) => {
    // A nested component inherits every possible parent face, but controls its own state names.
    if (inherited.size > 1 && isBoundary(doc.nodes, node)) {
      const distinct = new Map([...inherited.values()].flat().map(face => [JSON.stringify(face), face]));
      inherited = new Map([['', [...distinct.values()]]]);
    }
    const names = new Set(inherited.keys());
    for (const [name, pairs] of Object.entries(node.states ?? {})) if (declares(pairs)) names.add(name);
    const faces = new Map<string, Face[]>();
    for (const name of names) {
      const styles = stateStyles(node.styles, node.states, name);
      faces.set(name, (inherited.get(name) ?? inherited.get('')!).map(face => apply(node, face, styles)));
    }
    const all = [...faces.values()].flat();
    if (node.type === 'text') all.forEach(record);
    else if (declares(node.styles)) record(all[0]);
    // Rich-text runs carry their own inline style; a family set there needs loading too.
    // shortcut: each run is read against the text node's face, not its enclosing run; fine while runs are not nested with partial font overrides.
    if (node.type === 'text') for (const [, double, single] of (node.text ?? '').matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const styles = (double ?? single).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').split(';').map(part => part.split(':')).filter(pair => pair.length > 1).map(([name, ...value]) => [name.trim().toLowerCase(), value.join(':').trim()] as [string, string]);
      if (declares(styles)) for (const face of all) record(apply(node, face, styles));
    }
    kids(node.id).forEach(child => visit(child, faces));
  };
  visit(root, new Map([['', [base]]]));
  for (const font of fonts.values()) {
    // Preserve the compact manifest when the weight and style lists already describe every pair.
    if (font.faces?.length === font.weights.length * font.styles.length) delete font.faces;
    font.weights.sort();
    let source: string | undefined;
    if (fontCache.has(font.family)) source = fontCache.get(font.family);
    else { source = await fontSource?.(font.family); fontCache.set(font.family, source); }
    if (source) font.source = source; else warnings.push(`Font "${font.family}" has no known source; the porting agent must find and load it.`);
  }

  const usedBy = new Map<string, string[]>();
  for (const node of subtree) {
    if ((node.type === 'image' || node.type === 'video') && !node.src) warnings.push(`${node.type} unavailable: ${node.name} (${node.id}) has no source.`);
    const text = [node.src ?? '', node.depthSrc ?? '', node.svg ?? '', node.text ?? '', ...[node.styles, ...Object.values(node.states ?? {})].flat().map(([, value]) => resolve(value, themes.get(node.id)))].join('\n');
    for (const path of new Set(text.match(assetRef) ?? [])) usedBy.set(path, [...usedBy.get(path) ?? [], node.id]);
  }
  if (typeof screenshot === 'string') warnings.push(`Screenshot skipped: ${screenshot}`);
  const assetBytes = new Map<string, Uint8Array>();
  const assets: { path: string; bytes: number; usedBy: string[] }[] = [];
  for (const [path, users] of usedBy) {
    let bytes: Uint8Array | undefined;
    if (assetCache.has(path)) bytes = assetCache.get(path);
    else { bytes = await readAsset(path); assetCache.set(path, bytes); }
    if (!bytes) { warnings.push(`Asset ${path} is referenced by ${users.join(', ')} but missing from the file.`); continue; }
    assetBytes.set(path, bytes);
    assets.push({ path, bytes: bytes.length, usedBy: users });
  }

  const px = (name: string) => { const value = [...root.styles].reverse().find(([key]) => key === name)?.[1]; return value && /^\d+(\.\d+)?px$/.test(value.trim()) ? Number.parseFloat(value) : undefined; };
  // The 1x PNG includes layout constraints and Chromium's integer clip rounding.
  const png = typeof screenshot !== 'string' && screenshot.length >= 24 ? Buffer.from(screenshot.buffer, screenshot.byteOffset, 24) : undefined;
  const size = png?.toString('ascii', 12, 16) === 'IHDR' ? { width: png.readUInt32BE(16), height: png.readUInt32BE(20) } : undefined;
  const width = size?.width ?? px('width') ?? measured?.width, height = size?.height ?? px('height') ?? measured?.height;
  const notes = subtree.filter(node => node.note).map(node => ({ id: node.id, name: node.name, note: node.note! }));
  const nodes = subtree.map(node => {
    const main = mainOf(doc.nodes, node);
    return {
      id: node.id, name: node.name, type: node.type, parent: node.parent,
      ...(node.component ? { component: true as const } : {}),
      ...(main ? { instanceOf: main.id, componentName: main.name } : {}),
      ...(node.state ? { state: node.state } : {}),
      ...(node === root || node.theme ? { theme: themes.get(node.id) } : {}),
      ...(node.note ? { note: node.note } : {}),
    };
  });
  return { root, page, width, height, notes, nodes, fonts, assets, assetBytes, warnings, screenshot };
}

export async function buildHandoff(input: HandoffInput) {
  const { doc, nodeId } = input;
  const byParent = buildByParent(doc);
  const inspected = await inspectBoard(doc, byParent, nodeId, input.measured, input.screenshot, input.readAsset, input.fontSource);
  const { root, page, width, height, notes, nodes, fonts, assets, assetBytes, warnings } = inspected;
  const systemPage = Object.values(doc.pages).find(item => item.id !== page?.id && item.name.trim().toLowerCase() === 'system' && item.note);

  const files: Record<string, string | Uint8Array> = {};
  if (typeof input.screenshot !== 'string') files['screenshot.png'] = input.screenshot;
  for (const [path, bytes] of assetBytes) files[path] = bytes;

  const shadcn = input.format === 'shadcn';
  const tailwind = input.format === 'tailwind' || shadcn;
  // Asset paths in the doc are already `assets/<hash>.<ext>`, the same relative path the bundle uses.
  files['board.jsx'] = `${input.jsx}\n`;
  const tokensCss = formatTokensCss(doc, input.format);
  if (tokensCss) files['tokens.css'] = tokensCss;
  const boardShaders = collectSubtreeShaders(doc, nodeId).map(s => s.shader);
  const shaderBundle = boardShaders.length ? buildPortableRuntime(boardShaders) : undefined;
  if (shaderBundle) {
    files['chort-shaders.js'] = shaderBundle.code;
    files['chort-shaders.d.ts'] = PORTABLE_RUNTIME_DTS;
  }

  const size = width && height ? `${width} × ${height} px` : 'not known (no authored px size and no measurement)';
  const brief = doc.brief?.trim();
  const tokensDesc = shadcn ? 'shadcn/ui Tailwind v4 `:root` + `@theme inline` tokens' : tailwind ? 'a Tailwind `@theme` block' : 'CSS custom properties';
  const md = [
    `# Handoff: ${root.name}`,
    '',
    `Frozen from \`${input.fileId}\` at revision ${input.rev} (${input.exportedAt}). Root node \`${root.id}\`, size ${size}.`,
    '',
    '## What is here',
    `- \`board.jsx\`: the design as JSX with ${tailwind ? 'Tailwind classes' : 'inline styles'} and node ids. This is the source of truth.`,
    ...(files['tokens.css'] ? [`- \`tokens.css\`: the design tokens as ${tokensDesc}; \`board.jsx\` refers to them with \`var()\`.`] : []),
    ...(shaderBundle ? [`- \`chort-shaders.js\` (+ \`chort-shaders.d.ts\`): MIT-licensed, zero-dependency WebGL2 runtime tree-shaken for the ${shaderBundle.summary.count} shader(s) on this board (${shaderBundle.summary.flattenedPasses} GPU pass${shaderBundle.summary.flattenedPasses === 1 ? '' : 'es'}${shaderBundle.summary.savedPasses > 0 ? `, flattened from ${shaderBundle.summary.originalPasses}` : ''}).`] : []),
    ...(assets.length ? ['- `assets/`: every image and video the design uses, named as `board.jsx` references them.'] : []),
    ...(files['screenshot.png'] ? ['- `screenshot.png`: how the design rendered, at 1x.'] : []),
    '- `manifest.json`: nodes, notes, tokens, fonts, assets and warnings as data.',
    ...(brief ? ['', '## File brief', brief] : []),
    '',
    '## Notes from the designer',
    'Treat each note as a requirement for the node it names.',
    ...(systemPage?.note ? [`- Page "${systemPage.name}" (system rules): ${indent(systemPage.note)}`] : []),
    ...(page?.note ? [`- Page "${page.name}": ${indent(page.note)}`] : []),
    ...notes.map(item => `- ${item.name} (\`${item.id}\`): ${indent(item.note)}`),
    ...(!systemPage?.note && !page?.note && !notes.length ? ['- None.'] : []),
    '',
    '## Fonts to load',
    ...(fonts.size ? [...fonts.values()].map(font => `- ${font.family}: weights ${font.weights.join(', ')}; styles ${font.styles.join(', ')}${font.source ? ` (source: ${font.source})` : ' (source unknown)'}`) : ['- None declared.']),
    '',
    '## Port rules',
    `- Build from \`board.jsx\`${files['tokens.css'] ? ' and `tokens.css`' : ''}. Take every size, color, spacing and type value from ${files['tokens.css'] ? 'them' : 'it'}, never from the screenshot.`,
    ...(shadcn ? SHADCN_PORT_RULES : []),
    ...(shaderBundle ? ['- Mount live shaders by importing `{ mountShaders }` from `./chort-shaders.js` and calling `mountShaders()` on mount (e.g. `useEffect(() => mountShaders(), [])` in React). Tokens (`var(--…)`) and `prefers-reduced-motion` update automatically.'] : []),
    ...(assets.length ? ['- Use the files in `assets/` as they are; do not swap, crop or regenerate them.'] : []),
    '- Add no content, control or state that is not in this bundle or in the notes. When something is missing, ask.',
    `- When done, screenshot the build at ${width && height ? `${width} × ${height} px` : 'the root size'} (or run \`compare_url({nodeId: "${root.id}", url})\`), save it next to \`screenshot.png\`, and list every difference in spacing, type, color and assets before reporting done.`,
    ...(warnings.length ? ['', '## Warnings', ...warnings.map(item => `- ${item}`)] : []),
    '',
  ].join('\n');
  const manifest = {
    schema: 1, file: input.file, fileId: input.fileId, rev: input.rev, exportedAt: input.exportedAt,
    ...(input.format && input.format !== 'inline-styles' ? { format: input.format } : {}),
    ...(brief ? { brief } : {}),
    page: page ? { id: page.id, name: page.name, ...(page.note ? { note: page.note } : {}) } : undefined,
    ...(systemPage?.note ? { systemNote: systemPage.note } : {}),
    root: { id: root.id, name: root.name, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) },
    nodes, notes, tokens: doc.tokens, themes: doc.themes, fonts: [...fonts.values()], assets, ...(shaderBundle ? { shaders: shaderBundle.summary } : {}), warnings,
  };
  files['manifest.json'] = `${JSON.stringify(manifest, null, 2)}\n`;
  files['HANDOFF.md'] = md;
  return { files, warnings, notes: notes.length + (page?.note ? 1 : 0) + (systemPage?.note ? 1 : 0), assets: assets.length };
}

export async function buildBatchHandoff(input: BatchHandoffInput) {
  const { doc } = input;
  const byParent = buildByParent(doc);
  const assetCache = new Map<string, Uint8Array | undefined>();
  const fontCache = new Map<string, string | undefined>();
  const files: Record<string, string | Uint8Array> = {};
  const sharedFonts = new Map<string, HandoffFont>();
  const sharedAssets = new Map<string, { path: string; bytes: number; usedBy: string[] }>();
  const batchShaders = input.boards.flatMap(item => collectSubtreeShaders(doc, item.nodeId).map(s => s.shader));
  const batchShaderBundle = batchShaders.length ? buildPortableRuntime(batchShaders) : undefined;
  if (batchShaderBundle) {
    files['chort-shaders.js'] = batchShaderBundle.code;
    files['chort-shaders.d.ts'] = PORTABLE_RUNTIME_DTS;
  }
  const allWarnings: string[] = [];
  const usedDirs = new Set<string>();
  const pageNotes = new Map<string, { name: string; note: string }>();
  const systemPage = Object.values(doc.pages).find(item => item.name.trim().toLowerCase() === 'system' && item.note);

  const shadcn = input.format === 'shadcn';
  const tailwind = input.format === 'tailwind' || shadcn;
  const tokensCss = formatTokensCss(doc, input.format);
  if (tokensCss) files['tokens.css'] = tokensCss;

  const boards: {
    dir: string; id: string; name: string; page?: { id: string; name: string };
    width?: number; height?: number; notes: number; assets: number; warnings: string[];
    nodeNotes: { id: string; name: string; note: string }[];
  }[] = [];

  for (const item of input.boards) {
    const inspected = await inspectBoard(doc, byParent, item.nodeId, item.measured, item.screenshot, input.readAsset, input.fontSource, assetCache, fontCache);
    const { root, page, width, height, notes, nodes, fonts, assets, assetBytes, warnings } = inspected;
    const base = slug(root.name);
    let dirName = base, suffix = 2;
    while (usedDirs.has(dirName)) dirName = `${base}-${suffix++}`;
    usedDirs.add(dirName);
    const dir = `boards/${dirName}`;

    files[`${dir}/board.jsx`] = `${item.jsx}\n`;
    if (typeof item.screenshot !== 'string') files[`${dir}/screenshot.png`] = item.screenshot;
    for (const [path, bytes] of assetBytes) files[path] = bytes;
    for (const asset of assets) {
      const existing = sharedAssets.get(asset.path);
      if (existing) { for (const uid of asset.usedBy) if (!existing.usedBy.includes(uid)) existing.usedBy.push(uid); }
      else sharedAssets.set(asset.path, { path: asset.path, bytes: asset.bytes, usedBy: [...asset.usedBy] });
    }
    for (const font of fonts.values()) {
      const merged = sharedFonts.get(font.family) ?? { family: font.family, weights: [], styles: [], ...(font.source ? { source: font.source } : {}) };
      for (const w of font.weights) if (!merged.weights.includes(w)) merged.weights.push(w);
      for (const s of font.styles) if (!merged.styles.includes(s)) merged.styles.push(s);
      merged.weights.sort();
      sharedFonts.set(font.family, merged);
    }
    if (page?.note && page.id !== systemPage?.id && !pageNotes.has(page.id)) pageNotes.set(page.id, { name: page.name, note: page.note });
    for (const w of warnings) {
      const labeled = `${root.name} (${root.id}): ${w}`;
      if (!allWarnings.includes(labeled)) allWarnings.push(labeled);
    }

    const boardManifest = {
      schema: 1, file: input.file, fileId: input.fileId, rev: input.rev, exportedAt: input.exportedAt,
      ...(input.format && input.format !== 'inline-styles' ? { format: input.format } : {}),
      page: page ? { id: page.id, name: page.name, ...(page.note ? { note: page.note } : {}) } : undefined,
      root: { id: root.id, name: root.name, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) },
      nodes, notes, fonts: [...fonts.values()], assets, warnings,
    };
    files[`${dir}/manifest.json`] = `${JSON.stringify(boardManifest, null, 2)}\n`;
    boards.push({
      dir, id: root.id, name: root.name,
      ...(page ? { page: { id: page.id, name: page.name } } : {}),
      ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }),
      notes: notes.length, assets: assets.length, warnings, nodeNotes: notes,
    });
  }

  const brief = doc.brief?.trim();
  const tokensDesc = shadcn ? 'shadcn/ui Tailwind v4 `:root` + `@theme inline` tokens' : tailwind ? 'a Tailwind `@theme` block' : 'CSS custom properties';
  const noteLines: string[] = [
    ...(systemPage?.note ? [`- Page "${systemPage.name}" (system rules): ${indent(systemPage.note)}`] : []),
    ...[...pageNotes.values()].map(item => `- Page "${item.name}": ${indent(item.note)}`),
    ...boards.flatMap(board => board.nodeNotes.map(item => `- ${board.name} → ${item.name} (\`${item.id}\`): ${indent(item.note)}`)),
  ];
  const md = [
    `# Handoff: ${input.file} (${boards.length} ${boards.length === 1 ? 'board' : 'boards'})`,
    '',
    `Frozen from \`${input.fileId}\` at revision ${input.rev} (${input.exportedAt}).`,
    '',
    '## What is here',
    `- \`boards/<slug>/board.jsx\`: each board as pretty-printed JSX with ${tailwind ? 'Tailwind classes' : 'inline styles'}, node ids, and component/layer comments. This is the source of truth.`,
    '- `boards/<slug>/screenshot.png`: how each board rendered, at 1x.',
    '- `boards/<slug>/manifest.json`: per-board nodes, component links, notes, fonts, assets and warnings.',
    ...(files['tokens.css'] ? [`- \`tokens.css\`: shared design tokens for all boards as ${tokensDesc}; every \`board.jsx\` refers to them with \`var()\`.`] : []),
    ...(batchShaderBundle ? [`- \`chort-shaders.js\` (+ \`chort-shaders.d.ts\`): MIT-licensed, zero-dependency WebGL2 runtime tree-shaken for the ${batchShaderBundle.summary.count} shader(s) across these boards (${batchShaderBundle.summary.flattenedPasses} GPU pass${batchShaderBundle.summary.flattenedPasses === 1 ? '' : 'es'}${batchShaderBundle.summary.savedPasses > 0 ? `, flattened from ${batchShaderBundle.summary.originalPasses}` : ''}).`] : []),
    ...(sharedAssets.size ? ['- `assets/`: deduplicated images and videos at the bundle root, matching every `assets/...` path in `boards/*/board.jsx`.'] : []),
    '- `manifest.json`: root index of boards, shared tokens, fonts, assets and warnings.',
    '',
    '## Boards',
    '| Board | Folder | Node ID | Size | Notes | Assets |',
    '| --- | --- | --- | --- | ---: | ---: |',
    ...boards.map(board => `| ${board.name.replace(/\|/g, '\\|')} | \`${board.dir}/\` | \`${board.id}\` | ${board.width && board.height ? `${board.width} × ${board.height}` : 'auto'} | ${board.notes} | ${board.assets} |`),
    ...(brief ? ['', '## File brief', brief] : []),
    '',
    '## Notes from the designer',
    'Treat each note as a requirement for the node it names.',
    ...(noteLines.length ? noteLines : ['- None.']),
    '',
    '## Fonts to load',
    ...(sharedFonts.size ? [...sharedFonts.values()].map(font => `- ${font.family}: weights ${font.weights.join(', ')}; styles ${font.styles.join(', ')}${font.source ? ` (source: ${font.source})` : ' (source unknown)'}`) : ['- None declared.']),
    '',
    '## Port rules',
    `- Build from each \`boards/<slug>/board.jsx\`${files['tokens.css'] ? ' and the shared `tokens.css`' : ''}. Take every size, color, spacing and type value from them, never from the screenshots.`,
    ...(shadcn ? SHADCN_PORT_RULES : []),
    ...(batchShaderBundle ? ['- Mount live shaders by importing `{ mountShaders }` from `../../chort-shaders.js` (at the bundle root) and calling `mountShaders()` on mount (e.g. `useEffect(() => mountShaders(), [])` in React). Tokens (`var(--…)`) and `prefers-reduced-motion` update automatically.'] : []),
    ...(sharedAssets.size ? ['- Use the files in `assets/` as they are; do not swap, crop or regenerate them.'] : []),
    '- Add no content, control or state that is not in this bundle or in the notes. When something is missing, ask.',
    '- When done with each board, screenshot the build at the board’s root size (or run `compare_url({nodeId, url})`), compare against `boards/<slug>/screenshot.png`, and list every difference in spacing, type, color and assets before reporting done.',
    ...(allWarnings.length ? ['', '## Warnings', ...allWarnings.map(item => `- ${item}`)] : []),
    '',
  ].join('\n');

  const boardSummaries = boards.map(({ nodeNotes: _n, ...rest }) => rest);
  const rootManifest = {
    schema: 1, batch: true, file: input.file, fileId: input.fileId, rev: input.rev, exportedAt: input.exportedAt,
    ...(input.format && input.format !== 'inline-styles' ? { format: input.format } : {}),
    ...(brief ? { brief } : {}),
    ...(systemPage?.note ? { systemNote: systemPage.note } : {}),
    tokens: doc.tokens, themes: doc.themes, fonts: [...sharedFonts.values()], assets: [...sharedAssets.values()],
    ...(batchShaderBundle ? { shaders: batchShaderBundle.summary } : {}),
    boards: boardSummaries, warnings: allWarnings,
  };
  files['manifest.json'] = `${JSON.stringify(rootManifest, null, 2)}\n`;
  files['HANDOFF.md'] = md;
  return {
    files, warnings: allWarnings, boards: boardSummaries,
    notes: noteLines.length, assets: sharedAssets.size,
  };
}
