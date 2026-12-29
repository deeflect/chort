import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ASSET_MAX_BYTES, ASSET_FETCH_TIMEOUT, VIDEO_MAX_BYTES } from '../shared/config.ts';
import { isDocumentPath } from '../shared/document-path.ts';
import { assertPublicUrl, pinnedLookup } from './network.ts';

const mimeByExt: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  svg: 'image/svg+xml', ico: 'image/x-icon',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
};
const mimeAliases: Record<string, keyof typeof mimeByExt> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg',
  'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg',
  'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'image/ico': 'ico', 'image/icon': 'ico',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
};
export const isSupportedMediaMime = (mime: string) => Object.hasOwn(mimeAliases, mime.split(';')[0].trim().toLowerCase());

// Early magic-byte prefix check for streaming uploads: true once header matches, false once invalid, null when more bytes are needed.
export function matchesMediaHeader(head: Uint8Array, mime: string): boolean | null {
  const clean = mime.split(';')[0].trim().toLowerCase();
  if (!Object.hasOwn(mimeAliases, clean)) return false;
  const ext = mimeAliases[clean];
  if (ext === 'png') {
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < Math.min(head.length, 8); i++) if (head[i] !== sig[i]) return false;
    return head.length >= 8 ? true : null;
  }
  if (ext === 'jpg') {
    const sig = [255, 216, 255];
    for (let i = 0; i < Math.min(head.length, 3); i++) if (head[i] !== sig[i]) return false;
    return head.length >= 3 ? true : null;
  }
  if (ext === 'gif') {
    if (head.length < 6) return null;
    return /^GIF8[79]a$/.test(String.fromCharCode(...head.subarray(0, 6)));
  }
  if (ext === 'webp') {
    if (head.length >= 4 && String.fromCharCode(...head.subarray(0, 4)) !== 'RIFF') return false;
    if (head.length < 12) return null;
    return String.fromCharCode(...head.subarray(8, 12)) === 'WEBP';
  }
  if (ext === 'ico') {
    if (head.length >= 4 && !(head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0)) return false;
    if (head.length < 22) return null;
    return (head[4] | (head[5] << 8)) >= 1;
  }
  if (ext === 'mp4' || ext === 'mov') {
    if (head.length < 12) return null;
    if (String.fromCharCode(...head.subarray(4, 8)) !== 'ftyp') return false;
    return (String.fromCharCode(...head.subarray(8, 12)) === 'qt  ' ? 'mov' : 'mp4') === ext;
  }
  if (ext === 'webm') {
    if (head.length < 4) return null;
    if (!(head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3)) return false;
    if (String.fromCharCode(...head.subarray(4, Math.min(head.length, 64))).includes('webm')) return true;
    return head.length >= 64 ? false : null;
  }
  // svg
  if (head.includes(0)) return false;
  let i = 0;
  if (head.length >= 1 && head[0] === 0xef) {
    if (head.length < 2) return null;
    if (head[1] !== 0xbb) return false;
    if (head.length < 3) return null;
    if (head[2] !== 0xbf) return false;
    i = 3;
  }
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0a || head[i] === 0x0d)) i++;
  if (i >= head.length) return null;
  if (head[i] !== 0x3c) return false;
  const start = Buffer.from(head.subarray(i, Math.min(head.length, i + 16))).toString('utf8');
  if (/^<(?:svg[\s>/]|!--|\?xml[\s?]|!doctype[\s>])/i.test(start)) return true;
  const lower = start.toLowerCase();
  if (['<svg', '<!--', '<?xml', '<!doctype'].some(p => p.startsWith(lower))) return null;
  return false;
}
const STYLE_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s'"]+))\s*\)/gi;
// Size cap by kind: video files get the larger one; the message names the cap that was hit.
export const assetLimit = (video: boolean) => video ? { max: VIDEO_MAX_BYTES, error: 'Video exceeds 100 MB' } : { max: ASSET_MAX_BYTES, error: 'Image exceeds 10 MB; convert large PNGs to WebP/JPEG or resize before importing' };
type Fetch = typeof fetch;

