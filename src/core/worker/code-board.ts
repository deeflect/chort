import { launchBrowser } from './browser.ts';
import { replayBoard } from './board-state.ts';
import { withVettedPage } from './snapshot.ts';
import type { Board, Steps } from '../code/manifest.ts';
import { describeCrowd, findTextCrowding } from '../../shared/text-crowding.ts';

type Page = Awaited<ReturnType<Browser['newPage']>>;
type Finding = { rule: string; detail: string; heuristic?: boolean };
function inspectBoard(): Finding[] {
  const results: Finding[] = [];
  const seenKeys = new Map<string, number>();
  const label = (node: Element) => node.closest('[data-chort-src]')?.getAttribute('data-chort-src') ?? node.tagName.toLowerCase();
  const add = (rule: string, node: Element, heuristic = false, note?: string) => {
    const src = label(node);
    const key = rule + '\0' + src;
    if (seenKeys.has(key)) return;
    seenKeys.set(key, results.length);
    if (results.length < 200) results.push({ rule, detail: note ? `${src} (${note})` : src, heuristic });
  };
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth + 1 || document.body.scrollWidth > root.clientWidth + 1) add('horizontal-overflow', root);
  for (const font of document.fonts) if (font.status === 'error') results.push({ rule: 'font-load', detail: font.family });
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const rgbaCache = new Map<string, [number, number, number, number] | null>();
  const toRgba = (color: string): [number, number, number, number] | null => {
    if (!ctx || !color || color === 'transparent' || color === 'none') return null;
    if (rgbaCache.has(color)) return rgbaCache.get(color)!;
    const out = readRgba(color);
    rgbaCache.set(color, out);
    return out;
  };
  const readRgba = (color: string): [number, number, number, number] | null => {
    // Opaque computed rgb() needs no canvas round trip; alpha goes through the canvas to keep its 8-bit quantization.
    const opaque = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    if (opaque && +opaque[1] < 256 && +opaque[2] < 256 && +opaque[3] < 256) return [+opaque[1], +opaque[2], +opaque[3], 1];
    if (!ctx) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#010203';
    const sentinel = ctx.fillStyle;
    ctx.fillStyle = color;
    if (ctx.fillStyle === sentinel && !/rgb\(\s*1\s*,\s*2\s*,\s*3\s*\)|#010203/i.test(color.trim())) return null;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const tokenRgbs: [number, number, number][] = [];
  const probe = document.createElement('span');
  probe.hidden = true;
  document.body.append(probe);
  const palette = getComputedStyle(root);
  for (const key of palette) {
    if (!key.startsWith('--')) continue;
    probe.style.color = 'rgb(1, 2, 3)';
    probe.style.color = 'var(' + key + ')';
    const c1 = getComputedStyle(probe).color;
    probe.style.color = 'rgb(4, 5, 6)';
    probe.style.color = 'var(' + key + ')';
    const c2 = getComputedStyle(probe).color;
    if (c1 === c2) {
      const rgba = toRgba(c1);
      if (rgba && rgba[3] > 0) tokenRgbs.push([rgba[0], rgba[1], rgba[2]]);
    }
  }
  probe.remove();
  // Low-alpha tints (bg-primary/10) lose RGB precision to 8-bit premultiplied canvas readback; widen tolerance as alpha drops.
  const onToken = (rgba: [number, number, number, number]) => {
    const tol = Math.min(20, Math.ceil(4 / Math.max(rgba[3], 0.1)));
    return !tokenRgbs.length || tokenRgbs.some(([r, g, b]) => Math.abs(rgba[0]-r) <= tol && Math.abs(rgba[1]-g) <= tol && Math.abs(rgba[2]-b) <= tol);
  };
  const luminance = (r: number, g: number, b: number) => {
    const ch = [r, g, b].map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return ch[0]*0.2126 + ch[1]*0.7152 + ch[2]*0.0722;
  };
  const hasVisibleBox = (st: CSSStyleDeclaration) => {
    const bg = toRgba(st.backgroundColor);
    const hasBg = !!(bg && bg[3] >= 0.05) || (st.backgroundImage && st.backgroundImage !== 'none');
    const hasBorder = (parseFloat(st.borderTopWidth) > 0 || parseFloat(st.borderLeftWidth) > 0) && (toRgba(st.borderTopColor)?.[3] ?? 0) >= 0.05;
    return hasBg || hasBorder;
  };
  const isNormalFlow = (st: CSSStyleDeclaration) =>
    (st.position === 'static' || st.position === 'relative') && st.transform === 'none' && st.display !== 'inline' && st.display !== 'contents';
  const hasNegMargin = (st: CSSStyleDeclaration) =>
    parseFloat(st.marginTop) < -0.5 || parseFloat(st.marginRight) < -0.5 || parseFloat(st.marginBottom) < -0.5 || parseFloat(st.marginLeft) < -0.5;
  const isPill = (r: number, rect: DOMRect) => r >= Math.min(rect.width, rect.height) / 2 - 2;

  const rootEl = document.getElementById('root');
  const all = [...document.body.querySelectorAll<HTMLElement>('*')];
  const rectMap = new WeakMap<Element, DOMRect>();
  const styleMap = new WeakMap<Element, CSSStyleDeclaration>();
  const getBox = (el: Element) => {
    let r = rectMap.get(el);
    if (!r) { r = el.getBoundingClientRect(); rectMap.set(el, r); }
    return r;
  };
  const getSt = (el: Element) => {
    let s = styleMap.get(el);
    if (!s) { s = getComputedStyle(el); styleMap.set(el, s); }
    return s;
  };
  // checkVisibility() is false inside skipped content: closed <details> bodies and content-visibility:hidden subtrees.
  const rendered = (el: Element) => el.getClientRects().length > 0 && el.checkVisibility();
  const isHiddenTree = (el: Element) => {
    for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) {
      if (p.hasAttribute('inert')) return true;
      const ps = getSt(p);
      if (ps.visibility === 'hidden' || parseFloat(ps.opacity || '1') < 0.05) return true;
    }
    return false;
  };

  for (const el of all) {
    if (!rendered(el)) continue;
    const style = getSt(el);
    if (isHiddenTree(el)) continue;
    const box = getBox(el);
    const hiddenAria = !!el.closest('[aria-hidden="true"]');

    // Broken visible images fail hard.
    if (el.tagName === 'IMG' && !hiddenAria && (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth === 0) {
      add('broken-image', el);
    }

    // Horizontal or vertical text clipping inside overflow:hidden/clip (exempts ellipsis & line-clamp).
    const isMedia = el.matches('svg,img,video,canvas,picture');
    const lineClamped = parseInt(style.webkitLineClamp || '', 10) > 0;
    const clipX = el.clientWidth > 2 && el.scrollWidth > el.clientWidth + 2 && ['hidden','clip'].includes(style.overflowX) && style.textOverflow !== 'ellipsis';
    const clipY = el.clientHeight > 2 && el.scrollHeight > el.clientHeight + 2 && ['hidden','clip'].includes(style.overflowY) && !lineClamped;
    if ((clipX || clipY) && !isMedia && !hiddenAria && el.innerText?.trim()) {
      add('clipped-content', el, true);
    }
    // Visible text or box clipped past the right edge of the viewport outside a horizontal scroller or bounded clip container.
    if (!isMedia && !hiddenAria && box.width > 2 && box.height > 2 && box.right > root.clientWidth + 1.5) {
      const hasDirectText = el.childElementCount === 0
        ? !!el.textContent?.trim()
        : Array.from(el.childNodes).some(n => {
            if (n.nodeType !== Node.TEXT_NODE || !n.textContent?.trim()) return false;
            const r = document.createRange();
            r.selectNodeContents(n);
            return r.getBoundingClientRect().right > root.clientWidth + 1.5;
          });
      if (hasDirectText) {
        let contained = false;
        for (let p: Element | null = el.parentElement; p && p !== root; p = p.parentElement) {
          const ox = getSt(p).overflowX;
          if (/(auto|scroll)/.test(ox) || ((ox === 'hidden' || ox === 'clip') && getBox(p).right <= root.clientWidth + 1.5)) {
            contained = true;
            break;
          }
        }
        if (!contained) add('horizontal-overflow', el, false, `extends ${Math.round(box.right - root.clientWidth)}px past viewport`);
      }
    }

    // Normal-flow child escaping a bounded parent card/container.
    const parent = el.parentElement;
    if (parent && parent !== rootEl && parent !== document.body && !hiddenAria && box.width > 2 && box.height > 2 &&
        (style.position === 'static' || style.position === 'relative') && style.transform === 'none' && !hasNegMargin(style)) {
      const ps = getSt(parent);
      const pr = getBox(parent);
      const scrollX = /(auto|scroll)/.test(ps.overflowX);
      const scrollY = /(auto|scroll)/.test(ps.overflowY);
      const clipParent = ['hidden','clip'].includes(ps.overflowX) || ['hidden','clip'].includes(ps.overflowY);
      const bounded = clipParent || hasVisibleBox(ps) || ps.display.includes('flex') || ps.display.includes('grid');
      if (bounded && pr.width > 2 && pr.height > 2 && !(isMedia && clipParent)) {
        const overX = !scrollX ? Math.max(box.right - pr.right, pr.left - box.left) : 0;
        const overY = !scrollY && (clipParent || hasVisibleBox(ps)) ? Math.max(box.bottom - pr.bottom, pr.top - box.top) : 0;
        const over = Math.max(overX, overY);
        if (over > 1.5 && !(clipX || clipY)) {
          add('container-overflow', el, true, `escapes parent by ${Math.round(over)}px`);
        }
      }
    }

    // Concentric nested corner radius: inner radius should not exceed outerRadius - inset.
    if (parent && parent !== rootEl && parent !== document.body && !hiddenAria && box.width > 8 && box.height > 8 && hasVisibleBox(style)) {
      const ps = getSt(parent);
      const pr = getBox(parent);
      const outerR = parseFloat(ps.borderTopLeftRadius);
      const innerR = parseFloat(style.borderTopLeftRadius);
      if (outerR >= 8 && innerR >= 4 && hasVisibleBox(ps) && !isPill(outerR, pr) && !isPill(innerR, box)) {
        const dx = box.left - pr.left, dy = box.top - pr.top;
        if (dx >= 2 && dx <= 32 && dy >= 2 && dy <= 32) {
          const inset = Math.min(dx, dy);
          if (inset < outerR && innerR > outerR - inset + 3) {
            add('concentric-radius', el, true, `inner ${Math.round(innerR)}px > outer ${Math.round(outerR)}px - ${Math.round(inset)}px inset`);
          }
        }
      }
    }

    // A styled summary can lose its native marker and read like static text.
    if (!hiddenAria && el.matches('details > summary') && (style.listStyleType === 'none' || style.display !== 'list-item')) {
      const custom = ['::before','::after','::marker'].some(pseudo =>
        !['none','normal'].includes(getComputedStyle(el,pseudo).content));
      if (!custom && style.backgroundImage === 'none' && !el.querySelector('svg,img,[aria-hidden=true]') &&
          !/[›»⌄⌃▸▾▶▼▲▽▷+−→↑↓]/.test(el.innerText)) {
        add('disclosure-marker', el, true, 'No visible expand or collapse indicator');
      }
    }

    // Accessible name & minimum interactive target size.
    if (el.matches('button,summary,a[href],input:not([type=hidden]),select,textarea,[role=button]')) {
      const labelled = el.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent).join('').trim();
      const labels = (el as HTMLInputElement).labels;
      if (!(labelled || el.getAttribute('aria-label')?.trim() || el.textContent?.trim() || el.title || el.getAttribute('alt') || (labels && [...labels].some(l => l.textContent?.trim())))) add('accessible-name',el);
    }
    if (!hiddenAria && style.display !== 'inline' && el.matches('button,input:not([type=hidden]):not([type=checkbox]):not([type=radio]),select,[role=button],[role=switch],[role=tab]') && box.width > 2 && box.height > 2 && (box.width < 24 || box.height < 24)) {
      add('cramped-target', el, true, `${Math.round(box.width)}x${Math.round(box.height)}px < 24px`);
    }

    // Off-token background and border colors (text color checked below; deduplicated per element).
    let flaggedOffToken = false;
    if (tokenRgbs.length && !hiddenAria) {
      const bgRgba = (!style.backgroundImage || style.backgroundImage === 'none') ? toRgba(style.backgroundColor) : null;
      if (bgRgba && bgRgba[3] >= 0.05 && !onToken(bgRgba)) { add('off-token-color', el, true); flaggedOffToken = true; }
      else if (parseFloat(style.borderTopWidth) > 0) {
        const bdRgba = toRgba(style.borderTopColor);
        if (bdRgba && bdRgba[3] >= 0.05 && !onToken(bdRgba)) { add('off-token-color', el, true); flaggedOffToken = true; }
      }
    }

    // Container-level checks: sibling overlap, single-line flex row vertical alignment, and multi-row column lanes.
    const kids = [...el.children].filter((c): c is HTMLElement => {
      if (c.closest('[aria-hidden="true"]') || !rendered(c)) return false;
      const cs = getSt(c);
      if (cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) return false;
      const cr = getBox(c);
      return cr.width > 4 && cr.height > 4;
    });
    if (kids.length >= 2 && kids.length <= 40) {
      // Sibling collision in normal flow (exempts positioned elements and negative-margin stacks).
      const flowKids = kids.filter(c => { const cs = getSt(c); return isNormalFlow(cs) && !hasNegMargin(cs); });
      const overlapped = new Set<Element>();
      for (let i = 0; i < flowKids.length; i++) {
        const a = getBox(flowKids[i]);
        for (let j = i + 1; j < flowKids.length; j++) {
          if (overlapped.has(flowKids[j])) continue;
          const b = getBox(flowKids[j]);
          const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ox >= 4 && oy >= 4) {
            overlapped.add(flowKids[j]);
            add('sibling-overlap', flowKids[j], true, `overlaps sibling by ${Math.round(ox)}x${Math.round(oy)}px`);
          }
        }
      }
      // Single-line horizontal flex row with misaligned vertical centers (e.g. missing items-center).
      if ((style.display === 'flex' || style.display === 'inline-flex') && style.flexDirection === 'row' &&
          style.flexWrap === 'nowrap' && box.height <= 72 &&
          !['center', 'baseline', 'flex-end', 'end'].includes(style.alignItems)) {
        const rowItems = flowKids.filter(c => { const r = getBox(c); return r.height >= 10 && r.height <= 48; });
        if (rowItems.length >= 2) {
          const rects = rowItems.map(getBox);
          const sameLine = Math.max(...rects.map(r => r.top)) < Math.min(...rects.map(r => r.bottom));
          if (sameLine) {
            const centers = rects.map(r => r.top + r.height / 2);
            const drift = Math.max(...centers) - Math.min(...centers);
            if (drift >= 2 && drift <= 10) {
              add('row-alignment', el, true, `items off-center by ${drift.toFixed(1)}px`);
            }
          }
        }
      }
      // Multi-row column lane drift (1-8px off median edge across >=3 stacked rows).
      if (kids.length >= 3) {
        const rowRects = kids.map(getBox);
        const stacked = rowRects.every((r, idx) => idx === 0 || r.top >= rowRects[idx - 1].bottom - 1);
        if (stacked) {
          const cellsByRow = kids.map(row => [...row.children].filter((c): c is HTMLElement => rendered(c) && getBox(c).width > 2));
          const colCount = cellsByRow[0].length;
          if (colCount >= 2 && cellsByRow.every(cells => cells.length === colCount)) {
            for (let col = 0; col < colCount; col++) {
              const colCells = cellsByRow.map(r => r[col]);
              const lefts = colCells.map(c => getBox(c).left);
              const rights = colCells.map(c => getBox(c).right);
              const leftPinned = Math.max(...lefts) - Math.min(...lefts) < 1.5;
              const rightPinned = Math.max(...rights) - Math.min(...rights) < 1.5;
              for (const edge of ['left', 'right'] as const) {
                if (edge === 'left' && rightPinned) continue;
                if (edge === 'right' && leftPinned) continue;
                const cells = colCells.filter(cell => {
                  if (edge !== 'right') return true;
                  return !cell.textContent?.trim() || !/^(?:start|left)$/.test(getSt(cell).textAlign);
                });
                if (cells.length < 3) continue;
                const coords = cells.map(c => edge === 'left' ? getBox(c).left : getBox(c).right);
                const expected = coords.slice().sort((a, b) => a - b)[Math.floor(coords.length / 2)];
                cells.forEach((cell, idx) => {
                  const delta = Math.abs(coords[idx] - expected);
                  if (delta >= 1 && delta <= 8) add('lane-misalignment', cell, true, `col ${col + 1} ${edge} off by ${delta.toFixed(1)}px`);
                });
              }
            }
          }
        }
      }
    }

    if (![...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) continue;
    const fgRgba = toRgba(style.color);
    if (!fgRgba || fgRgba[3] < 0.05 || parseFloat(style.fontSize) <= 0) continue;
    if (!flaggedOffToken && !onToken(fgRgba)) {
      add('off-token-color', el, true);
    }
    // Composite premultiplied text and background pixels through each opacity group.
    const ink = fgRgba.slice(0, 3).map(c => c * fgRgba[3]);
    ink.push(fgRgba[3]);
    const paper = [0, 0, 0, 0];
    let hasImageBg = false;
    for (let p: Element | null = el; p; p = p.parentElement) {
      const ps = getSt(p);
      if (paper[3] < 1 && ps.backgroundImage && ps.backgroundImage !== 'none') { hasImageBg = true; break; }
      const opacity = parseFloat(ps.opacity || '1');
      const bg = toRgba(ps.backgroundColor) ?? [0, 0, 0, 0];
      for (const pixel of [ink, paper]) {
        const weight = (1 - pixel[3]) * bg[3];
        for (let i = 0; i < 3; i++) pixel[i] = (pixel[i] + weight * bg[i]) * opacity;
        pixel[3] = (pixel[3] + weight) * opacity;
      }
    }
    if (hasImageBg || !paper[3]) continue;
    const onWhite = (pixel: number[]) => luminance(pixel[0] + 255 * (1 - pixel[3]), pixel[1] + 255 * (1 - pixel[3]), pixel[2] + 255 * (1 - pixel[3]));
    const fgLum = onWhite(ink), bgLum = onWhite(paper);
    const fontSize = parseFloat(style.fontSize), isLarge = fontSize >= 24 || (fontSize >= 18.66 && Number(style.fontWeight) >= 700);
    if ((Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05) < (isLarge ? 3 : 4.5)) add('text-contrast', el, true);
  }
  return results;
}

