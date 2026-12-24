import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import type { Doc, Node, Style } from '../../shared/types.ts';

export type NodeRef = { id: string; name: string; type: string };
export type NodeChange = { id: string; name: string; fields: string[] };
export type DocDiff = {
  summary: string;
  added: NodeRef[];
  removed: NodeRef[];
  changed: NodeChange[];
  tokens: { added: string[]; updated: string[]; removed: string[] };
  themes: { added: string[]; updated: string[]; removed: string[] };
  pages: { added: string[]; updated: string[]; removed: string[] };
  briefChanged: boolean;
};

export type PixelDiffResult = {
  diffPixels: number;
  totalPixels: number;
  diffPct: number;
  width: number;
  height: number;
  diffPng: Uint8Array;
};

const own = (o: object, key: string) => Object.hasOwn(o, key);
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function diffStyleProps(before: Style[], after: Style[]): string[] {
  const prev = new Map<string, string>();
  const next = new Map<string, string>();
  for (const [k, v] of before) prev.set(k, v);
  for (const [k, v] of after) next.set(k, v);
  const changed: string[] = [];
  for (const key of new Set([...prev.keys(), ...next.keys()])) {
    if (prev.get(key) !== next.get(key)) changed.push(key);
  }
  return changed;
}

function diffNodeFields(before: Node, after: Node): string[] {
  const fields: string[] = [];
  if (before.name !== after.name) fields.push('name');
  if (before.type !== after.type) fields.push('type');
  if (before.tag !== after.tag) fields.push('tag');
  if (before.parent !== after.parent || before.order !== after.order) fields.push('moved');
  if (before.text !== after.text) fields.push('text');
  if (before.svg !== after.svg) fields.push('svg');
  if (before.src !== after.src || before.alt !== after.alt || before.depthSrc !== after.depthSrc) fields.push('src');
  if (before.inputType !== after.inputType || before.placeholder !== after.placeholder) fields.push('input');
  if (!sameJson(before.video, after.video)) fields.push('video');
  if (!sameJson(before.shader, after.shader)) fields.push('shader');
  if (!sameJson(before.motion, after.motion)) fields.push('motion');
  const styleProps = diffStyleProps(before.styles, after.styles);
  if (styleProps.length) {
    const shown = styleProps.slice(0, 6).join(', ');
    fields.push(`styles: ${shown}${styleProps.length > 6 ? `, +${styleProps.length - 6} more` : ''}`);
  } else if (!sameJson(before.styles, after.styles)) {
    fields.push('styles');
  }
  if (!sameJson(before.off ?? [], after.off ?? [])) fields.push('off');
  if (before.note !== after.note) fields.push('note');
  if (before.theme !== after.theme) fields.push('theme');
  if (Boolean(before.locked) !== Boolean(after.locked)) fields.push('locked');
  if (before.component !== after.component || before.source !== after.source || !sameJson(before.over ?? [], after.over ?? [])) fields.push('component');
  if (before.state !== after.state || !sameJson(before.states ?? {}, after.states ?? {})) fields.push('state');
  if (!sameJson(before.exports ?? [], after.exports ?? [])) fields.push('exports');
  return fields;
}

