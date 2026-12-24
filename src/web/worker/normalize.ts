import DOMPurify from 'dompurify';
import type { NewNode } from '../../shared/ops.ts';
import type { Normalized, NormalizeTarget } from '../../shared/worker.ts';
import { parseShader } from '../../shared/shader.ts';

const INLINE = new Set(['span', 'b', 'strong', 'i', 'em', 'u', 's', 'br']);
const DENIED = new Set(['animation', 'animation-name', 'animation-duration', 'animation-delay', 'animation-direction', 'animation-fill-mode', 'animation-iteration-count', 'animation-play-state', 'animation-timing-function', 'transition', 'transition-property', 'transition-duration', 'transition-delay', 'transition-timing-function', 'cursor', 'pointer-events']);
const DISALLOWED_TAGS = ['script', 'style', 'iframe', 'object', 'embed', 'table', 'foreignObject'];

function parts(input: string, separator: string): string[] {
  const result: string[] = [];
  let quote = '', depth = 0, escape = false, start = 0;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (escape) { escape = false; continue; }
    if (c === '\\') { escape = true; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if ('([{'.includes(c)) { depth++; continue; }
    if (')]}'.includes(c)) { depth = Math.max(0, depth - 1); continue; }
    if (c === separator && depth === 0) { result.push(input.slice(start, i)); start = i + 1; }
  }
  result.push(input.slice(start));
  return result;
}

const CSS_URL = /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s'"]+))\s*\)/gi;

export function safeCssValue(value: string, allowFragment = false, allowDataImage = false): boolean {
  let badEscape = false;
  const decoded = value.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) => {
    const code = parseInt(hex, 16);
    if (!Number.isFinite(code) || code > 0x10FFFF) { badEscape = true; return ''; }
    return String.fromCodePoint(code);
  }).replace(/\\([^\n])/g, '$1');
  if (badEscape || /(?:expression|image-set|image|src|paint)\s*\(|@import|javascript\s*:/i.test(decoded)) return false;
  const urls = [...decoded.matchAll(CSS_URL)];
  if ((decoded.match(/url\s*\(/gi)?.length ?? 0) !== urls.length) return false;
  return urls.every((m) => {
    const url = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (allowFragment && /^#[\w-]+$/.test(url)) return true;
    if (allowDataImage && /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon|ico|icon)(?:;[^,]*)?,/i.test(url)) return true;
    if (!/^(?:\/?assets\/)[\w./%-]+$/.test(url) || /%2e/i.test(url)) return false;
    try {
      const resolved = decodeURIComponent(url);
      return !resolved.includes('..') && !/%2e/i.test(resolved) && !resolved.includes('\\');
    } catch { return false; }
  });
}

export function splitStyles(raw: string, allowFragment = false, allowDataImage = false): { styles: [string, string][]; ignored: string[] } {
  const styles: [string, string][] = [], ignored: string[] = [];
  for (const declaration of parts(raw, ';')) {
    const colon = parts(declaration, ':');
    if (colon.length < 2) continue;
    const name = colon.shift()!.trim().toLowerCase();
    const value = colon.join(':').trim();
    if (!name || !value) continue;
    const checkValue = value.replace(/\s*!important\s*$/i, '').trim();
    if (DENIED.has(name) || name.startsWith('animation-') || name.startsWith('transition-') || (name === 'position' && /^(fixed|sticky)$/i.test(checkValue)) || !safeCssValue(checkValue, allowFragment, allowDataImage) || !CSS.supports(name, checkValue)) { ignored.push(name); continue; }
    styles.push([name, value]);
  }
  return { styles, ignored };
}

function stripUnsafeStyles(root: Element): void {
  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith('on') || name === 'class' || name === 'srcdoc' || name === 'href' || name === 'xlink:href') element.removeAttribute(attribute.name);
      if (name === 'style') {
        const { styles } = splitStyles(attribute.value);
        element.setAttribute('style', styles.map(([property, value]) => `${property}:${value}`).join(';'));
      }
    }
  }
}

