import { ASSET_PATH } from '../../shared/config.ts';
import { isSystemFontFamily } from '../../shared/font-family.ts';
import type { Renderer } from '../render/apply.ts';
import { safeCssValue } from '../worker/normalize.ts';

const CSS_URL = /url\("([^"]*)"\)/gi;
const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'defs', 'clipPath', 'linearGradient', 'radialGradient', 'stop']);
const SVG_ATTRIBUTES = new Set([
  'viewBox', 'preserveAspectRatio', 'width', 'height', 'transform', 'd', 'points', 'pathLength',
  'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'rx', 'ry', 'r', 'fx', 'fy', 'fr',
  'fill', 'fill-rule', 'fill-opacity', 'color', 'opacity', 'stroke', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit', 'stroke-opacity',
  'clip-path', 'clip-rule', 'clipPathUnits', 'vector-effect', 'gradientUnits', 'gradientTransform',
  'spreadMethod', 'offset', 'stop-color', 'stop-opacity',
]);
const HEAD = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Draft board</title>
<style>body{margin:0;position:relative;width:fit-content}*{user-select:text!important}</style>
</head><body>`;

// Decode as an image, never as a document. A fresh PNG freezes animations and drops metadata.
async function imageData(path: string): Promise<string> {
  const response = await fetch(path, { mode: 'same-origin', redirect: 'error' });
  if (!response.ok || !/^image\/(png|jpeg|webp|gif|x-icon|svg\+xml)$/.test(response.headers.get('content-type') ?? '')) throw Error();
  const image = new Image();
  image.src = URL.createObjectURL(await response.blob());
  try {
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    const data = canvas.toDataURL();
    if (!data.startsWith('data:image/png;base64,')) throw Error();
    return data;
  } finally { URL.revokeObjectURL(image.src); }
}

export async function standaloneHtml(renderer: Renderer, file: string, id: string): Promise<{ html: string; fonts: string[]; note?: string }> {
  const root = renderer.element(id);
  if (!root?.isConnected || !renderer.hosts.has(id) || renderer.doc.pages[renderer.doc.nodes[id].parent]?.archive)
    throw Error('Select one Draft board to export HTML.');
  const prefix = `/files/${encodeURIComponent(file)}/assets/`;
  const fonts = new Set<string>(), unsupported = new Set<string>();
  const images = new Map<string, Promise<string>>();
  const pending: Promise<void>[] = [];
  const asset = (src: string, name: string) => {
    const path = src.startsWith(location.origin + '/') ? src.slice(location.origin.length) : src;
    const key = path.startsWith(prefix) ? 'assets/' + path.slice(prefix.length) : path.replace(/^\//, '');
    if (!ASSET_PATH.test(key)) {
      unsupported.add(`${name} (unsupported image)`);
      return Promise.resolve('');
    }
    if (!images.has(key)) images.set(key, imageData(prefix + key.slice('assets/'.length)));
    return images.get(key)!.catch(() => { unsupported.add(`${name} (unreadable image)`); return ''; });
  };

  // Snapshot every shader canvas under this board at 1x before walking the DOM.
  const shaderCanvases = new Map<HTMLCanvasElement, string>();
  const shadedNodes: { el: HTMLElement; canvas: HTMLCanvasElement }[] = [];
  for (const el of [root, ...root.querySelectorAll<HTMLElement>('[data-node-id]')]) {
    const nodeId = el.dataset.nodeId;
    const node = nodeId && renderer.element(nodeId) === el ? renderer.doc.nodes[nodeId] : undefined;
    if (!node?.shader || node.type === 'video') continue;
    const canvas = el.querySelector<HTMLCanvasElement>(':scope > canvas[aria-hidden="true"]');
    if (canvas) shadedNodes.push({ el, canvas });
  }
  if (shadedNodes.length) {
    await Promise.all([...root.querySelectorAll<HTMLImageElement>('img[data-shader-source]')].map(img => img.decode().catch(() => {})));
    renderer.drawShaders(1, id);
    try {
      for (const { canvas } of shadedNodes) {
        if (!canvas.width || !canvas.height) { shaderCanvases.set(canvas, ''); continue; }
        let data = '';
        try { data = canvas.toDataURL('image/png'); } catch { data = ''; }
        shaderCanvases.set(canvas, data.startsWith('data:image/png;base64,') ? data : 'error');
      }
    } finally {
      renderer.drawShaders(0, id);
    }
  }

  // Only keep IDs needed for local gradient and clip references, with anonymous names.
  const fragments = new Map<string, string>();
  for (const def of root.querySelectorAll('svg :is(clipPath,linearGradient,radialGradient)[id]')) {
    if (fragments.has(def.id)) throw Error('HTML export requires unique SVG gradient and clip IDs.');
    fragments.set(def.id, `v${fragments.size}`);
  }
  const output = document.implementation.createHTMLDocument();
  let stillShaders = 0;
  function copy(el: HTMLElement | SVGElement, owner: string): HTMLElement | SVGElement | null {
    if (el instanceof HTMLImageElement && el.dataset.shaderSource === 'true') return null;
    if (el instanceof HTMLCanvasElement && shaderCanvases.has(el)) {
      const data = shaderCanvases.get(el)!;
      if (!data) return null;
      if (data === 'error') { unsupported.add(`${owner} (shader)`); return null; }
      const img = output.createElement('img');
      img.setAttribute('alt', '');
      img.setAttribute('aria-hidden', 'true');
      img.setAttribute('src', data);
      img.style.cssText = el.style.cssText;
      return img;
    }
    const nodeId = el.dataset.nodeId;
    const node = nodeId && renderer.element(nodeId) === el ? renderer.doc.nodes[nodeId] : undefined;
    const name = node && /[\\/]/.test(node.name) ? node.type : node?.name ?? owner;
    if (node?.type === 'video') {
      unsupported.add(`${name} (video)`);
      return output.createElement('div');
    }
    const tag = el.localName;
    const svg = el instanceof SVGElement;
    const allowed = svg ? SVG_TAGS.has(tag) : /^(div|img|span|b|strong|i|em|u|s|br)$/.test(tag);
    if (!allowed) {
      unsupported.add(`${name} (${tag})`);
      return output.createElement('div');
    }
    if (node?.shader) stillShaders++;
    const dest = svg ? output.createElementNS('http://www.w3.org/2000/svg', tag) : output.createElement(tag);
    const computed = getComputedStyle(el);
    if (svg) {
      if (tag === 'svg') dest.style.display = computed.display; // shadow layout rules
      for (const attr of el.attributes) {
        if (attr.name === 'id' && fragments.has(attr.value)) dest.id = fragments.get(attr.value)!;
        if (!SVG_ATTRIBUTES.has(attr.name)) continue;
        const ref = /^url\(#([\w-]+)\)$/.exec(attr.value);
        if (ref && fragments.has(ref[1])) dest.setAttribute(attr.name, `url(#${fragments.get(ref[1])})`);
        else if (/^[\w.,%()+#\s-]+$/.test(attr.value) && !/(url|var)\s*\(/i.test(attr.value)) dest.setAttribute(attr.name, attr.value);
        else unsupported.add(`${name} (SVG ${attr.name})`);
      }
    }
    if (node?.type === 'svg' && !el.querySelector('svg > *')) unsupported.add(`${name} (empty SVG)`);
    if (node?.type === 'image') {
      if (node.shader) {
        const srcImg = el.querySelector<HTMLImageElement>(':scope > img[data-shader-source]');
        if (!node.src || !ASSET_PATH.test(node.src)) unsupported.add(`${name} (unsupported image)`);
        else if (!srcImg?.naturalWidth) unsupported.add(`${name} (unreadable image)`);
      } else {
        pending.push(asset(el.getAttribute('src') ?? '', name).then(data => dest.setAttribute('src', data)));
        // The renderer defaults alt to a layer name, which can be an import path.
        dest.setAttribute('alt', '');
      }
    }
    if (node?.styles.some(([, value]) => !safeCssValue(value, node.type === 'svg'))) unsupported.add(`${name} (unsafe CSS)`);
    for (const property of el.style) {
      if (property.startsWith('--') || property === 'user-select') continue;
      // A shorthand containing var() exposes empty longhands until computed.
      const raw = el.style.getPropertyValue(property);
      const value = !raw || /var\(/i.test(raw) ? computed.getPropertyValue(property) : raw;
      const urls = [...value.matchAll(CSS_URL)];
      // CSSOM serializes URLs as url("…"). Reject other resource forms and path-like strings.
      if (property === 'content' || /(?:url|image-set|src)\s*\(|\\|:\/\/|data:|file:|["'][^"']*\//i.test(value.replace(CSS_URL, ''))) {
        unsupported.add(`${name} (${property})`);
        continue;
      }
      const priority = el.style.getPropertyPriority(property);
      if (!urls.length) dest.style.setProperty(property, value, priority);
      else pending.push(Promise.all(urls.map(([, src]) =>
        src.startsWith('#') && fragments.has(src.slice(1)) ? '#' + fragments.get(src.slice(1)) : asset(src, name)
      )).then(data => {
        let i = 0;
        dest.style.setProperty(property, value.replace(CSS_URL, () => `url("${data[i++]}")`), priority);
      }));
    }
    for (const child of el.childNodes) {
      if (child instanceof SVGElement && ['title', 'desc', 'metadata'].includes(child.localName)) continue;
      if (child instanceof HTMLElement || child instanceof SVGElement) {
        const copied = copy(child, name);
        if (copied) dest.append(copied);
      } else if (!svg && child.nodeType === Node.TEXT_NODE) {
        dest.append(child.textContent ?? '');
        for (const face of computed.fontFamily.match(/"[^"]+"|[^,"]+/g) ?? []) {
          const family = face.trim().replace(/^"|"$/g, '');
          if (family && !isSystemFontFamily(family)) fonts.add(family);
        }
      }
    }
    return dest;
  }
  const board = copy(root, '')!;
  await Promise.all(pending);
  if (unsupported.size) throw Error(`HTML export doesn't support ${[...unsupported].join(', ')}.`);
  const note = stillShaders ? (stillShaders === 1 ? 'Shader exported as a still image.' : 'Shaders exported as still images.') : undefined;
  return { html: `${HEAD}${board.outerHTML}</body></html>`, fonts: [...fonts], ...(note ? { note } : {}) };
}
