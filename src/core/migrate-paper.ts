import { parseCssTokens } from './sync.ts';

export type PaperExportResult = {
  kind: 'json' | 'jsx';
  tokens: Record<string, string>;
  pages: { name: string; html: string }[];
  html: string;
  warnings: string[];
};

const UNITLESS_PROPS = new Set([
  'aspect-ratio', 'column-count', 'fill-opacity', 'flex', 'flex-grow', 'flex-shrink',
  'font-weight', 'grid-column', 'grid-row', 'line-height', 'opacity', 'order', 'orphans',
  'scale', 'stroke-miterlimit', 'stroke-opacity', 'tab-size', 'widows', 'z-index', 'zoom',
]);

const PAPER_ASSET_URL = /url\(\s*(['"]?)((?:paper-asset:[^'")\s]+|paper-gen:\/\/[^'")\s]+))\1\s*\)/gi;
const PAPER_ASSET_BARE = /\b(?:paper-asset:[^\s"'`<>)]+|paper-gen:\/\/[^\s"'`<>)]+)/gi;

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function camelToKebab(name: string): string {
  if (name.startsWith('--')) return name;
  return name.replace(/^(Webkit|Moz|Ms|O)([A-Z])/, (_, p: string, l: string) => `-${p.toLowerCase()}-${l.toLowerCase()}`)
    .replace(/([A-Z])/g, '-$1')
    .toLowerCase();
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function unescapeJsString(raw: string): string {
  if (raw.length < 2) return raw;
  const quote = raw[0];
  const inner = raw.slice(1, -1);
  if (quote === '"') {
    try { return JSON.parse(raw); } catch { /* fall through */ }
  }
  return inner.replace(/\\([\\'"nrt`])/g, (_, ch: string) =>
    ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch,
  );
}

function sanitizeAssetUrls(value: string, warn: (msg: string) => void): string {
  let out = value.replace(PAPER_ASSET_URL, (_m, _q, url: string) => {
    warn(`Replaced Paper asset URL "${url}" with none; re-attach the image via set_image or Paper get_fill_image.`);
    return 'none';
  });
  out = out.replace(PAPER_ASSET_BARE, url => {
    warn(`Replaced Paper asset URL "${url}"; re-attach the image via set_image or Paper get_fill_image.`);
    return '';
  });
  return out;
}

function dropResetBoilerplate(pairs: [string, string][]): [string, string][] {
  const hasAllUnset = pairs.some(([k, v]) => k === 'all' && v.trim() === 'unset');
  if (!hasAllUnset) return pairs;
  let droppedDisplayBlock = false;
  return pairs.filter(([k, v]) => {
    if (k === 'all' && v.trim() === 'unset') return false;
    if (!droppedDisplayBlock && k === 'display' && v.trim() === 'block') {
      droppedDisplayBlock = true;
      return false;
    }
    return true;
  });
}

function parseStyleObjectLiteral(body: string, warn: (msg: string) => void): [string, string][] {
  const pairs: [string, string][] = [];
  let i = 0;
  const skipWs = () => { while (i < body.length && /[\s,]/.test(body[i])) i++; };

  while (i < body.length) {
    skipWs();
    if (i >= body.length) break;

    let key = '';
    if (body[i] === '"' || body[i] === "'") {
      const q = body[i++];
      const start = i;
      while (i < body.length && body[i] !== q) { if (body[i] === '\\') i++; i++; }
      key = unescapeJsString(body.slice(start - 1, i + 1));
      if (body[i] === q) i++;
    } else {
      const start = i;
      while (i < body.length && /[a-zA-Z0-9_$-]/.test(body[i])) i++;
      key = body.slice(start, i);
    }

    while (i < body.length && /\s/.test(body[i])) i++;
    if (body[i] !== ':') {
      while (i < body.length && body[i] !== ',') i++;
      continue;
    }
    i++; // consume ':'
    while (i < body.length && /\s/.test(body[i])) i++;

    let rawVal = '';
    if (body[i] === '"' || body[i] === "'" || body[i] === '`') {
      const q = body[i++];
      const start = i - 1;
      while (i < body.length && body[i] !== q) { if (body[i] === '\\') i++; i++; }
      rawVal = unescapeJsString(body.slice(start, i + 1));
      if (body[i] === q) i++;
    } else {
      const start = i;
      let depth = 0;
      while (i < body.length && (depth > 0 || body[i] !== ',')) {
        if (body[i] === '(' || body[i] === '[' || body[i] === '{') depth++;
        else if (body[i] === ')' || body[i] === ']' || body[i] === '}') depth--;
        i++;
      }
      const token = body.slice(start, i).trim();
      if (/^-?\d+(?:\.\d+)?$/.test(token)) {
        const prop = camelToKebab(key);
        rawVal = token === '0' || UNITLESS_PROPS.has(prop) ? token : `${token}px`;
      } else if (token === 'undefined' || token === 'null') {
        continue;
      } else {
        rawVal = token;
      }
    }

    if (!key) continue;
    const prop = camelToKebab(key);
    const cleanVal = sanitizeAssetUrls(rawVal.trim(), warn);
    if (cleanVal) pairs.push([prop, cleanVal]);
  }
  return dropResetBoilerplate(pairs);
}

function findBalanced(src: string, openPos: number, openCh: string, closeCh: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openPos; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function replaceStyleObjects(input: string, warn: (msg: string) => void): string {
  let out = '';
  let i = 0;
  const marker = /\bstyle\s*=\s*\{\{/g;
  while (i < input.length) {
    marker.lastIndex = i;
    const match = marker.exec(input);
    if (!match) { out += input.slice(i); break; }
    out += input.slice(i, match.index);
    const outerOpen = match.index + match[0].length - 2;
    const outerClose = findBalanced(input, outerOpen, '{', '}');
    if (outerClose < 0) {
      out += input.slice(match.index);
      break;
    }
    const inner = input.slice(outerOpen + 2, outerClose - 1);
    const pairs = parseStyleObjectLiteral(inner, warn);
    if (pairs.length) {
      const css = pairs.map(([k, v]) => `${k}:${v}`).join(';');
      out += `style="${escapeAttr(css)}"`;
    }
    i = outerClose + 1;
  }
  return out;
}

function stripAttrWithBraces(input: string, attrName: string, onFound?: () => void): string {
  let out = '';
  let i = 0;
  const re = new RegExp(`\\s*\\b${attrName}\\s*=\\s*(?:"[^"]*"|'[^']*'|\\{)`, 'g');
  while (i < input.length) {
    re.lastIndex = i;
    const match = re.exec(input);
    if (!match) { out += input.slice(i); break; }
    onFound?.();
    out += input.slice(i, match.index);
    if (match[0].endsWith('{')) {
      const openPos = match.index + match[0].length - 1;
      const closePos = findBalanced(input, openPos, '{', '}');
      if (closePos < 0) { out += input.slice(match.index); break; }
      i = closePos + 1;
    } else {
      i = match.index + match[0].length;
    }
  }
  return out;
}

function parseJsxExport(input: string): PaperExportResult {
  const warningSet = new Set<string>();
  const warn = (msg: string) => warningSet.add(msg);
  const tokens: Record<string, string> = {};

  let source = input;

  // 1. Extract CSS tokens from <style> blocks (both JSX <style>{`...`}</style> and HTML <style>...</style>).
  source = source.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_full, inner: string) => {
    const trimmed = inner.trim();
    const css = trimmed.startsWith('{') && trimmed.endsWith('}')
      ? unescapeJsString(trimmed.slice(1, -1).trim())
      : trimmed;
    const parsed = parseCssTokens(css);
    for (const token of parsed.tokens) tokens[token.name] = token.value;
    const withoutTokenBlocks = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?::root|@theme(?:\s+[a-z-]+)*|\[data-theme[^\]]*\])\s*\{[^}]*\}/gi, '').trim();
    if (withoutTokenBlocks) warn('Stripped non-token <style> rules during JSX import.');
    return '';
  });

  // 2. Also extract any standalone leading :root / @theme / [data-theme] CSS blocks before markup.
  const firstTag = source.indexOf('<');
  if (firstTag > 0) {
    const prefix = source.slice(0, firstTag);
    if (/(?::root|@theme|\[data-theme)/i.test(prefix)) {
      const parsed = parseCssTokens(prefix);
      for (const token of parsed.tokens) tokens[token.name] = token.value;
      const cleanedPrefix = prefix.replace(/(?::root|@theme(?:\s+[a-z-]+)*|\[data-theme[^\]]*\])\s*\{[^}]*\}/gi, '');
      source = cleanedPrefix + source.slice(firstTag);
    }
  }

  // 3. Unwrap React component wrapper (`export default function ...() { return ( ... ); }`).
  const returnMatch = /\breturn\s*\(\s*([\s\S]*)\s*\)\s*;?\s*\}?\s*$/.exec(source);
  if (returnMatch) source = returnMatch[1];

  // 4. Strip JSX comments and fragment wrappers.
  source = source.replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  source = source.replace(/<>/g, '').replace(/<\/>/g, '');

  // 5. Convert JSX style={{ ... }} to inline style="..." and drop Paper reset boilerplate.
  source = replaceStyleObjects(source, warn);

  // Also strip reset boilerplate and Paper asset URLs from existing plain HTML style="..." attributes.
  source = source.replace(/\bstyle="([^"]*)"/gi, (_m, css: string) => {
    const rawPairs = css.split(';')
      .map(s => s.trim())
      .filter(Boolean)
      .map(part => {
        const idx = part.indexOf(':');
        return idx < 0 ? null : [part.slice(0, idx).trim().toLowerCase(), sanitizeAssetUrls(part.slice(idx + 1).trim(), warn)] as [string, string];
      })
      .filter((p): p is [string, string] => p !== null && Boolean(p[0]) && Boolean(p[1]));
    const cleaned = dropResetBoilerplate(rawPairs);
    return cleaned.length ? `style="${escapeAttr(cleaned.map(([k, v]) => `${k}:${v}`).join(';'))}"` : '';
  });

  // 6. Remove className (with warning) and JSX ref callbacks.
  source = stripAttrWithBraces(source, 'className', () => {
    warn('Removed className attributes; convert utility classes to inline styles or tokens if needed.');
  });
  source = stripAttrWithBraces(source, 'ref');

  // 7. Convert self-closing dangerouslySetInnerHTML={{ __html: "..." }} into element inner HTML.
  source = source.replace(
    /<([a-z][a-z0-9-]*)(?=\s)([^>]*?)\sdangerouslySetInnerHTML=\{\{\s*__html\s*:\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')\s*\}\}([^>]*?)\/>/gi,
    (_m, tag: string, before: string, htmlLit: string, after: string) => `<${tag}${before.trimEnd()}${after}>${unescapeJsString(htmlLit)}</${tag}>`,
  );

  // 8. Convert JSX string literal attributes (e.g. id={"n1"}, data-name={"Hero"}, layer-name={"Hero"}, src={"..."}).
  source = source.replace(
    /\b([a-zA-Z][a-zA-Z0-9:-]*)=\{\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')\s*\}/g,
    (_m, attr: string, lit: string) => `${attr}="${escapeAttr(sanitizeAssetUrls(unescapeJsString(lit), warn))}"`,
  );

  // 9. Replace JSX text string expressions `>{"Hello"}<` with `>Hello<`.
  source = source.replace(
    />\s*\{\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')\s*\}\s*</g,
    (_m, lit: string) => `>${escapeText(unescapeJsString(lit))}<`,
  );

  // 10. Catch any remaining paper-asset: or paper-gen:// URLs in attributes/text.
  source = sanitizeAssetUrls(source, warn);

  const html = source.trim();
  const pages = html ? [{ name: 'Imported', html }] : [];
  return { kind: 'jsx', tokens, pages, html, warnings: [...warningSet] };
}

function collectJsonTokens(raw: unknown, out: Record<string, string>, prefix = ''): void {
  if (!raw) return;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isRecord(item) && typeof item.name === 'string' && (typeof item.value === 'string' || typeof item.value === 'number')) {
        const key = item.name.startsWith('--') ? item.name : `--${item.name.replace(/[^a-zA-Z0-9_-]+/g, '-')}`;
        out[key] = String(item.value);
      }
    }
    return;
  }
  if (!isRecord(raw)) return;
  for (const [k, v] of Object.entries(raw)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (typeof v === 'string' || typeof v === 'number') {
      const full = k.startsWith('--') ? k : `--${prefix ? `${prefix}-` : ''}${k}`.replace(/[^a-zA-Z0-9_-]+/g, '-');
      out[full] = String(v);
    } else if (isRecord(v) && typeof v.value === 'string') {
      const full = k.startsWith('--') ? k : `--${prefix ? `${prefix}-` : ''}${k}`.replace(/[^a-zA-Z0-9_-]+/g, '-');
      out[full] = v.value;
    } else if (isRecord(v)) {
      collectJsonTokens(v, out, prefix ? `${prefix}-${k}` : k);
    }
  }
}

