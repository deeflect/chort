import type { Page } from './browser.ts';
import type { Steps } from '../../shared/code.ts';

export async function replayBoard(page: Page, steps: Steps) {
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
  // Interaction captures show the settled state; a trailing `at` asks for that exact moment, and paused or infinite motion is left alone.
  if (steps.length && !('at' in steps[steps.length - 1])) await page.evaluate(async () => {
    for (let pass = 0; pass < 3; pass++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const finite = document.getAnimations().filter(a => (a instanceof CSSTransition || a instanceof CSSAnimation) &&
        a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime));
      if (!finite.length) return;
      for (const a of finite) try { a.finish(); } catch { /* zero playback rate */ }
    }
  });
  await ready();
}
