import type { launchBrowser } from './browser.ts';
import { assertPublicUrl, localOrigin } from '../network.ts';
import { startSnapshotProxy } from './snapshot-proxy.ts';

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser['newPage']>>;

export const SNAPSHOT_LIMIT = 3000;
export type Snapshot = { html: string; title: string; width: number; height: number; warnings: string[] };

async function withVettedPage<T>(browser: Browser, url: string, width: number, viewportHeight: number, fn: (page: Page, state: { blockedRequest: boolean }) => Promise<T>): Promise<T> {
  const target = new URL(url);
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw Error('URL must use http or https');
  if (!Number.isInteger(width) || width < 320 || width > 3840) throw Error('Width must be 320 to 3840');
  const allowedLocalOrigin = localOrigin(target);
  await assertPublicUrl(target, allowedLocalOrigin);
  const state = { blockedRequest: false };
  const proxy = await startSnapshotProxy(allowedLocalOrigin, () => { state.blockedRequest = true; });
  let context: Awaited<ReturnType<Browser['createBrowserContext']>> | undefined;
  try {
    context = await browser.createBrowserContext({ proxyServer: proxy.url, proxyBypassList: ['<-loopback>'] });
    const page = await context.newPage();
    await page.setRequestInterception(true);
    page.on('request', request => {
      const requested = request.url();
      if (/^data:image\//i.test(requested)) { void request.continue().catch(() => {}); return; }
      if (!/^https?:/i.test(requested)) { void request.abort().catch(() => {}); return; }
      void assertPublicUrl(new URL(requested), allowedLocalOrigin).then(() => request.continue(), () => request.abort()).catch(() => {});
    });
    await page.setViewport({ width, height: viewportHeight, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); // the page's default look, not the host's dark mode
    try { await page.goto(target.href, { waitUntil: 'load', timeout: 20_000 }); }
    catch (error) { throw Error(/timeout/i.test((error as Error).message) ? 'Page did not load within 20 s' : `Page failed to load: ${(error as Error).message}`); }
    await page.waitForNetworkIdle({ idleTime: 500, timeout: 3_000 }).catch(() => {});
    return await fn(page, state);
  } finally { try { await context?.close(); } finally { await proxy.close(); } }
}

// A live page as one HTML string with inline styles from its computed styles, for the HTML importer (which sanitises it).
// Opens in a fresh incognito context of the worker's browser, never the worker page, and closes it whatever happens.
export async function snapshotPage(browser: Browser, url: string, width = 1440): Promise<Snapshot> {
  return withVettedPage(browser, url, width, 900, async (page, state) => {
    const shot = await page.evaluate(serialize, SNAPSHOT_LIMIT);
    return { ...shot, width, warnings: [
      ...(shot.capped ? [`Snapshot stopped at ${SNAPSHOT_LIMIT} elements; the rest of the page is left out`] : []),
      ...(state.blockedRequest ? ['Snapshot blocked network content'] : []),
    ] };
  });
}

// Captures a vetted live URL as PNG in the same isolated context/proxy rules as snapshotPage.
export async function captureUrl(browser: Browser, url: string, width: number, height?: number): Promise<{ bytes: Uint8Array; mime: 'image/png'; width: number; height: number }> {
  if (height !== undefined && (!Number.isInteger(height) || height < 1 || height > 16384)) throw Error('Height must be 1 to 16384');
  return withVettedPage(browser, url, width, height ?? 900, async page => {
    await page.evaluate(() => document.fonts.ready);
    const bytes = new Uint8Array(await page.screenshot(height === undefined
      ? { type: 'png', fullPage: true }
      : { type: 'png', clip: { x: 0, y: 0, width, height } }));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      bytes,
      mime: 'image/png',
      width: bytes.byteLength >= 24 ? view.getUint32(16) : width,
      height: bytes.byteLength >= 24 ? view.getUint32(20) : (height ?? 900),
    };
  });
}

// Runs inside the page, so it is self-contained. Builds the copy with DOM calls in a detached document (no innerHTML).
function serialize(limit: number) {
  const LAYOUT = ['display', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-content', 'align-self', 'flex-grow', 'flex-shrink', 'flex-basis', 'order', 'row-gap', 'column-gap', 'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row', 'overflow-x', 'overflow-y'];
  const BOX = ['box-sizing', 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', ...['top', 'right', 'bottom', 'left'].flatMap(side => [`margin-${side}`, `padding-${side}`, `border-${side}-width`, `border-${side}-style`, `border-${side}-color`]), 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'];
  const TYPE = ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'text-decoration-line', 'white-space', 'color'];
  const PAINT = ['background-color', 'background-image', 'box-shadow', 'opacity', 'transform', 'object-fit'];
  const PROPS = [...LAYOUT, ...BOX, ...TYPE, ...PAINT];
  const INHERITED = new Set(TYPE.filter(name => name !== 'text-decoration-line'));
  const SKIP = new Set(['script', 'style', 'iframe', 'video', 'canvas', 'noscript', 'template', 'link', 'meta', 'object', 'embed', 'audio', 'source', 'track', 'map', 'dialog']);
  const INLINE = new Set(['span', 'b', 'strong', 'i', 'em', 'u', 's', 'br']);
  const KEEP = new Set(['div', 'section', 'header', 'footer', 'nav', 'main', 'article', 'aside', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'a', 'button', 'figure', 'figcaption', 'blockquote', 'pre', 'label', 'form']);
  // Tag defaults from a blank same-origin frame, so the page's own CSS does not leak into them.
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:0;visibility:hidden';
  document.documentElement.append(frame);
  const blank = frame.contentDocument!;
  const defaults = new Map<string, Record<string, string>>();
  const defaultsOf = (tag: string) => {
    let found = defaults.get(tag);
    if (!found) {
      const probe = blank.createElement(tag); blank.body.append(probe);
      const style = getComputedStyle(probe);
      found = Object.fromEntries(PROPS.map(name => [name, style.getPropertyValue(name)]));
      probe.remove(); defaults.set(tag, found);
    }
    return found;
  };
  const out = document.implementation.createHTMLDocument('');
  let count = 0, capped = false;
  // Inline runs take no box: their layout and size declarations would only be noise.
  const INLINE_SKIP = new Set([...LAYOUT.filter(name => name !== 'display'), 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'margin-top', 'margin-bottom']);
  // Defaults are the rendered tag's (the canvas draws every node as a div, an inline run as a span), so an h1's margin is kept.
  const declarations = (style: CSSStyleDeclaration, parent: CSSStyleDeclaration | null, as: 'div' | 'span' | 'img') => {
    const base = defaultsOf(as), list: string[] = [];
    for (const name of PROPS) {
      if (as === 'span' && INLINE_SKIP.has(name)) continue;
      let value = style.getPropertyValue(name);
      if (name === 'width' || name === 'height') { if (value !== 'auto') list.push(`${name}:${value}`); continue; }
      // A side with no border style draws nothing (its color is only currentColor); auto minimums are the initial value.
      const side = /^border-(top|right|bottom|left)-(?:width|color)$/.exec(name);
      if (side && style.getPropertyValue(`border-${side[1]}-style`) === 'none' || /^min-/.test(name) && value === 'auto') continue;
      if (name === 'position' && value === 'fixed') value = 'absolute';
      if (name === 'position' && value === 'sticky') value = 'relative';
      if (style.position === 'sticky' && ['top', 'right', 'bottom', 'left'].includes(name)) continue;
      if (INHERITED.has(name) ? parent?.getPropertyValue(name) === value : base[name] === value) continue;
      list.push(`${name}:${value}`);
    }
    return list.join(';');
  };
  const walk = (source: Element, target: Element, parentStyle: CSSStyleDeclaration) => {
    for (const child of Array.from(source.childNodes)) {
      if (capped) return;
      if (child.nodeType === Node.TEXT_NODE) { target.append(out.createTextNode(child.textContent ?? '')); continue; }
      if (!(child instanceof Element) || child === frame) continue;
      const tag = child.tagName.toLowerCase();
      if (SKIP.has(tag)) continue;
      const style = getComputedStyle(child);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') continue;
      if (style.display === 'contents') { walk(child, target, parentStyle); continue; }
      const rect = child.getBoundingClientRect();
      if (tag !== 'br' && (rect.width === 0 || rect.height === 0)) continue;
      if (++count > limit) { capped = true; return; }
      const svg = tag === 'svg';
      if (svg && (count += child.querySelectorAll('*').length) > limit) throw Error(`Snapshot exceeds ${limit} elements inside SVG`);
      const inline = style.display === 'inline' && !svg && tag !== 'img' && !Array.from(child.querySelectorAll('*')).some(el => getComputedStyle(el).display !== 'inline' && getComputedStyle(el).display !== 'none');
      const field = tag === 'input' || tag === 'textarea' || tag === 'select';
      const copy = svg ? out.importNode(child, true) as Element : out.createElement(inline ? INLINE.has(tag) ? tag : 'span' : tag === 'img' ? 'img' : KEEP.has(tag) ? tag : 'div');
      copy.setAttribute('style', declarations(style, parentStyle, inline ? 'span' : tag === 'img' ? 'img' : 'div'));
      target.append(copy);
      if (tag === 'img') { const src = (child as HTMLImageElement).currentSrc || (child as HTMLImageElement).src; if (src) copy.setAttribute('src', src); continue; }
      if (svg) continue;
      if (field) { copy.append(out.createTextNode((child as HTMLInputElement).value || (child as HTMLInputElement).placeholder || '')); continue; }
      walk(child, copy, style);
    }
  };
  const html = getComputedStyle(document.documentElement), body = document.body ? getComputedStyle(document.body) : html;
  const transparent = (value: string) => value === 'rgba(0, 0, 0, 0)' || value === 'transparent';
  const height = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
  const title = document.title.trim() || location.hostname || 'Snapshot';
  // The artboard: page background and inherited text styles; the body goes in as its one child.
  const root = out.createElement('div');
  root.setAttribute('layer-name', title.slice(0, 100));
  root.setAttribute('style', [`width:${innerWidth}px`, `height:${height}px`, 'overflow:hidden', 'position:relative',
    `background-color:${!transparent(body.backgroundColor) ? body.backgroundColor : !transparent(html.backgroundColor) ? html.backgroundColor : 'rgb(255, 255, 255)'}`,
    ...[...INHERITED].map(name => `${name}:${body.getPropertyValue(name)}`)].join(';'));
  if (document.body) {
    const copy = out.createElement('div');
    copy.setAttribute('layer-name', 'Body');
    copy.setAttribute('style', declarations(body, body, 'div').split(';').filter(item => !item.startsWith('background-color') && !item.startsWith('height')).join(';'));
    root.append(copy);
    walk(document.body, copy, body);
  }
  frame.remove();
  const serialized = root.outerHTML;
  if (new TextEncoder().encode(serialized).length > 5_000_000) throw Error('Snapshot HTML exceeds 5 MB');
  return { html: serialized, title, height, capped };
}
