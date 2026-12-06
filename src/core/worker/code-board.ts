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
  const tokens = new Set<string>();
  const probe = document.createElement('span');
  probe.hidden = true;
  document.body.append(probe);
  const palette = getComputedStyle(root);
  for (const key of palette) if (key.startsWith('--color-')) {
    probe.style.color = 'var('+key+')';
    tokens.add(getComputedStyle(probe).color);
  }
  probe.remove();
  const luminance = (color: string) => {
    const match = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color);
    if (!match) return null;
    const channels = match.slice(1).map(c => Number(c) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return channels[0]*0.2126 + channels[1]*0.7152 + channels[2]*0.0722;
  };
  for (const el of document.querySelectorAll<HTMLElement>('#root *')) {
    if (!el.getClientRects().length) continue;
    const style = getComputedStyle(el);
    if (el.clientWidth && el.scrollWidth > el.clientWidth + 1 && ['hidden','clip'].includes(style.overflowX)) add('clipped-content',el,true);
    if (el.matches('button,a[href],input:not([type=hidden]),select,textarea,[role=button]')) {
      const labelled = el.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent).join('').trim();
      const labels = (el as HTMLInputElement).labels;
      if (!(labelled || el.getAttribute('aria-label')?.trim() || el.textContent?.trim() || el.title || el.getAttribute('alt') || (labels && [...labels].some(l => l.textContent?.trim())))) add('accessible-name',el);
    }
    if (![...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) continue;
    if (tokens.size && !tokens.has(style.color)) add('off-token-color',el,true);
    const fg = luminance(style.color);
    let bg: number | null = null;
    for (let p: Element | null = el; p && bg === null; p = p.parentElement) bg = luminance(getComputedStyle(p).backgroundColor);
    if (fg !== null && bg !== null && (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05) < (parseFloat(style.fontSize) >= 24 ? 3 : 4.5)) add('text-contrast',el,true);
  }
  return results;
}

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
export async function withReviewBrowser<T>(fn: (browser: Browser) => Promise<T>): Promise<T> {
  const browser = await launchBrowser();
  try { return await fn(browser); }
  finally { await browser.close(); }
}

export async function reviewBoard(url: URL, viewport: Board['viewports'][number], steps: Steps, format?: 'png' | 'webp', sharedBrowser?: Browser) {
  const browser = sharedBrowser ?? await launchBrowser();
  const errors: string[] = [];
  try {
    return await withVettedPage(browser, url.href, viewport.width, viewport.height, async page => {
      await page.waitForSelector('html[data-chort-ready=true]', { timeout: 15000 }).catch(() => { throw Error(errors.join('\n') || 'Board did not mount'); });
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
      const bytes = format ? await page.screenshot(format === 'webp' ? { type: 'webp', quality: 80 } : { type: format }) : undefined;
      const thumbnail = format && steps.length === 0 ? format === 'webp' ? bytes : await page.screenshot({ type: 'webp', quality: 80 }) : undefined;
      return { errors, findings, bytes, thumbnail };
    }, page => {
      page.on('console', msg => { if (msg.type() === 'error' && errors.length < 64) errors.push(msg.text().slice(0,2000)); });
      page.on('pageerror', e => { if (errors.length < 64) errors.push(String(e).slice(0,2000)); });
    }, true);
  } finally { if (!sharedBrowser) await browser.close(); }
}