function normalizeJsonStyles(raw: unknown, warn: (msg: string) => void): string {
  const pairs: [string, string][] = [];
  if (typeof raw === 'string') {
    for (const part of raw.split(';')) {
      const idx = part.indexOf(':');
      if (idx > 0) {
        const k = camelToKebab(part.slice(0, idx).trim());
        const v = sanitizeAssetUrls(part.slice(idx + 1).trim(), warn);
        if (k && v) pairs.push([k, v]);
      }
    }
  } else if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (Array.isArray(entry) && entry.length >= 2 && typeof entry[0] === 'string' && (typeof entry[1] === 'string' || typeof entry[1] === 'number')) {
        const k = camelToKebab(entry[0]);
        const v = sanitizeAssetUrls(String(entry[1]), warn);
        if (k && v) pairs.push([k, v]);
      }
    }
  } else if (isRecord(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string' || typeof v === 'number') {
        const prop = camelToKebab(k);
        const val = typeof v === 'number' && v !== 0 && !UNITLESS_PROPS.has(prop) ? `${v}px` : String(v);
        const clean = sanitizeAssetUrls(val.trim(), warn);
        if (clean) pairs.push([prop, clean]);
      }
    }
  }
  return dropResetBoilerplate(pairs).map(([k, v]) => `${k}:${v}`).join(';');
}