function advise(findings: Finding[], rule: string, src: string, note: string) {
  const detail = `${src} (${note})`;
  if (findings.length < 200 && !findings.some(f => f.rule === rule && f.detail === detail)) {
    findings.push({ rule, detail, heuristic: true });
  }
}

async function checkDialogs(page: Page, findings: Finding[]) {
  if (!await page.evaluate(() => !!document.querySelector('dialog, [role~="dialog" i], [role~="alertdialog" i]'))) return;
  // Use the browser's computed name, including labels outside the dialog and React portals.
  const tree = await page.accessibility.snapshot({ interestingOnly: false });
  const pending = tree ? [tree] : [];
  while (pending.length && findings.length < 200) {
    const node = pending.pop()!;
    if (node.children) pending.push(...node.children);
    if ((node.role !== 'dialog' && node.role !== 'alertdialog') || node.name?.trim()) continue;
    const handle = await node.elementHandle().catch(() => null);
    if (!handle) continue;
    try {
      const src = await handle.evaluate(el => el.closest('[data-chort-src]')?.getAttribute('data-chort-src') ?? el.tagName.toLowerCase());
      advise(findings, 'dialog-needs-name', src, 'label the dialog with aria-labelledby or aria-label');
    } finally { await handle.dispose(); }
  }
}

