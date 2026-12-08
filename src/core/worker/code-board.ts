import { launchBrowser } from './browser.ts';
import { withVettedPage } from './snapshot.ts';
import type { Board, Steps } from '../code/manifest.ts';

type Finding = { rule: string; detail: string; heuristic?: boolean };
function inspectBoard(): Finding[] {
  const results: Finding[] = [];
  const add = (rule: string, node: Element, heuristic = false) => {
    if (results.length < 200) results.push({ rule, detail: node.closest('[data-chort-src]')?.getAttribute('data-chort-src') ?? node.tagName.toLowerCase(), heuristic });
  };
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth + 1) add('horizontal-overflow', root);
  for (const font of document.fonts) if (font.status === 'error') results.push({ rule: 'font-load', detail: font.family });
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const toRgba = (color: string): [number, number, number, number] | null => {
    if (!ctx || !color || color === 'transparent' || color === 'none') return null;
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
  const luminance = (r: number, g: number, b: number) => {
    const ch = [r, g, b].map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return ch[0]*0.2126 + ch[1]*0.7152 + ch[2]*0.722;
  };
  const blend = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
    const a = fg[3];
    return [fg[0]*a + bg[0]*(1-a), fg[1]*a + bg[1]*(1-a), fg[2]*a + bg[2]*(1-a)];
  };
  for (const el of document.querySelectorAll<HTMLElement>('#root *')) {
    if (!el.getClientRects().length) continue;
    const style = getComputedStyle(el);
    if (el.clientWidth > 2 && el.clientHeight > 2 && el.scrollWidth > el.clientWidth + 2 &&
        ['hidden','clip'].includes(style.overflowX) && style.textOverflow !== 'ellipsis' &&
        !el.matches('svg,img,video,canvas,picture') && !el.closest('[aria-hidden="true"]') && el.innerText?.trim()) {
      add('clipped-content', el, true);
    }
    if (el.matches('button,a[href],input:not([type=hidden]),select,textarea,[role=button]')) {
      const labelled = el.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent).join('').trim();
      const labels = (el as HTMLInputElement).labels;
      if (!(labelled || el.getAttribute('aria-label')?.trim() || el.textContent?.trim() || el.title || el.getAttribute('alt') || (labels && [...labels].some(l => l.textContent?.trim())))) add('accessible-name',el);
    }
    if (![...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) continue;
    const fgRgba = toRgba(style.color);
    if (!fgRgba || fgRgba[3] < 0.05 || parseFloat(style.fontSize) <= 0) continue;
    if (tokenRgbs.length && !tokenRgbs.some(([r, g, b]) => Math.abs(fgRgba[0]-r) <= 4 && Math.abs(fgRgba[1]-g) <= 4 && Math.abs(fgRgba[2]-b) <= 4)) {
      add('off-token-color', el, true);
    }
    let opacity = 1, hasImageBg = false;
    const layers: [number, number, number, number][] = [];
    for (let p: Element | null = el; p; p = p.parentElement) {
      const ps = getComputedStyle(p);
      opacity *= parseFloat(ps.opacity || '1');
      if (ps.backgroundImage && ps.backgroundImage !== 'none') { hasImageBg = true; break; }
      const bg = toRgba(ps.backgroundColor);
      if (bg && bg[3] > 0) {
        layers.push(bg);
        if (bg[3] >= 0.995) break;
      }
    }
    if (opacity < 0.05 || hasImageBg || !layers.length) continue;
    let bgRgb: [number, number, number] = [255, 255, 255];
    for (let i = layers.length - 1; i >= 0; i--) bgRgb = blend(layers[i], bgRgb);
    const fgRgb = fgRgba[3] < 0.995 ? blend(fgRgba, bgRgb) : [fgRgba[0], fgRgba[1], fgRgba[2]] as [number, number, number];
    const fgLum = luminance(fgRgb[0], fgRgb[1], fgRgb[2]), bgLum = luminance(bgRgb[0], bgRgb[1], bgRgb[2]);
    const fontSize = parseFloat(style.fontSize), isLarge = fontSize >= 24 || (fontSize >= 18.66 && Number(style.fontWeight) >= 700);
    if ((Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05) < (isLarge ? 3 : 4.5)) add('text-contrast', el, true);
  }
  return results;
}

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
export async function withReviewBrowser<T>(fn: (browser: Browser) => Promise<T>): Promise<T> {
  const browser = await launchBrowser();
  try { return await fn(browser); }
  finally { await browser.close(); }
}

export async function reviewBoard(url: URL, viewport: Board['viewports'][number], steps: Steps, format?: 'png' | 'webp', sharedBrowser?: Browser, withThumb = true, fullPage = false) {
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
      const ready = () => page.evaluate(async () => {
        const host = window as Window & { __chortReady?: () => Promise<void> };
        let timer = 0;
        try {
          await Promise.race([Promise.all([document.fonts.ready, host.__chortReady?.()]), new Promise<never>((_, reject) => {
            timer = window.setTimeout(() => reject(Error('Board readiness timed out')), 5000);
          })]);
        } finally { clearTimeout(timer); }
      });
      await ready();
      const start = Date.now();
      for (const step of steps) {
        if ('at' in step) { await new Promise(resolve => setTimeout(resolve, Math.max(0, step.at - (Date.now() - start)))); continue; }
        if ('key' in step) { await page.keyboard.press(step.key as Parameters<typeof page.keyboard.press>[0]); continue; }
        const selector = Object.values(step)[0];
        await page.waitForSelector(selector, { visible: true, timeout: 3000 });
        if ('hover' in step) await page.hover(selector);
        if ('click' in step) await page.click(selector);
        if ('focus' in step) await page.focus(selector);
      }
      await ready();
      const findings = format ? [] : await page.evaluate(inspectBoard);
      if (!format) {
        await page.keyboard.press('Tab');
        const invisible = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body || !el.matches(':focus-visible')) return false;
          const style = getComputedStyle(el);
          return style.outlineStyle === 'none' && style.boxShadow === 'none';
        });
        if (invisible) findings.push({ rule: 'focus-visible', detail: 'No visible keyboard focus indicator', heuristic: true });
      }
      let scrollHeight = viewport.height;
      if (format && (fullPage || (withThumb && steps.length === 0))) {
        scrollHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0));
      }
      const fullHeight = Math.min(8000, Math.max(viewport.height, Math.ceil(scrollHeight)));
      const shotOpts = format === 'webp' ? { type: 'webp' as const, quality: 80 } : { type: format as 'png' };
      const bytes = format
        ? fullPage && fullHeight > viewport.height + 4
          ? await page.screenshot({ ...shotOpts, clip: { x: 0, y: 0, width: viewport.width, height: fullHeight }, captureBeyondViewport: true })
          : await page.screenshot(shotOpts)
        : undefined;
      const thumbnail = format && withThumb && steps.length === 0 ? format === 'webp' && !fullPage ? bytes : await page.screenshot({ type: 'webp', quality: 80 }) : undefined;
      let boardThumbnail = thumbnail;
      if (thumbnail && fullHeight > viewport.height + 4) {
        boardThumbnail = fullPage && format === 'webp' ? bytes : await page.screenshot({
          type: 'webp',
          quality: 80,
          clip: { x: 0, y: 0, width: viewport.width, height: fullHeight },
          captureBeyondViewport: true,
        });
      }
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
