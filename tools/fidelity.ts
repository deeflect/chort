import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

const flag = (name: string, fallback: string) => process.argv[process.argv.indexOf(name) + 1] && process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback;
const input = resolve(flag('--input', 'fixtures/corpus'));
const sample = Number(flag('--sample', '500'));
const seed = Number(flag('--seed', '1'));
const output = flag('--out', '/tmp/chort-fidelity.json');
const threshold = 0.01;
const debug = flag('--debug-dir', '');
const selfCheck = process.argv.includes('--self-check');
const fontFaces = `@font-face{font-family:"Instrument Serif";font-weight:400;src:url('/assets/fixture-fonts/instrument-serif-latin-400-normal.woff2') format('woff2')}@font-face{font-family:"Inter-Regular";font-weight:400;src:url('/assets/fixture-fonts/inter-latin-400-normal.woff2') format('woff2')}@font-face{font-family:"Inter-Medium";font-weight:500;src:url('/assets/fixture-fonts/inter-latin-500-normal.woff2') format('woff2')}@font-face{font-family:"Inter";font-weight:400;src:url('/assets/fixture-fonts/inter-latin-400-normal.woff2') format('woff2')}@font-face{font-family:"Inter";font-weight:500;src:url('/assets/fixture-fonts/inter-latin-500-normal.woff2') format('woff2')}`;
const compare = (first: Buffer, second: Buffer): number => {
  const a = PNG.sync.read(first), b = PNG.sync.read(second);
  return a.width === b.width && a.height === b.height ? pixelmatch(a.data, b.data, null, a.width, a.height, { threshold: 0.1, includeAA: false }) / (a.width * a.height) : 1;
};
let random = seed;
const next = () => { random = (random * 1664525 + 1013904223) >>> 0; return random / 2 ** 32; };