async function checkKeyboard(page: Page, findings: Finding[]) {
  const visited = await page.evaluateHandle(() => new WeakSet<Element>());
  try {
    // Include focus left by a replayed state. Bound long forms and stop on focus traps.
    for (let i = 0; i <= 16 && findings.length < 200; i++) {
      if (i) await page.keyboard.press('Tab');
      const stop = await page.evaluate(async seen => {
        const el = document.activeElement;
        if (!el || seen.has(el)) return null;
        seen.add(el);
        if (el === document.body) return {};
        const visible = () => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        // Give :focus-visible and :focus-within transitions a chance to reveal the control.
        if (!visible()) await new Promise(r => setTimeout(r, 150));
        if (document.activeElement !== el) return {};
        const src = el.closest('[data-chort-src]')?.getAttribute('data-chort-src') ?? el.tagName.toLowerCase();
        const style = getComputedStyle(el);
        return {
          src, hidden: !!el.closest('[aria-hidden="true" i]'), invisible: !visible(),
          noRing: el.matches(':focus-visible') && style.outlineStyle === 'none' && style.boxShadow === 'none',
        };
      }, visited);
      if (!stop) break;
      if (!stop.src) continue;
      if (stop.hidden) advise(findings, 'aria-hidden-focus', stop.src, 'focus reached aria-hidden content. Remove aria-hidden or make the subtree inert');
      if (stop.invisible) advise(findings, 'invisible-focus', stop.src, 'reveal the control on keyboard focus or make it inert while hidden');
      else if (stop.noRing) advise(findings, 'focus-visible', stop.src, 'No visible keyboard focus indicator');
    }
  } finally { await visited.dispose(); }
}

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
export async function withReviewBrowser<T>(fn: (browser: Browser) => Promise<T>): Promise<T> {
  const browser = await launchBrowser();
  try { return await fn(browser); }
  finally { await browser.close(); }
}

