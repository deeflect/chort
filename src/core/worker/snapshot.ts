import type { Steps } from '../../shared/code.ts';
import { replayBoard } from './board-state.ts';
import type { launchBrowser } from './browser.ts';
import { assertPublicUrl, localOrigin } from '../network.ts';
import { startSnapshotProxy } from './snapshot-proxy.ts';

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser['newPage']>>;

export const SNAPSHOT_LIMIT = 3000;
export type BoardSnapshot = { height: number; steps: Steps };
export type Snapshot = { html: string; title: string; width: number; height: number; warnings: string[] };
export type DigestEntry = { value: string; weight: number; sample?: string };
export type HoverDiff = { label: string; tag: string; transition: string; changes: Record<string, [string, string]> };
export type UrlDigest = {
  title: string; url: string; viewport: number; height: number;
  background: string | null; colorScheme: string; themeColor?: string;
  fontsLoaded: string[]; fontFaces: string[];
  type: DigestEntry[]; ink: DigestEntry[]; fill: DigestEntry[]; borders: DigestEntry[];
  radii: DigestEntry[]; shadows: DigestEntry[]; gradients: DigestEntry[]; filters: DigestEntry[];
  spacing: DigestEntry[]; maxWidths: DigestEntry[];
  transitions: DigestEntry[]; animations: DigestEntry[];
  keyframes: string[]; unusedKeyframes: string[]; rootVars: string[];
  hovers: HoverDiff[];
  drawnPercent: number;
  media: { img: number; svg: number; video: number; canvas: number };
  consentDismissed?: string;
  warnings: string[];
};