const files = (await readdir(input)).filter(name => name.endsWith('.html')).sort();
for (let i = files.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [files[i], files[j]] = [files[j], files[i]]; }
const chosen = sample === 0 ? files : files.slice(0, sample);
const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false } });
await server.listen();
const port = (server.httpServer!.address() as { port: number }).port;
const browser = await launchBrowser();
const page = await browser.newPage();
await page.setViewport({ width: 1100, height: 800, deviceScaleFactor: 1 });
await page.setRequestInterception(true);
page.on('request', request => { const url = request.url(); if (url.startsWith(`http://127.0.0.1:${port}/`) || url.startsWith('data:')) request.continue(); else request.abort(); });
await gotoWorker(page, `http://127.0.0.1:${port}/worker.html`);
const results: { file: string; diff?: number; reason?: string }[] = [];
try {
  for (const file of chosen) {
    try {
    const source = await readFile(resolve(input, file), 'utf8');
    if (/<x-(?:paper-)?clone\b/i.test(source)) { results.push({ file, reason: 'clone' }); continue; }
    const html = source.replace(/paper-asset:[^"'\s)]+/g, 'assets/placeholder.png');
    const status = await page.evaluate(async (html, fontFaces) => {
      const raw = document.getElementById('raw') ?? document.createElement('iframe');
      raw.id = 'raw'; raw.setAttribute('sandbox', 'allow-same-origin'); raw.style.cssText = 'border:0;width:800px;height:600px;position:absolute;left:0;top:0;background:white';
      document.body.append(raw);
      const normalized = window.chortWorker.normalize(html, { parent: 'p', mode: 'insert-children' });
      (raw as HTMLIFrameElement).srcdoc = `<style>html,body{margin:0}body{position:relative;width:800px;min-height:600px}h1,h2,h3,h4,h5,h6,p,button,li,ul,ol,section,article,header,footer,main,nav,aside,label,form{all:unset;display:block}${fontFaces}</style>${html}`;
      await new Promise(resolve => raw.addEventListener('load', resolve, { once: true }));
      let id = 0;
      const nodes: Record<string, any> = {};
      const add = (item: any, parent: string) => {
        const key = `n${++id}`;
        nodes[key] = { ...item, id: key, parent, order: String(id).padStart(6, '0') };
        delete nodes[key].children;
        for (const child of item.children ?? []) add(child, key);
      };
      nodes.a = { id: 'a', type: 'frame', name: 'Artboard', parent: 'p', order: '0', styles: [['position', 'relative'], ['width', '800px'], ['min-height', '600px']] };
      for (const item of normalized.nodes) add(item, 'a');
      window.chortWorker.mount({ schema: 2, nextId: id + 1, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, nodes, tokens: {}, tokenMeta: {}, comments: {} }, { fontFaces });
      const host = document.querySelector<HTMLElement>('[data-artboard-id]')!;
      host.style.left = '0px'; host.style.top = '0px';
      const root = host.shadowRoot!.querySelector<HTMLElement>('[data-node-id]')!;
      const rawDocument = (raw as HTMLIFrameElement).contentDocument!;
      const rawRoot = rawDocument.body.firstElementChild as HTMLElement | null;
      await Promise.all([document.fonts.ready, rawDocument.fonts.ready]);
      await Promise.all([...host.shadowRoot!.querySelectorAll('img'), ...rawDocument.images].map(image => image.decode().catch(() => {})));
      await new Promise(resolve => requestAnimationFrame(resolve));
      const size = { width: Math.ceil(Math.max(root.getBoundingClientRect().width, root.scrollWidth, rawRoot?.getBoundingClientRect().width ?? 0, rawDocument.body.scrollWidth, 1)), height: Math.ceil(Math.max(root.getBoundingClientRect().height, root.scrollHeight, rawRoot?.getBoundingClientRect().height ?? 0, rawDocument.body.scrollHeight, 1)) };
      raw.style.width = `${size.width}px`; raw.style.height = `${size.height}px`;
      document.getElementById('world')!.style.display = 'none';
      return size;
    }, html, fontFaces);
    const oversized = status.width > 4096 || status.height > 4096;
    await page.setViewport({ width: Math.max(1100, Math.min(4096, status.width)), height: Math.max(800, Math.min(4096, status.height)), deviceScaleFactor: 1 });
    let raw: Uint8Array | undefined, rendered: Uint8Array | undefined, diff: number;
    if (oversized) {
      let changed = 0, pixels = 0;
      let farTile: Uint8Array | undefined;
      for (let y = 0; y < status.height; y += 2048) for (let x = 0; x < status.width; x += 2048) {
        const clip = { x, y, width: Math.min(2048, status.width - x), height: Math.min(2048, status.height - y) };
        const rawTile = await page.screenshot({ clip, captureBeyondViewport: true });
        await page.evaluate(() => { (document.getElementById('raw') as HTMLElement).style.display = 'none'; document.getElementById('world')!.style.display = ''; });
        const renderedTile = await page.screenshot({ clip, captureBeyondViewport: true });
        if (selfCheck && file === 'tile.html' && x >= 4096 && y === 0) farTile = renderedTile;
        changed += compare(Buffer.from(rawTile), Buffer.from(renderedTile)) * clip.width * clip.height;
        pixels += clip.width * clip.height;
        await page.evaluate(() => { (document.getElementById('raw') as HTMLElement).style.display = ''; document.getElementById('world')!.style.display = 'none'; });
      }
      diff = changed / pixels;
      if (selfCheck && file === 'tile.html') {
        const farClip = { x: 4096, y: 0, width: status.width - 4096, height: Math.min(2048, status.height) };
        const defect = await page.evaluate(() => {
          const shadow = document.querySelector('[data-artboard-id]')!.shadowRoot!;
          const red = Array.from(shadow.querySelectorAll<HTMLElement>('[data-node-id]')).find(element => getComputedStyle(element).backgroundColor === 'rgb(255, 0, 0)');
          if (!red) return false;
          red.style.display = 'none';
          document.getElementById('raw')!.style.display = 'none';
          document.getElementById('world')!.style.display = '';
          return true;
        });
        if (!defect || !farTile) throw Error('Far-tile fixture missing');
        const mutated = await page.screenshot({ clip: farClip, captureBeyondViewport: true });
        if (debug) { await writeFile(resolve(debug, 'tile.far.rendered.png'), farTile); await writeFile(resolve(debug, 'tile.far.mutated.png'), mutated); }
        const local = compare(Buffer.from(farTile), Buffer.from(mutated));
        const areaWeighted = local * farClip.width * farClip.height / (status.width * status.height);
        if (diff > threshold || areaWeighted <= threshold) throw Error(`Far-tile fidelity self-check failed: ${JSON.stringify({ diff, local, areaWeighted })}`);
        console.log(`tile self-check ${JSON.stringify({ exact: diff, local, areaWeighted })}`);
      }
    } else {
      raw = await page.screenshot({ clip: { x: 0, y: 0, width: status.width, height: status.height }, captureBeyondViewport: true });
      await page.evaluate(() => { (document.getElementById('raw') as HTMLElement).style.display = 'none'; document.getElementById('world')!.style.display = ''; });
      rendered = await page.screenshot({ clip: { x: 0, y: 0, width: status.width, height: status.height }, captureBeyondViewport: true });
      if (debug) { await writeFile(resolve(debug, `${file}.raw.png`), raw); await writeFile(resolve(debug, `${file}.rendered.png`), rendered); }
      diff = compare(Buffer.from(raw), Buffer.from(rendered));
    }
    if (selfCheck && file === 'recipe.html' && raw && rendered) {
      const exact = compare(Buffer.from(rendered), Buffer.from(rendered));
      await page.evaluate(() => {
        const shadow = document.querySelector('[data-artboard-id]')!.shadowRoot!;
        const card = Array.from(shadow.querySelectorAll<HTMLElement>('[data-node-id]')).find(element => getComputedStyle(element).backgroundColor === 'rgb(239, 230, 210)');
        if (!card) throw new Error('Recipe card not found');
        card.style.display = 'none';
      });
      const missingCard = compare(Buffer.from(rendered), Buffer.from(await page.screenshot({ clip: { x: 0, y: 0, width: status.width, height: status.height }, captureBeyondViewport: true })));
      await page.evaluate(() => {
        const shadow = document.querySelector('[data-artboard-id]')!.shadowRoot!;
        const card = Array.from(shadow.querySelectorAll<HTMLElement>('[data-node-id]')).find(element => getComputedStyle(element).backgroundColor === 'rgb(239, 230, 210)')!;
        card.style.display = '';
        const recipe = shadow.querySelector<HTMLElement>('[data-node-id] > [data-node-id]')!;
        recipe.style.backgroundColor = 'black';
      });
      const changedColor = compare(Buffer.from(rendered), Buffer.from(await page.screenshot({ clip: { x: 0, y: 0, width: status.width, height: status.height }, captureBeyondViewport: true })));
      const image = PNG.sync.read(Buffer.from(rendered));
      const changedDimensions = compare(Buffer.from(rendered), PNG.sync.write(new PNG({ width: image.width - 1, height: image.height })));
      if (exact !== 0 || missingCard <= threshold || changedColor <= threshold || changedDimensions !== 1) throw new Error(`Fidelity self-check failed: ${JSON.stringify({ exact, missingCard, changedColor, changedDimensions })}`);
      console.log(`self-check ${JSON.stringify({ exact, missingCard, changedColor, changedDimensions })}`);
    }
    results.push({ file, diff, ...(oversized ? { reason: 'tiled comparison' } : {}) });
    await page.evaluate(() => document.getElementById('raw')?.remove());
    } catch (error) {
      if (!results.some(result => result.file === file)) results.push({ file, diff: 1, reason: `render error: ${error instanceof Error ? error.message : String(error)}` });
      await gotoWorker(page, `http://127.0.0.1:${port}/worker.html`);
    }
    if (results.length % 100 === 0) console.log(`scored ${results.length}/${chosen.length}`);
  }
} finally { await page.close(); await browser.close(); await server.close(); }
const passed = results.filter(result => result.diff !== undefined && result.diff <= threshold).length;
const failed = results.filter(result => result.diff !== undefined && result.diff > threshold);
const report = { seed, sample: chosen.length, scored: results.filter(result => result.diff !== undefined).length, passed, score: passed / Math.max(1, results.filter(result => result.diff !== undefined).length), threshold, failed: failed.length, tiled: results.filter(result => result.reason === 'tiled comparison').length, renderErrors: results.filter(result => result.reason?.startsWith('render error')).length, skippedClones: results.filter(result => result.reason === 'clone').length, results };
await writeFile(output, JSON.stringify(report));
console.log(JSON.stringify({ ...report, results: undefined }));