const listNames = (items: string[], max = 3) =>
  items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} +${items.length - max}`;

export function summarizeDocDiff(before: Doc, after: Doc): DocDiff {
  const added: NodeRef[] = [];
  const removed: NodeRef[] = [];
  const changed: NodeChange[] = [];

  for (const id of Object.keys(after.nodes).sort()) {
    const node = after.nodes[id];
    if (!own(before.nodes, id)) {
      added.push({ id, name: node.name, type: node.type });
    } else {
      const fields = diffNodeFields(before.nodes[id], node);
      if (fields.length) changed.push({ id, name: node.name, fields });
    }
  }
  for (const id of Object.keys(before.nodes).sort()) {
    if (!own(after.nodes, id)) {
      const node = before.nodes[id];
      removed.push({ id, name: node.name, type: node.type });
    }
  }

  const tokens = { added: [] as string[], updated: [] as string[], removed: [] as string[] };
  for (const name of Object.keys(after.tokens).sort()) {
    if (!own(before.tokens, name)) tokens.added.push(name);
    else if (before.tokens[name] !== after.tokens[name] || !sameJson(before.tokenMeta[name] ?? {}, after.tokenMeta[name] ?? {})) tokens.updated.push(name);
  }
  for (const name of Object.keys(before.tokens).sort()) {
    if (!own(after.tokens, name)) tokens.removed.push(name);
  }

  const oldThemes = before.themes ?? {}, newThemes = after.themes ?? {};
  const themes = {
    added: Object.keys(newThemes).filter(name => !own(oldThemes, name)).sort(),
    updated: Object.keys(newThemes).filter(name => own(oldThemes, name) && !sameJson(oldThemes[name], newThemes[name])).sort(),
    removed: Object.keys(oldThemes).filter(name => !own(newThemes, name)).sort(),
  };

  const pages = { added: [] as string[], updated: [] as string[], removed: [] as string[] };
  for (const id of Object.keys(after.pages).sort()) {
    const page = after.pages[id];
    if (!own(before.pages, id)) pages.added.push(page.name);
    else if (!sameJson(before.pages[id], page)) pages.updated.push(page.name);
  }
  for (const id of Object.keys(before.pages).sort()) {
    if (!own(after.pages, id)) pages.removed.push(before.pages[id].name);
  }

  const briefChanged = (before.brief ?? '') !== (after.brief ?? '');

  const parts: string[] = [];
  if (added.length) parts.push(`${added.length} added (${listNames(added.map(n => n.name))})`);
  if (removed.length) parts.push(`${removed.length} removed (${listNames(removed.map(n => n.name))})`);

  const styled = changed.filter(c => c.fields.some(f => f === 'styles' || f.startsWith('styles:')));
  const texted = changed.filter(c => c.fields.includes('text'));
  const other = changed.filter(c => c.fields.some(f => f !== 'text' && f !== 'styles' && !f.startsWith('styles:')));
  if (styled.length) parts.push(`${styled.length} style${styled.length === 1 ? '' : 's'} changed (${listNames(styled.map(c => c.name))})`);
  if (texted.length) parts.push(`${texted.length} text edited (${listNames(texted.map(c => c.name))})`);
  if (other.length) parts.push(`${other.length} node${other.length === 1 ? '' : 's'} updated (${listNames(other.map(c => c.name))})`);

  if (tokens.added.length) parts.push(`${tokens.added.length} token${tokens.added.length === 1 ? '' : 's'} added (${listNames(tokens.added)})`);
  if (tokens.updated.length) parts.push(`${tokens.updated.length} token${tokens.updated.length === 1 ? '' : 's'} updated (${listNames(tokens.updated)})`);
  if (tokens.removed.length) parts.push(`${tokens.removed.length} token${tokens.removed.length === 1 ? '' : 's'} removed (${listNames(tokens.removed)})`);

  if (pages.added.length) parts.push(`${pages.added.length} page${pages.added.length === 1 ? '' : 's'} added (${listNames(pages.added)})`);
  if (pages.updated.length) parts.push(`${pages.updated.length} page${pages.updated.length === 1 ? '' : 's'} updated (${listNames(pages.updated)})`);
  if (pages.removed.length) parts.push(`${pages.removed.length} page${pages.removed.length === 1 ? '' : 's'} removed (${listNames(pages.removed)})`);

  for (const [action, names] of Object.entries(themes)) {
    if (names.length) parts.push(`${names.length} theme${names.length === 1 ? '' : 's'} ${action} (${listNames(names)})`);
  }
  if (briefChanged) parts.push('brief updated');

  return {
    summary: parts.length ? parts.join(', ') : 'No changes',
    added,
    removed,
    changed,
    tokens,
    themes,
    pages,
    briefChanged,
  };
}

function padRgba(png: PNG, width: number, height: number): Uint8Array {
  if (png.width === width && png.height === height) return png.data;
  const out = new Uint8Array(width * height * 4);
  const rowBytes = png.width * 4;
  for (let y = 0; y < png.height; y++) {
    out.set(png.data.subarray(y * rowBytes, (y + 1) * rowBytes), y * width * 4);
  }
  return out;
}

export function pixelDiffPng(
  beforePng: Uint8Array,
  afterPng: Uint8Array,
  options: { threshold?: number; includeAA?: boolean } = {},
): PixelDiffResult {
  const before = PNG.sync.read(Buffer.from(beforePng.buffer, beforePng.byteOffset, beforePng.byteLength));
  const after = PNG.sync.read(Buffer.from(afterPng.buffer, afterPng.byteOffset, afterPng.byteLength));
  const width = Math.max(before.width, after.width);
  const height = Math.max(before.height, after.height);
  const a = padRgba(before, width, height);
  const b = padRgba(after, width, height);
  const diff = new PNG({ width, height });
  const diffPixels = pixelmatch(a, b, diff.data, width, height, {
    threshold: options.threshold ?? 0.1,
    includeAA: options.includeAA ?? false,
  });
  const totalPixels = width * height;
  const diffPct = totalPixels > 0 ? (diffPixels / totalPixels) * 100 : 0;
  return {
    diffPixels,
    totalPixels,
    diffPct,
    width,
    height,
    diffPng: new Uint8Array(PNG.sync.write(diff)),
  };
}