export async function withVettedPage<T>(browser: Browser, url: string, width: number, viewportHeight: number, fn: (page: Page, state: { blockedRequest: boolean }) => Promise<T>, beforeNavigate?: (page: Page) => void, livePreview = false): Promise<T> {
  const target = new URL(url);
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw Error('URL must use http or https');
  if (!Number.isInteger(width) || width < 320 || width > 3840) throw Error('Width must be 320 to 3840');
  const allowedLocalOrigin = localOrigin(target);
  await assertPublicUrl(target, allowedLocalOrigin);
  const state = { blockedRequest: false };
  const proxy = await startSnapshotProxy(allowedLocalOrigin, () => { state.blockedRequest = true; });
  let context: Awaited<ReturnType<Browser['createBrowserContext']>> | undefined;
  try {
    context = await browser.createBrowserContext({ proxyServer: proxy.url, proxyBypassList: livePreview && target.hostname === '127.0.0.1' ? ['<-loopback>', target.host] : ['<-loopback>'] });
    const page = await context.newPage();
    await page.setRequestInterception(true);
    const settle = (p: Promise<unknown>) => { void p.then(undefined, (err) => { void err; }); };
    page.on('request', request => {
      const requested = request.url();
      if (/^data:image\//i.test(requested)) { settle(request.continue()); return; }
      if (!/^https?:/i.test(requested)) { settle(request.abort()); return; }
      let parsed: URL;
      try {
        parsed = new URL(requested);
      } catch {
        settle(request.abort());
        return;
      }
      settle(assertPublicUrl(parsed, allowedLocalOrigin).then(() => request.continue(), () => request.abort()));
    });
    await page.setViewport({ width, height: viewportHeight, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); // the page's default look, not the host's dark mode
    beforeNavigate?.(page);
    try { await page.goto(target.href, { waitUntil: 'load', timeout: 20_000 }); }
    catch (error) { throw Error(/timeout/i.test((error as Error).message) ? 'Page did not load within 20 s' : `Page failed to load: ${(error as Error).message}`); }
    await page.waitForNetworkIdle({ idleTime: 500, timeout: 3_000 }).catch(() => {});
    return await fn(page, state);
  } finally { try { await context?.close(); } finally { await proxy.close(); } }
}

// Dismisses obvious cookie/consent banners and scrolls once so lazy images and reveals settle before capture.
async function prepareReferencePage(page: Page): Promise<string | undefined> {
  const consent = await page.evaluate(() => {
    const context = /cookie|consent|gdpr|rgpd|privacy|datenschutz|confidentialit|onetrust|cookiebot|didomi|quantcast/i;
    const explicit = /^(accept|allow|reject|decline|deny)\s+(all\s+)?(cookies?|consent)\b|^(tout accepter|tout refuser|alle akzeptieren|alle ablehnen)\b/i;
    const accept = /^(accept|allow|agree|i agree|got it|ok|okay|accepter|j'accepte|autoriser|d'accord|akzeptieren|zustimmen|einverstanden|aceptar|acepto|accetta|accetto|aceitar|accepteren|akkoord|godkänn|hyväksy)\b/i;
    const reject = /^(reject|decline|deny|refuser|ablehnen|rechazar|rifiuta|rejeitar|weigeren)\b/i;
    const inConsentContainer = (el: Element) => {
      for (let cur: Element | null = el.parentElement; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
        const rect = cur.getBoundingClientRect();
        if (rect.height > innerHeight * 0.75 && rect.width > innerWidth * 0.9 && !cur.matches('[role="dialog"],[aria-modal="true"]')) break;
        const meta = `${cur.id} ${typeof cur.className === 'string' ? cur.className : ''} ${cur.getAttribute('aria-label') ?? ''}`;
        if (context.test(meta)) return true;
        const pos = getComputedStyle(cur).position;
        if ((pos === 'fixed' || pos === 'sticky' || cur.matches('[role="dialog"],[aria-modal="true"]')) && context.test((cur.textContent ?? '').slice(0, 600))) return true;
      }
      return false;
    };
    const btns = [...document.querySelectorAll('button, a[role=button], [role=button], input[type=button], input[type=submit]')]
      .filter(el => el.getBoundingClientRect().width > 0)
      .map(el => ({ el: el as HTMLElement, text: ((el as HTMLInputElement).value || el.textContent || '').trim().replace(/\s+/g, ' ') }))
      .filter(b => b.text.length > 0 && b.text.length <= 40);
    const chosen = btns.find(b => explicit.test(b.text))
      ?? btns.find(b => accept.test(b.text) && inConsentContainer(b.el))
      ?? btns.find(b => reject.test(b.text) && inConsentContainer(b.el));
    if (chosen) {
      chosen.el.click();
      (document.activeElement as HTMLElement | null)?.blur?.();
      return chosen.text;
    }
    const banners = [...document.querySelectorAll('body *')].filter(el => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return (cs.position === 'fixed' || cs.position === 'sticky')
        && r.height > 40 && r.height < innerHeight * 0.5 && r.top > 60
        && context.test((el.textContent ?? '').slice(0, 600));
    });
    for (const el of banners) (el as HTMLElement).style.setProperty('display', 'none', 'important');
    return banners.length ? 'hid consent banner' : undefined;
  });
  if (consent) await new Promise(r => setTimeout(r, 200));
  const scrolled = await page.evaluate(async () => {
    const height = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
    if (height <= innerHeight + 40) return false;
    const step = Math.max(400, Math.round(innerHeight * 0.8));
    const maxY = Math.min(height, innerHeight * 12);
    for (let y = step; y < maxY; y += step) {
      window.scrollTo(0, y);
      await new Promise(r => setTimeout(r, 60));
    }
    window.scrollTo(0, 0);
    await new Promise(r => setTimeout(r, 120));
    return true;
  });
  if (scrolled) await page.waitForNetworkIdle({ idleTime: 250, timeout: 1_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  return consent;
}

// A live page as one HTML string with inline styles from its computed styles, for the HTML importer (which sanitises it).
// Opens in a fresh incognito context of the worker's browser, never the worker page, and closes it whatever happens.
export async function snapshotPage(browser: Browser, url: string, width = 1440, board?: BoardSnapshot): Promise<Snapshot> {
  return withVettedPage(browser, url, width, board?.height ?? 900, async (page, state) => {
    if (board) {
      await page.waitForSelector('html[data-chort-ready=true]', { timeout: 15000 });
      await replayBoard(page, board.steps);
    } else await prepareReferencePage(page);
    const shot = await page.evaluate(serialize, SNAPSHOT_LIMIT, board?.height);
    return {
      html: shot.html, title: shot.title, height: shot.height, width,
      warnings: [
        ...(shot.capped ? [`Snapshot stopped at ${SNAPSHOT_LIMIT} elements; the rest of the page is left out`] : []),
        ...(shot.drawnPercent >= 15 ? [`${shot.drawnPercent}% of the first screen is canvas, video or iframe; DOM styles cannot inspect inside it`] : []),
        ...(state.blockedRequest ? ['Snapshot blocked network content'] : []),
      ],
    };
  });
}

// Measures a live URL's rendered design system (type, palette, spacing, radii, shadows, vars, motion, and real hover diffs).
export async function digestPage(browser: Browser, url: string, width = 1440): Promise<UrlDigest> {
  return withVettedPage(browser, url, width, 900, async (page, state) => {
    const consentDismissed = await prepareReferencePage(page);
    const digest = await page.evaluate(extractDigest);
    const hovers = await measureHovers(page);
    return {
      ...digest,
      hovers,
      ...(consentDismissed ? { consentDismissed } : {}),
      warnings: [
        ...(digest.drawnPercent >= 15 ? [`${digest.drawnPercent}% of the first screen is canvas, video or iframe; DOM styles cannot inspect inside it`] : []),
        ...(state.blockedRequest ? ['Snapshot blocked network content'] : []),
      ],
    };
  });
}

async function measureHovers(page: Page): Promise<HoverDiff[]> {
  const PROPS = ['color', 'backgroundColor', 'borderTopColor', 'opacity', 'transform', 'boxShadow', 'textDecorationColor'] as const;
  const targets = await page.evaluate(() => {
    window.scrollTo(0, 0);
    const seen = new Set<string>();
    const out: { index: number; x: number; y: number; label: string; tag: string; transition: string }[] = [];
    const vis = (el: Element) => {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return r.width > 16 && r.height > 12 && r.width < 600 && r.top >= 0 && r.bottom <= innerHeight && cs.visibility !== 'hidden' && Number(cs.opacity) > 0;
    };
    const filled = (el: Element) => {
      const cs = getComputedStyle(el);
      return !/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor) || Number.parseFloat(cs.borderTopWidth) > 0;
    };
    const all = [...document.querySelectorAll('a[href], button')].filter(vis);
    const pick = (list: Element[], max: number) => {
      let left = max;
      for (const el of list) {
        if (out.length >= 4 || left <= 0) break;
        const label = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
        if (!label || seen.has(label)) continue;
        seen.add(label); left--;
        const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
        const index = out.length;
        el.setAttribute('data-chort-hover-probe', String(index));
        const transition = cs.transitionDuration === '0s'
          ? 'none'
          : `${cs.transitionProperty.slice(0, 50)} ${cs.transitionDuration.split(',')[0]} ${cs.transitionTimingFunction.split(/,(?![^(]*\))/)[0]}`.trim();
        out.push({ index, x: r.x + r.width / 2, y: r.y + r.height / 2, label, tag: el.tagName.toLowerCase(), transition });
      }
    };
    pick(all.filter(filled), 2);
    pick(all.filter(el => !filled(el)), 2);
    return out;
  });
  const readProps = (index: number) => page.evaluate((i, props) => {
    const el = document.querySelector(`[data-chort-hover-probe="${i}"]`);
    if (!el) return null;
    const cs = getComputedStyle(el) as unknown as Record<string, string>;
    return Object.fromEntries(props.map(p => [p, cs[p] ?? '']));
  }, index, [...PROPS]);
  const results: HoverDiff[] = [];
  try {
    for (const target of targets) {
      await page.mouse.move(2, 2);
      await new Promise(r => setTimeout(r, 80));
      const rest = await readProps(target.index);
      if (!rest) continue;
      await page.mouse.move(target.x, target.y);
      await new Promise(r => setTimeout(r, 180));
      const hovered = await readProps(target.index);
      if (!hovered) continue;
      const changes: Record<string, [string, string]> = {};
      for (const prop of PROPS) if (rest[prop] !== hovered[prop]) changes[prop] = [rest[prop], hovered[prop]];
      results.push({ label: target.label, tag: target.tag, transition: target.transition, changes });
    }
    if (targets.length) await page.mouse.move(2, 2);
  } finally {
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('[data-chort-hover-probe]')) el.removeAttribute('data-chort-hover-probe');
    }).catch(() => {});
  }
  return results;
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
function serialize(limit: number, viewportHeight?: number) {
  const LAYOUT = ['display', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-content', 'align-self', 'flex-grow', 'flex-shrink', 'flex-basis', 'order', 'row-gap', 'column-gap', 'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row', 'overflow-x', 'overflow-y'];
  const BOX = ['box-sizing', 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', ...['top', 'right', 'bottom', 'left'].flatMap(side => [`margin-${side}`, `padding-${side}`, `border-${side}-width`, `border-${side}-style`, `border-${side}-color`]), 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'];
  const TYPE = ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'text-decoration-line', 'white-space', 'color'];
  const PAINT = ['background-color', 'background-image', 'box-shadow', 'opacity', 'transform', 'object-fit'];
  const PROPS = [...LAYOUT, ...BOX, ...TYPE, ...PAINT];
  const INHERITED = new Set(TYPE.filter(name => name !== 'text-decoration-line'));
  const SKIP = new Set(['script', 'style', 'iframe', 'video', 'canvas', 'noscript', 'template', 'link', 'meta', 'object', 'embed', 'audio', 'source', 'track', 'map']);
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
      if (SKIP.has(tag) || (tag === 'dialog' && !child.hasAttribute('open'))) continue;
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
  const height = viewportHeight ?? Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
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
  const drawnArea = [...document.querySelectorAll('canvas, video, iframe')].reduce((sum, el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return sum;
    const r = el.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom + scrollY, innerHeight) - Math.max(r.top + scrollY, 0));
    return sum + w * h;
  }, 0);
  const drawnPercent = innerWidth > 0 && innerHeight > 0 ? Math.min(100, Math.round((drawnArea / (innerWidth * innerHeight)) * 100)) : 0;
  const serialized = root.outerHTML;
  if (new TextEncoder().encode(serialized).length > 5_000_000) throw Error('Snapshot HTML exceeds 5 MB');
  return { html: serialized, title, height, capped, drawnPercent };
}

