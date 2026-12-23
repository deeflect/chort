import { expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Operation } from '../src/shared/ops.ts';

it('snaps real ruler drags to visible rendered bounds and preserves guide ownership', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'chort-guide-snap-'));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  await new Promise<void>(resolve => probe.close(() => resolve()));
  if (!address || typeof address === 'string') throw Error('Test port unavailable');
  let app: Awaited<ReturnType<typeof createApplication>> | undefined;
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    app = await createApplication({ workspace, port: address.port });
    const { file } = await app.files.create('Guide snap');
    const { store } = await app.open.get(file);
    const pageId = Object.keys(store.snapshot().pages)[0];
    const commit = (op: Operation) => store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), op);
    const { created: [board] } = await commit({ name: 'insertNodes', args: { parent: pageId, nodes: [{
      type: 'frame', name: 'Board', styles: [['left', '180px'], ['top', '100px'], ['width', '420px'], ['height', '270px']], children: [
        { type: 'frame', name: 'Flex', styles: [['display', 'flex'], ['gap', '17px'], ['padding', '25px 41px'], ['transform', 'translate(21px, 13px)']], children: [
          { type: 'frame', name: 'Spacer', styles: [['width', '31px'], ['height', '30px']] },
          { type: 'frame', name: 'Target', styles: [['width', '80px'], ['height', '50px']] },
        ] },
        { type: 'frame', name: 'Hidden', styles: [['position', 'absolute'], ['left', '260px'], ['top', '160px'], ['width', '100px'], ['height', '50px'], ['visibility', 'hidden']], children: [
          { type: 'frame', name: 'Hidden child', styles: [['margin-left', '9px'], ['width', '21px'], ['height', '20px']] },
        ] },
      ],
    }] } });
    const target = Object.values(store.snapshot().nodes).find(node => node.name === 'Target')!.id;
    const hidden = Object.values(store.snapshot().nodes).find(node => node.name === 'Hidden child')!.id;
    browser = await launchBrowser();
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluateOnNewDocument(active => {
      localStorage.setItem('chort.ui', JSON.stringify({ manualEditing: true, tabs: [active], active }));
      localStorage.setItem('chort.view', JSON.stringify({ rulers: true, snap: true }));
    }, file);
    await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
    await page.waitForSelector('.ruler.is-left');
    await page.waitForSelector(`[data-artboard-id="${board}"]`);
    const { created: [far] } = await commit({ name: 'insertNodes', args: { parent: pageId, nodes: [{
      type: 'frame', name: 'Offscreen', styles: [['left', '20000px'], ['top', '20000px'], ['width', '100px'], ['height', '100px']], children: [
        { type: 'frame', name: 'Offscreen child', styles: [['width', '25px'], ['height', '25px']] },
      ],
    }] } });
    await page.waitForSelector(`[data-artboard-id="${far}"]`);
    const geometry = await page.evaluate(({ board, target, hidden, far }) => {
      const view = document.querySelector('.viewport')!.getBoundingClientRect();
      const host = document.querySelector<HTMLElement>(`[data-artboard-id="${board}"]`)!;
      const layer = host.shadowRoot!.querySelector(`[data-node-id="${target}"]`)!;
      const hiddenLayer = host.shadowRoot!.querySelector(`[data-node-id="${hidden}"]`)!;
      const offscreen = document.querySelector(`[data-artboard-id="${far}"]`)!.shadowRoot!.querySelectorAll('[data-node-id]')[1];
      const box = host.getBoundingClientRect(), rect = layer.getBoundingClientRect();
      const zoom = new DOMMatrixReadOnly(document.querySelector<HTMLElement>('.editor-canvas')!.style.transform).a;
      const reads = document.documentElement.dataset;
      for (const [name, el] of [['visibleReads', layer], ['offscreenReads', offscreen]] as const) {
        const measure = el.getBoundingClientRect.bind(el);
        reads[name] = '0';
        el.getBoundingClientRect = () => { reads[name] = String(Number(reads[name]) + 1); return measure(); };
      }
      return { leftRuler: view.left + 9, topRuler: view.top + 9, boardX: host.offsetLeft, boardY: box.top,
        boardLeft: box.left, y: rect.top + rect.height / 2, edge: rect.left, center: rect.left + rect.width / 2,
        hidden: hiddenLayer.getBoundingClientRect().left, zoom };
    }, { board, target, hidden, far });
    const { leftRuler, topRuler, boardX, boardY, boardLeft, y, edge, center, zoom } = geometry;
    const localX = (x: number) => Math.round((x - boardLeft) / zoom);
    const localY = (screenY: number) => Math.round((screenY - boardY) / zoom);
    const preview = async (value: number) => {
      await expect.poll(() => page.$eval('.mark-pill', el => el.textContent).catch(() => null)).toBe(String(value));
    };
    const start = async (x: number, y: number) => { await page.mouse.move(x, y); await page.mouse.down(); };
    const startGuide = async (x: number) => {
      await page.waitForFunction((x, y) => {
        const guide = document.elementFromPoint(x, y);
        return guide?.matches('.guide-hit.is-x') && Math.abs(guide.getBoundingClientRect().left - x) < 1;
      }, { timeout: 3_000 }, x, y);
      await start(x, y);
    };
    const writes = () => store.snapshot().nodes[board].guides;

    await start(leftRuler, y);
    await page.mouse.move(edge + 9, y);
    await preview(localX(edge + 9));
    await page.mouse.move(edge + 5, y, { steps: 3 });
    await preview(localX(edge));
    const reads = () => page.evaluate(() => [document.documentElement.dataset.visibleReads, document.documentElement.dataset.offscreenReads]);
    expect(await reads()).toEqual(['1', '0']);
    await page.mouse.up();
    await expect.poll(writes).toEqual([{ axis: 'x', at: localX(edge) }]);

    await startGuide(edge);
    await page.keyboard.down('Control');
    await page.mouse.move(center + 4, y);
    await preview(localX(center + 4));
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect.poll(writes).toEqual([{ axis: 'x', at: localX(center + 4) }]);

    await startGuide(center + 4);
    await page.mouse.move(center + 4, y + 1);
    await preview(localX(center));
    await commit({ name: 'setStyles', args: { ids: [target], set: [['transform', 'translateX(7px)']] } });
    await preview(localX(center) + 7);
    await page.mouse.up();
    await expect.poll(writes).toEqual([{ axis: 'x', at: localX(center) + 7 }]);

    await startGuide(center + 7 * zoom);
    await page.mouse.move(leftRuler, y);
    await page.waitForSelector('.ruler-guide.is-removing');
    await page.mouse.up();
    await expect.poll(writes).toBeUndefined();

    await start(leftRuler, y);
    await page.mouse.move(geometry.hidden + 4, y);
    await preview(localX(geometry.hidden + 4));
    await page.mouse.up();
    await expect.poll(writes).toEqual([{ axis: 'x', at: localX(geometry.hidden + 4) }]);

    await start(center, topRuler);
    await page.mouse.move(center, y - 4);
    await preview(localY(y));
    await page.mouse.up();
    await expect.poll(writes).toContainEqual({ axis: 'y', at: localY(y) });

    await start(leftRuler, boardY - 10);
    await page.mouse.move(edge + 7 * zoom + 5, boardY - 10);
    await preview(boardX + localX(edge) + 7);
    await page.mouse.up();
    await expect.poll(() => store.snapshot().pages[pageId].guides).toEqual([{ axis: 'x', at: boardX + localX(edge) + 7 }]);
    expect((await reads())[1]).toBe('0');
  } finally {
    await browser?.close();
    await app?.close();
    await rm(workspace, { recursive: true, force: true });
  }
}, 30_000);