function pinnedFetch(url: URL, addresses: string[], signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      agent: false,
      ...{ autoSelectFamily: true },
      signal,
      lookup: pinnedLookup(addresses),
    }, response => {
      try {
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) for (const item of value) headers.append(name, item);
          else if (value !== undefined) headers.set(name, value);
        }
        const status = response.statusCode ?? 500;
        resolve(new Response([204, 205, 304].includes(status) ? null : Readable.toWeb(response) as ReadableStream<Uint8Array>, { status, headers }));
      } catch (error) {
        response.destroy();
        reject(error);
      }
    });
    request.on('error', reject);
    request.end();
  });
}

function isSvgBytes(bytes: Uint8Array): boolean {
  if (bytes.length === 0 || bytes.length > ASSET_MAX_BYTES || bytes.includes(0)) return false;
  const text = Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/, '');
  if (/<!entity\b/i.test(text)) return false;
  let head = text.replace(/^(?:\s+|<\?xml\b[^?]*\?>|<!--[\s\S]*?-->)+/i, '');
  if (/^<!doctype\s+svg\b[^>\[]*>/i.test(head)) head = head.replace(/^<!doctype\s+svg\b[^>\[]*>/i, '').replace(/^(?:\s+|<!--[\s\S]*?-->)+/, '');
  if (!/^<svg(?:\s|>|\/)/i.test(head)) return false;
  return /<\/svg\s*>/i.test(head) || /^<svg\b[^>]*\/>/i.test(head);
}

const isXmlChar = (cp: number) => cp === 0x9 || cp === 0xA || cp === 0xD || (cp >= 0x20 && cp <= 0xD7FF) || (cp >= 0xE000 && cp <= 0xFFFD) || (cp >= 0x10000 && cp <= 0x10FFFF);

const CHAR_REF = /&#(?:x([0-9a-f]+)|(\d+));?/gi;
const charRefCodePoint = (hex?: string, dec?: string) => hex ? parseInt(hex, 16) : parseInt(dec!, 10);

// A high surrogate written as a reference, then any reference: `&#xD83D;&#xDE00;` is how some exporters write one emoji.
const SURROGATE_PAIR_REF = /&#(?:x0*(d[89ab][0-9a-f]{2})|0*(5529[6-9]|55[3-9]\d\d|56[0-2]\d\d|563[01]\d));?&#(?:x([0-9a-f]+)|(\d+));?/gi;

// A reference to a character XML forbids (`&#0;`, a lone surrogate such as `&#xD83D;`) is dropped from element text; valid ones stay as written.
// A surrogate pair written as two references becomes one reference to the character it names first, so the emoji is kept.
const dropForbiddenRefs = (text: string) => text
  .replace(SURROGATE_PAIR_REF, (ref, hh?: string, hd?: string, lh?: string, ld?: string) => {
    const hi = charRefCodePoint(hh, hd), lo = charRefCodePoint(lh, ld);
    return lo >= 0xDC00 && lo <= 0xDFFF ? `&#x${(0x10000 + (hi - 0xD800) * 0x400 + (lo - 0xDC00)).toString(16).toUpperCase()};` : ref;
  })
  .replace(CHAR_REF, (ref, hex?: string, dec?: string) => isXmlChar(charRefCodePoint(hex, dec)) ? ref : '');

// Numeric character references, with or without ';' as a browser reads them, until none are left (`&#38;#117;` → `u`).
// Each pass peels one link of a `&#38;#38;…` chain, so a long chain is refused after a few passes instead of costing one pass per link.
function decodeCharRefs(text: string): string {
  for (let pass = 0; pass < 4; pass++) {
    const next = text.replace(CHAR_REF, (_, hex?: string, dec?: string) => {
      const cp = charRefCodePoint(hex, dec);
      return isXmlChar(cp) ? String.fromCodePoint(cp) : '';
    });
    if (next === text) return text;
    text = next;
  }
  if (/&#(?:x[0-9a-f]|\d)/i.test(text)) throw new Error('Unsupported image or video');
  return text;
}

function sanitizeSvgCss(css: string): string {
  // CDATA markers, character references, comments and escapes are removed first so `@imp<![CDATA[]]>ort`, `&#64;import`, `@\69 mport` or `u\72 l(` cannot hide from the rules below; no '<' may end the style element.
  return decodeCharRefs(css.replace(/<!\[CDATA\[|\]\]>/g, ''))
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) => {
      const cp = parseInt(hex, 16);
      return isXmlChar(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/[\\<]/g, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, 'none')
    .replace(/(?:javascript|vbscript)\s*:/gi, '')
    .replace(/(?:behavior|-moz-binding)\s*:[^;]*;?/gi, '')
    .replace(STYLE_URL, (full, q1?: string, q2?: string, q3?: string) => {
      const target = (q1 ?? q2 ?? q3 ?? '').trim();
      return /^#[\w-]+$/.test(target) ? full : 'none';
    })
    // `]]>` is not allowed in XML text; an escaped one (`]]]]><![CDATA[>`) or a decoded one is kept as text.
    .replace(/\]\]>/g, ']]&gt;')
    // Text that was inside CDATA, or a decoded `\26` or `&#38;`, may hold a bare '&', which is not well-formed XML.
    // Numeric references were all decoded above, so one left now (`\26#117;`) is text, not a reference.
    .replace(/&(?![a-z][\w.-]*;)/gi, '&amp;');
}