export type Clip = { x: number; y: number; width: number; height: number };
// audit runs the render checks even when format asks for a screenshot (taken first, before hover/focus probes).
export async function reviewBoard(url: URL, viewport: Board['viewports'][number], steps: Steps, format?: 'png' | 'webp', sharedBrowser?: Browser, withThumb = true, fullPage = false, maxLongEdge?: number, opts: { clip?: Clip; audit?: boolean } = {}) {
  const browser = sharedBrowser ?? await launchBrowser();
  const errors: string[] = [];
  const pendingResponses: Promise<void>[] = [];
  const httpStatuses = new Set<number>();
  const shortUrl = (raw: string) => raw.startsWith(url.origin) ? raw.slice(url.origin.length) || '/' : raw;
  try {
    return await withVettedPage(browser, url.href, viewport.width, viewport.height, async page => {
      await page.waitForSelector('html[data-chort-ready=true]', { timeout: 15000 }).catch(async () => {
        await Promise.allSettled(pendingResponses);
        throw Error(errors.join('\n') || 'Board did not mount');
      });
      async function capture() {
        let scrollHeight = viewport.height;
        if (format && (fullPage || (withThumb && steps.length === 0))) {
          scrollHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0));
        }
        const fullHeight = Math.min(8000, Math.max(viewport.height, Math.ceil(scrollHeight)));
        const shotOpts = format === 'webp' ? { type: 'webp' as const, quality: 80 } : { type: format as 'png' };
        const tall = fullPage && fullHeight > viewport.height + 4, shotHeight = tall ? fullHeight : viewport.height;
        const c = opts.clip, cx = c ? Math.min(Math.max(0, c.x), viewport.width - 1) : 0, cy = c ? Math.min(Math.max(0, c.y), shotHeight - 1) : 0;
        const area = c ? { x: cx, y: cy, width: Math.max(1, Math.min(c.width, viewport.width - cx)), height: Math.max(1, Math.min(c.height, shotHeight - cy)) } : { x: 0, y: 0, width: viewport.width, height: shotHeight };
        const scale = maxLongEdge && Math.max(area.width, area.height) > maxLongEdge ? maxLongEdge / Math.max(area.width, area.height) : 1;
        // Puppeteer drops clip.scale when it intersects the clip with the viewport, so always capture beyond it.
        const bytes = format
          ? tall || scale < 1 || c
            ? await page.screenshot({ ...shotOpts, clip: { ...area, scale }, captureBeyondViewport: true })
            : await page.screenshot(shotOpts)
          : undefined;
        // Thumbnails stay full-resolution and unclipped, so a downscaled or clipped capture is never reused for them.
        const thumbnail = format && withThumb && steps.length === 0 && !c ? format === 'webp' && !fullPage && scale === 1 ? bytes : await page.screenshot({ type: 'webp', quality: 80 }) : undefined;
        let boardThumbnail = thumbnail;
        if (thumbnail && fullHeight > viewport.height + 4) {
          boardThumbnail = fullPage && format === 'webp' && scale === 1 ? bytes : await page.screenshot({
            type: 'webp',
            quality: 80,
            clip: { x: 0, y: 0, width: viewport.width, height: fullHeight },
            captureBeyondViewport: true,
          });
        }
        return { bytes, thumbnail, boardThumbnail };
      }
      await replayBoard(page, steps);
      const audit = !format || opts.audit;
      const shot = format && audit ? await capture() : undefined;
      const findings: Finding[] = audit ? await page.evaluate(inspectBoard) : [];
      if (audit) {
        // Measured text collisions are bounded (600 runs, 12 reported); a throwing probe must not hide the other checks.
        const crowd = await page.evaluate(findTextCrowding, 'body').catch(() => {
          findings.push({rule:'text-crowding', detail:'Text overlap check unavailable', heuristic:true});
          return { items: [], total: 0 };
        });
        for (const c of crowd.items) findings.push({ rule: c.kind === 'overlap' ? 'text-overlap' : 'text-crowding', detail: describeCrowd(c), heuristic: c.kind === 'touch' });
        if (crowd.total > crowd.items.length) findings.push({ rule: 'text-crowding', detail: `${crowd.total - crowd.items.length} more text collisions not listed`, heuristic: true });
      }
      if (audit) {
        await checkDialogs(page, findings);
        if (steps.length === 0) {
          // Probe up to 8 visible interactive controls for hover-induced layout jumps (ignores GPU transforms).
          const handles = await page.$$('body :is(button,summary,a[href],[role="button"],[role="tab"])');
          const seenSrc = new Set<string>();
          let probed = 0;
          for (const handle of handles) {
            if (probed >= 8) break;
            try {
              const before = await handle.evaluate(el => {
                if (!(el instanceof HTMLElement) || !el.getClientRects().length || el.closest('[aria-hidden="true"]')) return null;
                const r = el.getBoundingClientRect();
                if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) return null;
                const src = el.closest('[data-chort-src]')?.getAttribute('data-chort-src') ?? el.tagName.toLowerCase();
                const isFlowSib = (c: Element): c is HTMLElement => {
                  if (c === el || !(c instanceof HTMLElement) || !c.getClientRects().length || c.closest('[aria-hidden="true"]')) return false;
                  const cs = getComputedStyle(c);
                  return (cs.position === 'static' || cs.position === 'relative') && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') >= 0.05;
                };
                const sibs = [...(el.parentElement?.children ?? [])].filter(isFlowSib)
                  .slice(0, 12).map(c => { const sr = c.getBoundingClientRect(); return [sr.left + scrollX, sr.top + scrollY, sr.width, sr.height]; });
                return { src, ow: el.offsetWidth, oh: el.offsetHeight, sibs };
              });
              if (!before || seenSrc.has(before.src + ':' + before.ow)) continue;
              seenSrc.add(before.src + ':' + before.ow);
              probed++;
              await handle.hover();
              const shift = await handle.evaluate((el, prev) => new Promise<number>(resolve => requestAnimationFrame(() => {
                if (!(el instanceof HTMLElement)) { resolve(0); return; }
                let maxDelta = Math.max(Math.abs(el.offsetWidth - prev.ow), Math.abs(el.offsetHeight - prev.oh));
                const sibs = [...(el.parentElement?.children ?? [])].filter(c => {
                  if (c === el || !(c instanceof HTMLElement) || !c.getClientRects().length || c.closest('[aria-hidden="true"]')) return false;
                  const cs = getComputedStyle(c);
                  return (cs.position === 'static' || cs.position === 'relative') && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') >= 0.05;
                }).slice(0, 12);
                for (let i = 0; i < Math.min(sibs.length, prev.sibs.length); i++) {
                  const sr = sibs[i].getBoundingClientRect();
                  const p = prev.sibs[i];
                  maxDelta = Math.max(maxDelta, Math.abs(sr.left + scrollX - p[0]), Math.abs(sr.top + scrollY - p[1]), Math.abs(sr.width - p[2]), Math.abs(sr.height - p[3]));
                }
                resolve(maxDelta);
              })), before);
              if (shift >= 1) findings.push({ rule: 'hover-layout-shift', detail: `${before.src} (shifted layout by ${shift.toFixed(1)}px on hover)`, heuristic: true });
              await page.mouse.move(0, 0).catch(() => {});
              await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => r()))).catch(() => {});
            } catch { /* element detached or unhoverable */ }
          }
          for (const handle of handles) await handle.dispose().catch(() => {});
        }
        await checkKeyboard(page, findings);
      }
      const { bytes, thumbnail, boardThumbnail } = shot ?? (format ? await capture() : {});
      await Promise.allSettled(pendingResponses);
      return { errors, findings, bytes, thumbnail, boardThumbnail };
    }, page => {
      page.on('response', res => {
        const status = res.status();
        if (status < 400 || errors.length >= 64) return;
        httpStatuses.add(status);
        const path = shortUrl(res.url());
        pendingResponses.push(res.text().then(raw => raw.replace(/\s+/g, ' ').trim().slice(0, 300), () => '').then(body => {
          if (errors.length < 64) errors.push(`HTTP ${status} ${path}${body ? ': ' + body : ''}`);
        }));
      });
      page.on('requestfailed', req => {
        const reason = req.failure()?.errorText;
        if (!reason || reason === 'net::ERR_ABORTED' || errors.length >= 64) return;
        errors.push(`Failed ${shortUrl(req.url())}: ${reason}`);
      });
      page.on('console', msg => {
        if (msg.type() !== 'error' || errors.length >= 64) return;
        const text = msg.text().slice(0, 2000);
        const m = /^Failed to load resource: the server responded with a status of (\d+)/.exec(text);
        if (m && httpStatuses.has(Number(m[1]))) return;
        errors.push(text);
      });
      page.on('pageerror', e => { if (errors.length < 64) errors.push(String(e).slice(0,2000)); });
    }, true);
  } finally { if (!sharedBrowser) await browser.close(); }
}