// Runs inside the page, so it is self-contained. Tallies rendered tokens, styles, keyframes and custom properties.
function extractDigest() {
  const vw = innerWidth;
  const hex = (c: string | null) => {
    const m = c?.match(/rgba?\(([^)]+)\)/);
    if (!m) return c || null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    const a = p.length > 3 ? p[3] : 1;
    if (a === 0) return null;
    const h = '#' + p.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
    return a < 1 ? `${h} @${Math.round(a * 100)}%` : h;
  };
  type Bucket = Map<string, { n: number; sample?: string }>;
  const add = (m: Bucket, k: string | null, w = 1, sample?: string) => {
    if (!k) return;
    const e = m.get(k) ?? { n: 0, sample };
    e.n += w;
    if (!e.sample && sample) e.sample = sample;
    m.set(k, e);
  };
  const top = (m: Bucket, n: number) =>
    [...m].sort((a, b) => b[1].n - a[1].n).slice(0, n).map(([value, v]) => ({ value, weight: Math.round(v.n), ...(v.sample ? { sample: v.sample } : {}) }));

  const type: Bucket = new Map(), ink: Bucket = new Map(), fill: Bucket = new Map(), borders: Bucket = new Map();
  const radii: Bucket = new Map(), shadows: Bucket = new Map(), spacing: Bucket = new Map(), maxWidths: Bucket = new Map();
  const transitions: Bucket = new Map(), animations: Bucket = new Map(), gradients: Bucket = new Map(), filters: Bucket = new Map();

  for (const el of document.body?.querySelectorAll('*') ?? []) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    let own = '';
    for (const n of el.childNodes) if (n.nodeType === 3) own += n.textContent ?? '';
    own = own.replace(/\s+/g, ' ').trim();
    if (own) {
      const fam = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
      const size = Number.parseFloat(cs.fontSize);
      const ls = cs.letterSpacing === 'normal' ? '0' : `${(Number.parseFloat(cs.letterSpacing) / size).toFixed(3)}em`;
      const lh = cs.lineHeight === 'normal' ? 'normal' : (Number.parseFloat(cs.lineHeight) / size).toFixed(2);
      const tt = cs.textTransform !== 'none' ? ` ${cs.textTransform}` : '';
      const it = cs.fontStyle !== 'normal' ? ` ${cs.fontStyle}` : '';
      add(type, `${fam} · ${size}px/${lh} · ${cs.fontWeight} · ls ${ls}${tt}${it} · ${el.tagName.toLowerCase()}`, own.length, own.slice(0, 48));
      add(ink, hex(cs.color), own.length);
    }
    const area = Math.min(r.width, vw) * Math.min(r.height, 4000) / 1000;
    add(fill, hex(cs.backgroundColor), area);
    if (cs.backgroundImage.includes('gradient')) add(gradients, cs.backgroundImage.slice(0, 160), 1);
    for (const s of ['Top', 'Right', 'Bottom', 'Left'] as const) {
      const bw = Number.parseFloat(cs[`border${s}Width`]);
      const bc = hex(cs[`border${s}Color`]);
      if (bw > 0 && cs[`border${s}Style`] !== 'none' && bc) add(borders, `${bw}px ${bc}`, 1);
    }
    if (cs.borderTopLeftRadius !== '0px') add(radii, cs.borderRadius, 1, el.tagName.toLowerCase());
    if (cs.boxShadow !== 'none') add(shadows, cs.boxShadow, 1, el.tagName.toLowerCase());
    if (cs.filter !== 'none') add(filters, `filter: ${cs.filter}`, 1);
    if (cs.backdropFilter && cs.backdropFilter !== 'none') add(filters, `backdrop-filter: ${cs.backdropFilter}`, 1);
    for (const p of ['paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'rowGap', 'columnGap', 'marginTop', 'marginBottom'] as const) {
      const v = Number.parseFloat(cs[p]);
      if (v > 0) add(spacing, `${v}px`, 1);
    }
    if (cs.maxWidth !== 'none' && r.width > 240) add(maxWidths, cs.maxWidth, 1);
    if (cs.transitionDuration.split(',').some(d => Number.parseFloat(d) > 0)) {
      add(transitions, `${cs.transitionProperty.slice(0, 60)} ${cs.transitionDuration.split(',')[0]} ${cs.transitionTimingFunction.split(/,(?![^(]*\))/)[0]}`.trim(), 1);
    }
    if (cs.animationName !== 'none') {
      add(animations, `${cs.animationName} ${cs.animationDuration} ${cs.animationTimingFunction} ${cs.animationIterationCount}`.trim(), 1);
    }
  }

  const usedAnims = new Set<string>();
  for (const el of document.querySelectorAll('*')) {
    for (const name of getComputedStyle(el).animationName.split(',')) {
      const trimmed = name.trim();
      if (trimmed && trimmed !== 'none') usedAnims.add(trimmed);
    }
  }
  const faces = new Set<string>(), rootVars: string[] = [], keyframes: string[] = [], unusedKeyframes: string[] = [];
  const walkRules = (list: CSSRuleList) => {
    for (const r of list) {
      if (r instanceof CSSFontFaceRule) {
        const file = (r.style.getPropertyValue('src').match(/url\(([^)]+)\)/)?.[1] ?? '').replace(/["']/g, '').split('/').pop() ?? '';
        faces.add(`${r.style.getPropertyValue('font-family')} ${r.style.getPropertyValue('font-weight')} ${file}`.replace(/\s+/g, ' ').trim());
      } else if (r instanceof CSSKeyframesRule) {
        if (usedAnims.has(r.name)) {
          if (keyframes.length < 20) keyframes.push(r.cssText.replace(/\s+/g, ' ').slice(0, 300));
        } else if (unusedKeyframes.length < 30 && !unusedKeyframes.includes(r.name)) {
          unusedKeyframes.push(r.name);
        }
      } else if (r instanceof CSSStyleRule && /^(:root|html|body)$/.test(r.selectorText.trim())) {
        for (const p of r.style) {
          if (p.startsWith('--') && rootVars.length < 120) rootVars.push(`${p}: ${r.style.getPropertyValue(p).trim().slice(0, 120)}`);
        }
      }
      if ('cssRules' in r && r.cssRules) walkRules((r as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of document.styleSheets) {
    try { walkRules(sheet.cssRules); } catch { /* cross-origin stylesheet */ }
  }
  const loaded = [...document.fonts]
    .filter(f => f.status === 'loaded')
    .map(f => `${f.family.replace(/["']/g, '')} ${f.weight}${f.style !== 'normal' ? ` ${f.style}` : ''}`);
  const drawnArea = [...document.querySelectorAll('canvas, video, iframe')].reduce((sum, el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return sum;
    const r = el.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom + scrollY, innerHeight) - Math.max(r.top + scrollY, 0));
    return sum + w * h;
  }, 0);
  const drawnPercent = innerWidth > 0 && innerHeight > 0 ? Math.min(100, Math.round((drawnArea / (innerWidth * innerHeight)) * 100)) : 0;
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content || undefined;
  return {
    title: document.title.trim() || location.hostname || 'Digest',
    url: location.href,
    viewport: vw,
    height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
    background: hex(document.body ? getComputedStyle(document.body).backgroundColor : null) ?? hex(getComputedStyle(document.documentElement).backgroundColor),
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
    ...(themeColor ? { themeColor } : {}),
    fontsLoaded: [...new Set(loaded)].slice(0, 30),
    fontFaces: [...faces].slice(0, 30),
    type: top(type, 18), ink: top(ink, 10), fill: top(fill, 12), borders: top(borders, 8),
    radii: top(radii, 10), shadows: top(shadows, 8), gradients: top(gradients, 6), filters: top(filters, 6),
    spacing: top(spacing, 16), maxWidths: top(maxWidths, 6),
    transitions: top(transitions, 10), animations: top(animations, 8),
    keyframes, unusedKeyframes, rootVars,
    drawnPercent,
    media: {
      img: document.images.length,
      svg: document.querySelectorAll('svg').length,
      video: document.querySelectorAll('video').length,
      canvas: document.querySelectorAll('canvas').length,
    },
  };
}