const FORBIDDEN_SVG_TAGS = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'applet', 'base', 'meta', 'link', 'handler', 'listener']);
const FORBIDDEN_SVG_TAG_RE = /<(?:[\w-]+:)?(?:script|foreignObject|iframe|object|embed|applet|base|meta|link|handler|listener)\b/i;
const XML_NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n' };

function decodeXmlEntities(value: string): string {
  return value.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|([a-zA-Z]+));?/gi, (full, hex?: string, dec?: string, named?: string) => {
    if (hex || dec) {
      const code = parseInt((hex ?? dec)!, hex ? 16 : 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return XML_NAMED_ENTITIES[named!.toLowerCase()] ?? full;
  });
}

function isDangerousAnimation(rawAttrs: string): boolean {
  for (const match of rawAttrs.matchAll(/([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    if (match[1].toLowerCase() !== 'attributename') continue;
    const raw = match[2] ?? match[3] ?? match[4] ?? '';
    const normalized = decodeXmlEntities(raw).replace(/[\x00-\x1f]/g, '').trim();
    if (/(?:^|:)(?:href|src|action|formaction)$|^on/i.test(normalized)) return true;
  }
  return false;
}

function sanitizeSvgTag(tag: string, rawAttrs: string, close: string): string {
  if (!rawAttrs) return `<${tag}${close}>`;
  let attrs = '';
  for (const match of rawAttrs.matchAll(/([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = match[1], lower = name.toLowerCase();
    const val = match[2] ?? match[3] ?? match[4];
    // Checks run on the decoded value, so `&#117;rl(` and `&#106;avascript:` are seen as the parser will see them.
    const plain = val === undefined ? undefined : decodeCharRefs(val);
    if (/^on[\w-]*$/.test(lower)) continue;
    if (lower === 'style' && val !== undefined) { attrs += ` style="${sanitizeSvgCss(val).replace(/"/g, '&quot;')}"`; continue; }
    // The value is written out as the author wrote it, so `&#0;` would leave the SVG unparseable.
    if (val !== undefined && [...val.matchAll(CHAR_REF)].some(m => !isXmlChar(charRefCodePoint(m[1], m[2])))) continue;
    if (['href', 'xlink:href', 'src', 'action', 'formaction'].includes(lower)) {
      const trimmed = (plain ?? '').trim();
      const safeRef = /^#[\w-]+$/.test(trimmed) || /^data:image\/(?:png|jpeg|jpg|webp|gif|x-icon|vnd\.microsoft\.icon|ico|icon);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed);
      if (!safeRef) continue;
    } else if (plain !== undefined && /url\s*\(/i.test(plain)) {
      const urls = [...plain.matchAll(STYLE_URL)];
      if (!urls.length || !urls.every(m => /^#[\w-]+$/.test((m[1] ?? m[2] ?? m[3] ?? '').trim()))) continue;
    }
    attrs += val === undefined ? ` ${name}` : ` ${name}="${val.replace(/"/g, '&quot;')}"`;
  }
  return `<${tag}${attrs}${close}>`;
}

export function sanitizeSvgBytes(bytes: Uint8Array): Uint8Array {
  let svg = Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/, '');
  if (/<!entity\b/i.test(svg) || /<!doctype\b[^>\[]*\[/i.test(svg)) throw new Error('Unsupported image or video');
  // Single linear pass: strip non-xml PIs, doctypes, comments, forbidden elements, dangerous animate/set, and sanitize style + attrs.
  const lastClose = new Map<string, number>();
  for (const m of svg.matchAll(/<\/(?:[\w-]+:)?([a-zA-Z][\w-]*)\s*>/g)) lastClose.set(m[1].toLowerCase(), m.index);
  let out = '', pos = 0;
  let skipTag: string | null = null, skipDepth = 0;
  let inStyle = false, styleStart = 0;
  while (pos < svg.length) {
    const lt = svg.indexOf('<', pos);
    if (lt < 0) { if (!skipTag && !inStyle) out += dropForbiddenRefs(svg.slice(pos)); break; }
    if (!skipTag && !inStyle && lt > pos) out += dropForbiddenRefs(svg.slice(pos, lt));
    if (svg.startsWith('<!--', lt)) {
      const end = svg.indexOf('-->', lt + 4);
      pos = end < 0 ? svg.length : end + 3;
      continue;
    }
    if (!inStyle && svg.startsWith('<![CDATA[', lt)) {
      const end = svg.indexOf(']]>', lt + 9);
      if (end < 0) throw new Error('Unsupported image or video');
      const body = svg.slice(lt + 9, end);
      if (skipTag) {
        if (new RegExp(`<\\/(?:[\\w-]+:)?${skipTag}[\\s/>]`, 'i').test(body)) throw new Error('Unsupported image or video');
        pos = end + 3;
        continue;
      }
      if (body.includes('<')) throw new Error('Unsupported image or video');
      const cleaned = [...body].filter(ch => isXmlChar(ch.codePointAt(0)!)).join('');
      if (cleaned.includes(']]>')) throw new Error('Unsupported image or video');
      out += `<![CDATA[${cleaned}]]>`;
      pos = end + 3;
      continue;
    }
    if (svg[lt + 1] === '?') {
      const end = svg.indexOf('?>', lt + 2);
      if (end < 0) throw new Error('Unsupported image or video');
      const token = svg.slice(lt, end + 2);
      // An HTML parser ends `<?…` at the first '>', so a declaration holding one (`<?xml a="?" ><img onerror=x>?>`) would let the rest through as markup.
      if (!skipTag && !inStyle && /^<\?xml(?:\s|\?>)/i.test(token) && token.indexOf('>') === token.length - 1) out += token;
      pos = end + 2;
      continue;
    }
    const gt = svg.indexOf('>', lt + 1);
    if (gt < 0) { if (!skipTag && !inStyle) out += svg.slice(lt); break; }
    const nextLt = svg.indexOf('<', lt + 1);
    if (nextLt >= 0 && nextLt < gt) {
      // A bare '<' is not well-formed XML, and inside a quoted value it would pass the tag before it through unsanitized.
      if (!skipTag && !inStyle) throw new Error('Unsupported image or video');
      pos = nextLt;
      continue;
    }
    const raw = svg.slice(lt, gt + 1);
    pos = gt + 1;
    if (/^<!doctype\b/i.test(raw)) continue;
    const closeMatch = /^<\/(?:[\w-]+:)?([a-zA-Z][\w-]*)\s*>$/.exec(raw);
    if (closeMatch) {
      const lower = closeMatch[1].toLowerCase();
      if (skipTag) {
        if (lower === skipTag && --skipDepth === 0) { skipTag = null; out += ' '; }
        continue;
      }
      if (inStyle) {
        if (lower === 'style') {
          const css = svg.slice(styleStart, lt);
          out += sanitizeSvgCss(css) + raw;
          inStyle = false;
          // A `</style>` inside an open CDATA section ends the style here; the rest of that section is dropped, not left as broken text.
          if (css.lastIndexOf('<![CDATA[') > css.lastIndexOf(']]>')) {
            const end = svg.indexOf(']]>', pos);
            pos = end < 0 ? svg.length : end + 3;
          }
        }
        continue;
      }
      // Every matched `</style>` is consumed above, so this one has no open tag in the output.
      if (lower === 'style') continue;
      if (FORBIDDEN_SVG_TAGS.has(lower)) { out += ' '; continue; }
      out += raw;
      continue;
    }
    const openMatch = /^<((?:[\w-]+:)?([a-zA-Z][\w-]*))((?:\s+[^<>]*?)?)(\s*\/?)>$/.exec(raw);
    // A tag the pattern rejects (`<g/onload=x>`) is never well-formed XML but HTML parsers read it as attributes, so drop it.
    if (!openMatch) continue;
    const [, fullTag, localName, rawAttrs = '', selfClose] = openMatch;
    const lower = localName.toLowerCase();
    const isSelfClosing = selfClose.trim() === '/';
    if (skipTag) {
      if (lower === skipTag && !isSelfClosing) skipDepth++;
      continue;
    }
    if (inStyle) continue;
    // A '>' inside a quoted value splits the tag here, leaving an unclosed quote.
    if (!/^(?:[^"']|"[^"]*"|'[^']*')*$/.test(rawAttrs)) throw new Error('Unsupported image or video');
    const dangerousAnim = (lower === 'animate' || lower === 'set') && isDangerousAnimation(rawAttrs);
    if (FORBIDDEN_SVG_TAGS.has(lower) || dangerousAnim) {
      if (!isSelfClosing && (lastClose.get(lower) ?? -1) >= pos) { skipTag = lower; skipDepth = 1; }
      else out += ' ';
      continue;
    }
    if (lower === 'style' && !isSelfClosing && (lastClose.get('style') ?? -1) >= pos) {
      out += sanitizeSvgTag(fullTag, rawAttrs, selfClose);
      inStyle = true;
      styleStart = pos;
      continue;
    }
    out += sanitizeSvgTag(fullTag, rawAttrs, selfClose);
  }
  if (inStyle) out += sanitizeSvgCss(svg.slice(styleStart));
  if (FORBIDDEN_SVG_TAG_RE.test(out)) throw new Error('Unsupported image or video');
  svg = out.replace(/<svg\b([^>]*)>/i, (full, attrs: string) => /\bxmlns\s*=/i.test(attrs) ? full : `<svg xmlns="http://www.w3.org/2000/svg"${attrs}>`);
  const cleaned = Buffer.from(svg, 'utf8');
  if (!isSvgBytes(cleaned)) throw new Error('Unsupported image or video');
  return cleaned;
}

function decodeDataImage(src: string): { bytes: Uint8Array; mime: string } {
  const comma = src.indexOf(',');
  if (comma < 0) throw new Error('Invalid data image URL');
  const parts = src.slice(5, comma).split(';');
  const mime = parts[0].trim().toLowerCase();
  if (!mime.startsWith('image/') || !Object.hasOwn(mimeAliases, mime)) throw new Error('Unsupported image content type');
  const base64 = parts.slice(1).some(part => part.trim().toLowerCase() === 'base64');
  const payload = src.slice(comma + 1);
  let bytes: Uint8Array;
  if (base64) {
    const unescaped = payload.includes('%')
      ? payload.replace(/(?:%[0-9a-fA-F]{2})+/g, m => { try { return decodeURIComponent(m); } catch { return m; } })
      : payload;
    const clean = unescaped.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) throw new Error('Invalid data image URL');
    if (Math.floor(clean.length * 3 / 4) > ASSET_MAX_BYTES) throw new Error('Image exceeds 10 MB');
    bytes = Buffer.from(clean, 'base64');
  } else {
    if (payload.length > ASSET_MAX_BYTES * 3) throw new Error('Image exceeds 10 MB');
    // Percent escapes are bytes, and unescaped text is UTF-8.
    const decoded = Buffer.from(payload, 'utf8');
    const hex = '0123456789abcdef';
    let end = 0;
    for (let i = 0; i < decoded.length; i++) {
      if (decoded[i] === 0x25 && i + 2 < decoded.length) {
        const high = hex.indexOf(String.fromCharCode(decoded[i + 1]).toLowerCase());
        const low = hex.indexOf(String.fromCharCode(decoded[i + 2]).toLowerCase());
        if (high >= 0 && low >= 0) {
          decoded[end++] = high * 16 + low;
          i += 2;
          continue;
        }
      }
      decoded[end++] = decoded[i];
    }
    bytes = decoded.subarray(0, end);
  }
  if (bytes.length > ASSET_MAX_BYTES) throw new Error('Image exceeds 10 MB');
  return { bytes, mime };
}

export async function ingestStyleUrls(value: string, ingest: (url: string) => Promise<{ url: string }>, options?: { dataOnly?: boolean }): Promise<string> {
  const matches = [...value.matchAll(STYLE_URL)];
  if (!matches.length) return value;
  let out = '', last = 0;
  for (const match of matches) {
    const start = match.index!, raw = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    out += value.slice(last, start);
    if (!raw || raw.startsWith('assets/') || raw.startsWith('#') || raw.startsWith('var(') || (options?.dataOnly && !/^data:image\//i.test(raw))) {
      out += match[0];
    } else {
      const ingested = await ingest(raw);
      out += `url(${ingested.url})`;
    }
    last = start + match[0].length;
  }
  return out + value.slice(last);
}

function imageType(bytes: Uint8Array): keyof typeof mimeByExt | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).every((byte, i) => byte === [137, 80, 78, 71, 13, 10, 26, 10][i])) return 'png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'webp';
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(String.fromCharCode(...bytes.subarray(0, 6)))) return 'gif';
  if (bytes.length >= 22 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) {
    const count = bytes[4] | (bytes[5] << 8);
    if (count >= 1 && bytes.length >= 6 + count * 16) return 'ico';
  }
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp') return String.fromCharCode(...bytes.subarray(8, 12)) === 'qt  ' ? 'mov' : 'mp4';
  // EBML is shared with Matroska; the DocType string near the start tells webm apart.
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3 && String.fromCharCode(...bytes.subarray(4, 64)).includes('webm')) return 'webm';
  if (isSvgBytes(bytes)) return 'svg';
  return null;
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function createAssets({ root, fetch: request, resolveHost }: { root: string; fetch?: Fetch; resolveHost?: (host: string) => Promise<string[]> }) {
  const workspace = resolve(root);
  const realWorkspace = realpath(workspace);
  async function fileDirectory(fileDir: string) {
    const dir = await realpath(fileDir);
    if (!inside(await realWorkspace, dir) || !isDocumentPath(dir)) throw new Error('File is outside the workspace');
    return dir;
  }
  const claims = new Map<string, number>();
  const bumpClaim = (path: string) => {
    const next = (claims.get(path) ?? 0) + 1;
    claims.delete(path);
    claims.set(path, next);
    if (claims.size > 2048) claims.delete(claims.keys().next().value!);
    return next;
  };
  const canDelete = (path: string, claim?: number) => claim !== undefined && claims.get(path) === claim;
  type IngestResult = { hash: string; path: string; mime: string; url: string; created?: boolean; claim?: number };
  async function ingestBytes(bytes: Uint8Array, fileDir: string, mime?: string): Promise<IngestResult> {
    const ext = imageType(bytes);
    const cleanMime = mime?.split(';')[0].trim().toLowerCase();
    if (!ext || (cleanMime && mimeAliases[cleanMime] !== ext)) throw new Error('Unsupported image or video');
    const limit = assetLimit(mimeByExt[ext].startsWith('video/'));
    if (bytes.length > limit.max) throw new Error(limit.error);
    if (ext === 'svg') {
      bytes = sanitizeSvgBytes(bytes);
      if (bytes.length > limit.max) throw new Error(limit.error);
    }
    const dir = join(await fileDirectory(fileDir), 'assets');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const path = join(dir, `${hash}.${ext}`);
    await mkdir(dir, { recursive: true });
    if (await realpath(dir) !== dir) throw new Error('Asset directory is a symlink');
    try {
      if (await realpath(path) === path && (await stat(path)).isFile()) {
        bumpClaim(path);
        return { hash, path, mime: mimeByExt[ext], url: `assets/${hash}.${ext}`, created: false };
      }
    } catch { /* file does not exist yet */ }
    const temp = join(dir, `.${randomUUID()}.tmp`);
    let created = false;
    try {
      await writeFile(temp, bytes, { flag: 'wx' });
      try {
        await link(temp, path);
        created = true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') {
          if (await realpath(path) !== path || !(await stat(path)).isFile()) throw new Error('Asset path is unsafe');
        } else if (code === 'EXDEV' || code === 'EPERM' || code === 'ENOSYS' || code === 'ENOTSUP' || code === 'EOPNOTSUPP') {
          try {
            await writeFile(path, bytes, { flag: 'wx' });
            created = true;
          } catch (wxErr) {
            if ((wxErr as NodeJS.ErrnoException).code !== 'EEXIST') throw wxErr;
            if (await realpath(path) !== path || !(await stat(path)).isFile()) throw new Error('Asset path is unsafe');
          }
        } else {
          throw error;
        }
      }
    } finally { await rm(temp, { force: true }); }
    const claim = bumpClaim(path);
    return { hash, path, mime: mimeByExt[ext], url: `assets/${hash}.${ext}`, created, ...(created && { claim }) };
  }
  async function ingest(src: string, fileDir: string, signal?: AbortSignal, allowedLocalOrigin?: string): Promise<IngestResult> {
    if (/^data:/i.test(src)) {
      const { bytes, mime } = decodeDataImage(src);
      return ingestBytes(bytes, fileDir, mime);
    }
    if (/^https?:\/\//i.test(src)) {
      let url = new URL(src);
      const deadline = AbortSignal.timeout(ASSET_FETCH_TIMEOUT);
      const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
      for (let redirects = 0; redirects <= 5; redirects++) {
        const addresses = await assertPublicUrl(url, allowedLocalOrigin, resolveHost);
        const response = request ? await request(url, { redirect: 'manual', signal: combined }) : await pinnedFetch(url, addresses, combined);
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          await response.body?.cancel();
          if (!location) throw new Error('Image redirect has no location');
          url = new URL(location, url);
          continue;
        }
        if (!response.ok) { await response.body?.cancel(); throw new Error(`Image fetch failed: ${response.status}`); }
        const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        if (!mime || !Object.hasOwn(mimeAliases, mime)) { await response.body?.cancel(); throw new Error('Unsupported image content type'); }
        const limit = assetLimit(mime.startsWith('video/'));
        if (Number(response.headers.get('content-length')) > limit.max) { await response.body?.cancel(); throw new Error(limit.error); }
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Image response has no body');
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > limit.max) throw new Error(limit.error);
            chunks.push(value);
          }
        } finally { await reader.cancel().catch(() => {}); }
        return ingestBytes(Buffer.concat(chunks), fileDir, mime);
      }
      throw new Error('Too many image redirects');
    }
    let localSrc = src;
    if (/^file:/i.test(src)) {
      try { localSrc = fileURLToPath(src); }
      catch { throw new Error(`Unsupported image source "${src}"; use a file path inside the chort workspace (${workspace}), a data:image/... URL, or a public https:// URL`); }
    } else if (src.startsWith('~/')) {
      localSrc = join(homedir(), src.slice(2));
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !isAbsolute(src)) {
      throw new Error(`Unsupported image source "${src}"; use a file path inside the chort workspace (${workspace}), a data:image/... URL, or a public https:// URL`);
    }
    const ws = await realWorkspace;
    const dir = await fileDirectory(fileDir);
    const looksWebRootRelative = localSrc.startsWith('/') && !localSrc.startsWith(`${ws}${sep}`) && !localSrc.startsWith(`${workspace}${sep}`);
    const missing = () => new Error(
      `Image "${src}" not found${looksWebRootRelative ? '; root-relative web paths do not resolve in chort' : ''}. Use a file path inside the chort workspace (${workspace}), a data:image/... URL, or a public https:// URL`,
    );
    let source: string;
    try {
      if (isAbsolute(localSrc)) {
        source = await realpath(localSrc);
      } else {
        try { source = await realpath(resolve(dir, localSrc)); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          source = await realpath(resolve(ws, localSrc));
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw missing();
      throw error;
    }
    if (!inside(ws, source)) throw new Error(`Image is outside the chort workspace (${workspace}); copy it into the workspace or pass a data:image/... URL or public https:// URL`);
    const head = new Uint8Array(64);
    const handle = await open(source);
    try { await handle.read(head, 0, 64, 0); } finally { await handle.close(); }
    const limit = assetLimit(!!mimeByExt[imageType(head) ?? '']?.startsWith('video/'));
    if ((await stat(source)).size > limit.max) throw new Error(limit.error);
    return ingestBytes(await readFile(source), dir);
  }
  async function resolveAsset(fileDir: string, hash: string, ext?: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid asset hash');
    const dir = join(await fileDirectory(fileDir), 'assets');
    if (ext !== undefined) {
      if (!Object.hasOwn(mimeByExt, ext)) throw new Error('Asset not found');
      const path = join(dir, `${hash}.${ext}`);
      try {
        const actual = await realpath(path);
        if (actual === path) return { path: actual, mime: mimeByExt[ext] };
      } catch { /* not found with this extension */ }
      throw new Error('Asset not found');
    }
    for (const candidate of Object.keys(mimeByExt)) {
      const path = join(dir, `${hash}.${candidate}`);
      try {
        const actual = await realpath(path);
        if (actual === path) return { path: actual, mime: mimeByExt[candidate] };
      } catch { /* try the next supported format */ }
    }
    throw new Error('Asset not found');
  }
  // The file's `.cache/exports`, refused when the file, `.cache` or `exports` leads outside through a link.
  async function exportsDir(fileDir: string) {
    const cache = join(await fileDirectory(fileDir), '.cache');
    try { if ((await lstat(cache)).isSymbolicLink()) throw Error('Unsafe export path'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const folder = join(cache, 'exports');
    await mkdir(folder, { recursive: true });
    if (await realpath(folder) !== folder) throw Error('Unsafe export path');
    return folder;
  }
  return { ingest, ingestBytes, resolve: resolveAsset, exportsDir, canDelete };
}