const FRAME_KINDS = new Set(['frame', 'artboard', 'board', 'group', 'box', 'container', 'div', 'section', 'component', 'instance', 'stack']);
const TEXT_KINDS = new Set(['text', 'paragraph', 'heading', 'label', 'span', 'p']);
const IMAGE_KINDS = new Set(['image', 'img']);

function renderJsonNode(
  node: unknown,
  warn: (msg: string) => void,
  byParent?: Map<string, Record<string, unknown>[]>,
  depth = 0,
): string {
  if (!isRecord(node) || depth > 64) return '';
  const kind = String(node.type ?? node.kind ?? 'frame').toLowerCase();
  const name = typeof node.name === 'string' ? node.name : typeof node.layerName === 'string' ? node.layerName : '';
  const styleCss = normalizeJsonStyles(node.styles ?? node.style ?? node.css, warn);
  const nameAttr = name ? ` data-name="${escapeAttr(name)}"` : '';
  const styleAttr = styleCss ? ` style="${escapeAttr(styleCss)}"` : '';

  const rawChildren: unknown[] = Array.isArray(node.children)
    ? node.children
    : Array.isArray(node.nodes)
      ? node.nodes
      : typeof node.id === 'string' && byParent?.get(node.id)
        ? byParent.get(node.id)!
        : [];
  const childrenHtml = rawChildren.map(child => renderJsonNode(child, warn, byParent, depth + 1)).join('');

  if (IMAGE_KINDS.has(kind)) {
    const rawSrc = typeof node.src === 'string' ? node.src : typeof node.url === 'string' ? node.url : '';
    const src = sanitizeAssetUrls(rawSrc, warn);
    const alt = typeof node.alt === 'string' ? node.alt : name;
    return `<img${nameAttr}${styleAttr} src="${escapeAttr(src)}" alt="${escapeAttr(alt)}" />`;
  }
  if (kind === 'svg') {
    const markup = typeof node.svg === 'string' ? node.svg : typeof node.markup === 'string' ? node.markup : '';
    if (markup.trim().startsWith('<svg')) return `<div${nameAttr}${styleAttr}>${markup}</div>`;
    warn(`Unsupported svg node "${name || 'unnamed'}" without inline <svg> markup; rendered as empty frame.`);
    return `<div${nameAttr}${styleAttr}></div>`;
  }
  if (TEXT_KINDS.has(kind)) {
    const text = typeof node.text === 'string'
      ? node.text
      : typeof node.content === 'string'
        ? node.content
        : typeof node.characters === 'string'
          ? node.characters
          : '';
    return `<div${nameAttr}${styleAttr}>${escapeText(text)}</div>`;
  }
  if (!FRAME_KINDS.has(kind)) {
    warn(`Unsupported node kind "${kind}"${name ? ` on "${name}"` : ''}; rendered as frame.`);
  }
  return `<div${nameAttr}${styleAttr}>${childrenHtml}</div>`;
}

