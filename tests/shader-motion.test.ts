import { expect, it } from 'vitest';
import { createServer } from 'vite';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { defaultLayer } from '../src/shared/shader.ts';
import type { Motion } from '../src/shared/types.ts';

it('plays both twists in either edit order and rests on the design between them', async () => {
  const vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  const browser = await launchBrowser();
  try {
    await vite.listen();
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}/worker.html`);
    const values = await page.evaluate(async shader => {
      const { MotionPlayer } = await (new Function('return import("/render/motion.ts")'))();
      const player = new MotionPlayer(), el = document.createElement('div');
      const first: Motion = { effect: 'control', control: 'twist', from: 0, start: 1, duration: 1, ease: 'linear' };
      const second = { ...first, start: 3, from: 2 };
      return [[first, second], [second, first]].map(motion => {
        const node = { id: 'ribbon', shader, motion };
        return [0, 1.5, 2, 3, 3.5, 4, 1].map(seconds => {
          player.seek(node, el, seconds);
          return player.shader(node).params.twist;
        });
      });
    }, { ...defaultLayer('glass-ribbon'), params: { twist: 1 } });
    for (const order of values) expect(order).toEqual([0, 0.5, 1, 2, 1.5, 1, 0]);
  } finally { await browser.close(); await vite.close(); }
}, 30_000);