export function safeInline(html: string): string {
  const clean = DOMPurify.sanitize(html, { ALLOWED_TAGS: [...INLINE], ALLOWED_ATTR: ['style'], KEEP_CONTENT: true });
  const template = document.createElement('template');
  template.innerHTML = clean;
  for (const child of Array.from(template.content.querySelectorAll('*'))) stripUnsafeStyles(child);
  return template.innerHTML;
}

export function safeSvg(svg: string): string {
  const clean = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['foreignObject', 'script', 'style', 'image', 'a'], FORBID_ATTR: ['onload', 'onclick', 'href', 'xlink:href'] });
  const template = document.createElement('template');
  template.innerHTML = clean;
  for (const element of Array.from(template.content.querySelectorAll('*'))) {
    for (const attribute of Array.from(element.attributes)) {
      const value = attribute.value;
      if (attribute.name === 'style') { element.setAttribute('style', splitStyles(value, true).styles.map(([property, css]) => `${property}:${css}`).join(';')); continue; }
      if (/url\s*\(/i.test(value) && !/^url\(#[\w-]+\)$/.test(value)) element.removeAttribute(attribute.name);
      if (/^javascript:/i.test(value)) element.removeAttribute(attribute.name);
    }
  }
  return template.innerHTML;
}

export function normalize(html: string, target: NormalizeTarget): Normalized {
  const warnings: string[] = [], ignoredStyles: Record<string, string[]> = {};
  for (const tag of DISALLOWED_TAGS) if (new RegExp(`<\\s*${tag}\\b`, 'i').test(html)) warnings.push(`${tag} removed`);
  if (/\sclass\s*=/i.test(html)) warnings.push('class removed');
  if (/\son\w+\s*=/i.test(html)) warnings.push('event attribute removed');
  const clean = DOMPurify.sanitize(html, { ADD_TAGS: ['x-clone', 'x-paper-clone'], ADD_ATTR: ['layer-name', 'node-id'], FORBID_TAGS: DISALLOWED_TAGS, FORBID_CONTENTS: DISALLOWED_TAGS, FORBID_ATTR: ['class', 'srcdoc'] });
  const template = document.createElement('template');
  template.innerHTML = clean;
  let counter = 0;
  const addStyles = (element: Element, key: string) => {
    const parsed = splitStyles(element.getAttribute('style') ?? '', false, true);
    if (parsed.ignored.length) ignoredStyles[key] = parsed.ignored;
    return parsed.styles;
  };
  const convert = (element: Element): NewNode | null => {
    const tag = element.tagName.toLowerCase();
    const key = element.getAttribute('id') || `input-${++counter}`;
    const styles = addStyles(element, key);
    // Unnamed layers: a text is named by its words, a container by its kind (its joined descendant text reads as noise).
    const named = element.getAttribute('layer-name') || element.getAttribute('data-name'), name = named || element.textContent?.trim().slice(0, 40) || tag;
    const id = target.mode === 'replace' ? element.getAttribute('id') || undefined : undefined;
    if (tag === 'x-clone' || tag === 'x-paper-clone') {
      const source = element.getAttribute('node-id');
      if (!source) { warnings.push('clone without node-id removed'); return null; }
      return { id: source, type: 'frame', name, tag: 'x-clone', styles };
    }
    if (tag === 'svg') {
      const svg = element.cloneNode(true) as Element;
      svg.removeAttribute('style');
      svg.removeAttribute('data-name');
      return { id, type: 'svg', name: named || 'SVG', tag, svg: safeSvg(svg.outerHTML), styles };
    }
    if (tag === 'img' || tag === 'video') {
      // poster, controls and <track> are dropped: the canvas shows the first frame and the flags cover playback.
      const src = (tag === 'video' ? element.getAttribute('src') || element.querySelector('source[src]')?.getAttribute('src') : element.getAttribute('src')) ?? '';
      const validSrc = tag === 'img'
        ? /^(?:https?:\/\/|\.?\.?\/|assets\/|\/assets\/|data:image\/)/i.test(src) && !/^\/\//.test(src)
        : /^(?:https?:\/\/|\.?\.?\/|assets\/|\/assets\/)/i.test(src) && !/^\/\//.test(src);
      for (const axis of ['width', 'height']) {
        const size = element.getAttribute(axis);
        if (size && /^\d+$/.test(size) && !styles.some(([key]) => key === axis)) styles.push([axis, `${size}px`]);
      }
      if (!validSrc) {
        warnings.push(`${tag === 'img' ? 'image' : 'video'} source removed: ${src.slice(0, 80)}`);
        if (!styles.some(([key]) => key === 'width' || key === 'height')) return null;
      } else if (!src.startsWith('assets/') && !src.startsWith('/assets/') && !/^data:image\//i.test(src)) warnings.push(`asset unresolved: ${src.slice(0, 80)}`);
      const shaderAttr = element.getAttribute('data-shader');
      const shader = shaderAttr === null ? null : parseShader(shaderAttr);
      if (shaderAttr !== null && !shader) warnings.push(`shader removed: ${shaderAttr.slice(0, 80)}`);
      if (tag === 'img') return { id, type: 'image', name: named || 'Image', tag, ...(validSrc ? { src } : {}), styles, ...(element.hasAttribute('alt') ? { alt: element.getAttribute('alt') ?? '' } : {}), ...(shader ? { shader } : {}) };
      const video = Object.fromEntries((['loop', 'muted', 'autoplay'] as const).filter(flag => element.hasAttribute(flag)).map(flag => [flag, true]));
      return { id, type: 'video', name: named || 'Video', tag, ...(validSrc ? { src } : {}), styles, ...(Object.keys(video).length ? { video } : {}), ...(shader ? { shader } : {}) };
    }
    if (tag === 'input') return { id, type: 'text', name: named || 'Input', tag, styles, inputType: element.getAttribute('type') || 'text', ...(element.hasAttribute('placeholder') ? { placeholder: element.getAttribute('placeholder') ?? '' } : {}) };
    const layoutItems = /^(?:inline-)?(?:flex|grid)$/.test((element as HTMLElement).style.display);
    const hasBlock = layoutItems || Array.from(element.children).some(child => !INLINE.has(child.tagName.toLowerCase()) || child.hasAttribute('layer-name') || child.hasAttribute('data-name'));
    // An element with nothing in it is a shape (dot, divider, spacer), not a text: it falls through to an empty frame.
    const shaderAttr = element.getAttribute('data-shader');
    const shader = shaderAttr === null ? null : parseShader(shaderAttr);
    if (shaderAttr !== null && !shader) warnings.push(`shader removed: ${shaderAttr.slice(0, 80)}`);
    if (!hasBlock && !shader && (element.childNodes.length || !styles.length)) return { id, type: 'text', name, tag, text: safeInline(element.innerHTML), styles };
    const children = convertChildren(element, layoutItems);
    return { id, type: 'frame', name: named || 'Frame', tag, styles, children, ...(shader ? { shader } : {}) };
  };
  const convertChildren = (parent: Element | DocumentFragment, inlineItems = false): NewNode[] => {
    const result: NewNode[] = [];
    let inline = '';
    const flush = () => { if (inline.trim()) result.push({ type: 'text', name: inline.replace(/<[^>]+>/g, '').trim().slice(0, 40) || 'Text', text: safeInline(inline), styles: [] }); inline = ''; };
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) { inline += (child.textContent ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); continue; }
      if (!(child instanceof Element)) continue;
      if (INLINE.has(child.tagName.toLowerCase()) && !inlineItems && !child.hasAttribute('layer-name') && !child.hasAttribute('data-name')) { inline += child.outerHTML; continue; }
      flush();
      const converted = convert(child);
      if (converted) result.push(converted);
    }
    flush();
    return result;
  };
  const nodes = convertChildren(template.content);
  return { nodes, ignoredStyles, warnings };
}