function parseJsonExport(input: string): PaperExportResult {
  const warningSet = new Set<string>();
  const warn = (msg: string) => warningSet.add(msg);
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch (error) {
    return {
      kind: 'json',
      tokens: {},
      pages: [],
      html: '',
      warnings: [`Invalid JSON input: ${error instanceof Error ? error.message : String(error)}`],
    };
  }

  const tokens: Record<string, string> = {};
  const pages: { name: string; html: string }[] = [];

  if (Array.isArray(parsed)) {
    const html = parsed.map(item => renderJsonNode(item, warn)).filter(Boolean).join('\n');
    if (html) pages.push({ name: 'Page 1', html });
  } else if (isRecord(parsed)) {
    collectJsonTokens(parsed.tokens, tokens);
    collectJsonTokens(parsed.variables, tokens);
    if (isRecord(parsed.theme)) {
      collectJsonTokens(parsed.theme.tokens, tokens);
      collectJsonTokens(parsed.theme.variables, tokens);
    }
    if (isRecord(parsed.styles)) collectJsonTokens(parsed.styles.tokens, tokens);

    // Build flat parent->children index when `nodes` is a record keyed by id.
    let byParent: Map<string, Record<string, unknown>[]> | undefined;
    if (isRecord(parsed.nodes)) {
      byParent = new Map();
      for (const item of Object.values(parsed.nodes)) {
        if (!isRecord(item) || typeof item.parent !== 'string') continue;
        const list = byParent.get(item.parent) ?? [];
        list.push(item);
        byParent.set(item.parent, list);
      }
    }

    if (Array.isArray(parsed.pages)) {
      for (let idx = 0; idx < parsed.pages.length; idx++) {
        const page = parsed.pages[idx];
        if (!isRecord(page)) continue;
        const name = typeof page.name === 'string' && page.name.trim() ? page.name.trim() : `Page ${idx + 1}`;
        const roots = Array.isArray(page.children)
          ? page.children
          : Array.isArray(page.nodes)
            ? page.nodes
            : Array.isArray(page.artboards)
              ? page.artboards
              : Array.isArray(page.frames)
                ? page.frames
                : typeof page.id === 'string' && byParent?.get(page.id)
                  ? byParent.get(page.id)!
                  : [];
        const html = roots.map(node => renderJsonNode(node, warn, byParent)).filter(Boolean).join('\n');
        pages.push({ name, html });
      }
    } else if (isRecord(parsed.pages)) {
      for (const [pageId, page] of Object.entries(parsed.pages)) {
        if (!isRecord(page)) continue;
        const name = typeof page.name === 'string' && page.name.trim() ? page.name.trim() : pageId;
        const roots = Array.isArray(page.children)
          ? page.children
          : Array.isArray(page.nodes)
            ? page.nodes
            : byParent?.get(pageId) ?? [];
        const html = roots.map(node => renderJsonNode(node, warn, byParent)).filter(Boolean).join('\n');
        pages.push({ name, html });
      }
    } else if (Array.isArray(parsed.artboards) || Array.isArray(parsed.frames) || Array.isArray(parsed.nodes)) {
      const list = (parsed.artboards ?? parsed.frames ?? parsed.nodes) as unknown[];
      const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : 'Page 1';
      const html = list.map(node => renderJsonNode(node, warn, byParent)).filter(Boolean).join('\n');
      pages.push({ name, html });
    } else if (isRecord(parsed.nodes) && byParent) {
      const roots = Object.values(parsed.nodes).filter(
        n => isRecord(n) && (typeof n.parent !== 'string' || !Object.hasOwn(parsed.nodes as Record<string, unknown>, n.parent)),
      );
      const html = roots.map(node => renderJsonNode(node, warn, byParent)).filter(Boolean).join('\n');
      if (html) pages.push({ name: 'Page 1', html });
    } else if (parsed.type || parsed.kind || parsed.children) {
      const html = renderJsonNode(parsed, warn);
      if (html) pages.push({ name: typeof parsed.name === 'string' ? parsed.name : 'Page 1', html });
    } else if (!Object.keys(tokens).length) {
      warn('No pages, nodes, or tokens found in JSON payload.');
    }
  } else {
    warn('Expected a JSON object or array.');
  }

  return {
    kind: 'json',
    tokens,
    pages,
    html: pages.map(p => p.html).filter(Boolean).join('\n'),
    warnings: [...warningSet],
  };
}