// Lays capture tiles out in a labelled grid (one column per distinct tile width, i.e. per viewport in a states x widths matrix).
export async function stitchMatrix(tiles: { label: string; bytes: Uint8Array; width: number; height: number }[], format: 'png' | 'webp', sharedBrowser?: Browser): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  if (!tiles.length) throw Error('Matrix needs at least one tile');
  const esc = (s: string) => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
  const cols = new Set(tiles.map(t => t.width)).size;
  const browser = sharedBrowser ?? await launchBrowser();
  let sheet: Page | undefined;
  try {
    sheet = await browser.newPage();
    await sheet.setViewport({ width: 1600, height: 1200, deviceScaleFactor: 1 });
    await sheet.setContent(`<!doctype html><html><head><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { background: #0A0A0A; display: inline-block; padding: 24px; }
      .grid { display: grid; grid-template-columns: repeat(${cols}, max-content); gap: 24px; align-items: start; }
      .tile { display: flex; flex-direction: column; border-radius: 4px; overflow: hidden; box-shadow: 0 0 0 1px #EDEDED24; }
      .label { width: 0; min-width: 100%; height: 28px; padding: 0 10px; background: #171717; color: #EDEDED; font: 500 12px/28px ui-monospace, SFMono-Regular, Menlo, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      img { display: block; }
    </style></head><body><div class="grid">${tiles.map(t => `<div class="tile"><div class="label">${esc(t.label)}</div><img src="data:image/png;base64,${Buffer.from(t.bytes).toString('base64')}" width="${t.width}" height="${t.height}"></div>`).join('')}</div></body></html>`, { waitUntil: 'load' });
    const rect = await sheet.evaluate(() => {
      const b = document.body.getBoundingClientRect();
      return { x: b.x, y: b.y, width: Math.ceil(b.width), height: Math.ceil(b.height) };
    });
    // Cap width at 2400px and height at 8000px so the sheet stays readable by image-limited agents.
    const ratio = Math.min(1, 2400 / rect.width, 8000 / rect.height);
    await sheet.setViewport({ width: 1600, height: 1200, deviceScaleFactor: ratio });
    const bytes = new Uint8Array(await sheet.screenshot({ type: format, ...(format === 'webp' && { quality: 85 }), clip: { ...rect, scale: 1 }, captureBeyondViewport: true }));
    return { bytes, width: Math.round(rect.width * ratio), height: Math.round(rect.height * ratio) };
  } finally {
    await sheet?.close().catch(() => {});
    if (!sharedBrowser) await browser.close();
  }
}