export function parsePaperExport(input: string): PaperExportResult {
  const trimmed = input.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseJsonExport(trimmed);
  }
  return parseJsxExport(input);
}

export const MIGRATE_PAPER_GUIDE = `# Migrating a live Paper file to chort

Use this sequence when connected to both the \`paper\` MCP and \`chort\` MCP:

1. **Inventory the source file** — call Paper \`get_basic_info\` and \`get_tree_summary\` to list pages, artboards, dimensions, and fonts.
2. **Migrate tokens & brief first** — extract any CSS custom properties (from styles or root nodes), write them with chort \`set_tokens\`, and record product/visual rules with \`set_notes\` (passing \`id: "brief"\`).
3. **Create matching pages** — call chort \`create_page\` for each Paper page so artboards land in the same structure.
4. **Port artboards via JSX** — for each artboard, call Paper \`get_jsx\` with \`format: "inline-styles"\` and pass it to chort \`import_paper\` (strips \`all: unset; display: block\` boilerplate and converts JSX styles to HTML), or build manually with \`create_artboard\` and \`write_html\`.
5. **Recover raster images & fills** — whenever \`import_paper\` flags \`paper-asset:\` or \`paper-gen://\` URLs, fetch the image via Paper \`get_fill_image\` (or local asset) and attach it with chort \`set_image\`.
6. **Verify visually** — capture both Paper \`get_screenshot\` and chort \`get_screenshot\`, run a diff check, and close any spacing, typography, or color deltas before marking the board migrated.
`;
