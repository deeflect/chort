import { PNG } from 'pngjs';
import type { Doc, Patch, Shader } from '../../shared/types.ts';
import type { Box, ShaderPointer, WorkerBridge } from '../../shared/worker.ts';
import { gotoWorker, launchBrowser } from './browser.ts';
import { captureUrl, digestPage, snapshotPage, type BoardSnapshot } from './snapshot.ts';
import { localOrigin } from '../network.ts';
import { ASSET_PATH, BROWSER_RECYCLE_CAPTURES } from '../../shared/config.ts';
import { fontKey, localFamilies } from '../../shared/font-family.ts';
import { isBoundary, mainAt, mainOf, statesOf } from '../../shared/states.ts';
import { checkVideo, encodeVideo, VIDEO_FPS, type VideoFormat } from '../export.ts';

type Page = Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>['newPage']>>;
type CaptureOptions = { transparent?: boolean; includeOverflow?: boolean; width?: number; maxLongEdge?: number; maxAspect?: number; region?: { x: number; y: number; width: number; height: number }; state?: string; stateNodeId?: string; theme?: string; time?: number; pointer?: ShaderPointer };
// The fonts a page needs change only with added nodes, tokens, or a node's fontKey fields; a resize, reorder or colour change keeps them.
export const fontsMayChange = (previous: Doc, next: Doc, patches: Patch[]) => patches.some(({ op, path }) => !path.length || path[0] === 'tokens' || path[0] === 'themes' || path[0] === 'nodes' && (path.length < 3 ? op !== 'remove' : fontKey(previous.nodes[path[1]]) !== fontKey(next.nodes[path[1]])));

function stateBoundary(doc: Doc, nodeId: string, state?: string, target?: string): string {
  const inside = (id: string) => {
    for (let node = doc.nodes[id]; node; node = doc.nodes[node.parent]) if (node.id === nodeId) return true;
    return false;
  };
  if (target && !inside(target)) throw Error('stateNodeId must be inside the captured node.');
  let at = doc.nodes[target ?? nodeId];
  while (at && !isBoundary(doc.nodes, at)) at = doc.nodes[at.parent];
  if (state) {
    const main = at?.component ? at : at && mainOf(doc.nodes, at);
    if (!main && !target) {
      const nodes = Object.values(doc.nodes);
      const mains = new Set(state === 'default'
        ? nodes.filter(n => n.component && statesOf(doc.nodes, n.id).length > 0).map(n => n.id)
        : nodes.filter(n => Object.hasOwn(n.states ?? {}, state)).map(n => mainAt(doc.nodes, n.id)?.id));
      mains.delete(undefined);
      const matches = nodes.filter(n => mains.has(n.component ? n.id : mainOf(doc.nodes, n)?.id) && inside(n.id));
      if (matches.length === 1) return matches[0].id;
      if (state !== 'default' && matches.length > 1) throw Error(`Choose stateNodeId for ${state} on ${nodeId}: ${matches.slice(0,12).map(n=>n.id).join(', ')}`);
    }
    if (state !== 'default' && (!main || !statesOf(doc.nodes, main.id).includes(state))) throw Error(`Unknown state: ${state} for ${target ?? nodeId}`);
  }
  return at?.id ?? nodeId;
}

export function createWorkerManager(deps: { baseUrl: string; launch?: typeof launchBrowser; assetPrefix?: (file: string) => string; ensureFonts?: (fonts: { family: string; weight: number }[]) => Promise<string>; onCrash?: (reason: string) => void; idleBrowserMs?: number }) {
  const ACTIVE_CRASH_WINDOW_MS = 60_000;
  let browserPromise: ReturnType<typeof launchBrowser> | undefined;
  let localFontPromise: Promise<{ family: string; weights: number[]; styles: string[] }[]> | undefined;
  let captureCount = 0;
  let activeOps = 0;
  let lastCompletedOpAt = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let recycling: Promise<void> | undefined;
  const pages = new Map<string, ReturnType<typeof open>>();
  const clearIdleTimer = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; } };
  const shouldAutoCloseIdle = !deps.launch || deps.idleBrowserMs !== undefined;
  const scheduleIdleClose = () => {
    if (!shouldAutoCloseIdle || !browserPromise || pages.size > 0 || activeOps > 0) return;
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (pages.size === 0 && activeOps === 0 && browserPromise) void recycleBrowser();
    }, deps.idleBrowserMs ?? 60_000);
    idleTimer.unref?.();
  };
  const wasActiveRecently = (minActiveOps = 1) => activeOps >= minActiveOps || (lastCompletedOpAt > 0 && Date.now() - lastCompletedOpAt <= ACTIVE_CRASH_WINDOW_MS);
  async function withOp<T>(fn: () => Promise<T>): Promise<T> {
    clearIdleTimer();
    activeOps++;
    try { return await fn(); }
    finally {
      activeOps--;
      lastCompletedOpAt = Date.now();
      scheduleIdleClose();
    }
  }
  async function recycleBrowser(force = false) {
    if (recycling) return recycling;
    if (!force && activeOps > 0) return;
    clearIdleTimer();
    const stale = browserPromise;
    browserPromise = undefined; localFontPromise = undefined; captureCount = 0;
    recycling = (async () => {
      try {
        const b = await stale;
        if (!b) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([b.close(), new Promise<void>(resolve => { timer = setTimeout(() => { b.process()?.kill('SIGKILL'); resolve(); }, 5_000); })]).finally(() => clearTimeout(timer));
      } catch { /* crashed browser */ }
    })();
    try { await recycling; } finally { recycling = undefined; }
  }
  // Local dev servers may be snapshotted, never chort's own server under any loopback name.
  const notSelf = (url: string) => {
    const target = URL.canParse(url) ? new URL(url) : undefined;
    if (target && localOrigin(target) && target.port === new URL(deps.baseUrl).port) throw Error("URL is chort's own server");
  };
  const browser = async () => {
    clearIdleTimer();
    if (recycling) await recycling;
    const held = browserPromise;
    if (held) {
      try {
        const existing = await held;
        if (existing.connected) return existing;
        if (browserPromise === held) {
          browserPromise = undefined;
          localFontPromise = undefined;
          if (wasActiveRecently(2)) deps.onCrash?.('disconnected');
        }
      } catch {
        if (browserPromise === held) {
          browserPromise = undefined;
          localFontPromise = undefined;
          deps.onCrash?.('launch_failed');
        }
      }
      // Another caller waiting on the same dead browser may have relaunched it already.
      if (browserPromise && browserPromise !== held) return browserPromise;
    }
    const launched = (deps.launch ?? launchBrowser)();
    browserPromise = launched;
    void launched.then(instance => {
      instance.once?.('disconnected', () => {
        if (browserPromise !== launched) return;
        browserPromise = undefined;
        localFontPromise = undefined;
        if (wasActiveRecently(1)) deps.onCrash?.('disconnected');
      });
    }, () => {});
    return launched;
  };
  async function syncPageFonts(target: Page, currentFaces: string): Promise<string> {
    if (!deps.ensureFonts) return currentFaces;
    const found = await target.evaluate(() => {
      const pairs = new Map<string, { family: string; weight: number }>();
      for (const host of document.querySelectorAll('[data-artboard-id]')) for (const element of host.shadowRoot?.querySelectorAll('[data-node-id]') ?? []) {
        const style = getComputedStyle(element);
        const family = style.fontFamily.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '');
        const weight = Number(style.fontWeight);
        if (family && Number.isInteger(weight)) pairs.set(`${family}\0${weight}`, { family, weight });
      }
      return [...pairs.values()];
    });
    const updated = await deps.ensureFonts(found);
    if (updated !== currentFaces) await target.evaluate(css => window.chortWorker.setFontFaces(css), updated);
    await target.evaluate(async () => { void document.documentElement.offsetHeight; await document.fonts.ready; return true; });
    return updated;
  }
  async function preparePage(target: Page, nodeId: string, scale: number) {
    const { missingImages, hasVideos } = await target.evaluate(async id => {
      await document.fonts.ready;
      const root = [...document.querySelectorAll('[data-artboard-id]')].map(host => host.shadowRoot?.querySelector(`[data-node-id="${CSS.escape(id)}"]`)).find(Boolean);
      if (!root) return { missingImages: [] as string[], hasVideos: false };
      const media = [root, ...root.querySelectorAll('img,video')];
      const images = media.filter(el => el instanceof HTMLImageElement);
      await Promise.all(images.map(image => image.decode().catch(() => {})));
      const idOf = (el: HTMLElement) => el.dataset.nodeId ?? (el.closest('[data-node-id]') as HTMLElement | null)?.dataset.nodeId ?? '';
      return {
        missingImages: images.filter(image => !image.naturalWidth && image.checkVisibility({ visibilityProperty: true })).map(idOf),
        hasVideos: media.some(el => el instanceof HTMLVideoElement && el.checkVisibility({ visibilityProperty: true })),
      };
    }, nodeId);
    // Headless Chrome skips decoding/compositing paused <video> frames that stay offscreen or backgrounded even at readyState 4.
    const missingVideos = hasVideos ? await inForeground(async () => {
      await target.bringToFront();
      return target.evaluate(async id => {
        const root = [...document.querySelectorAll('[data-artboard-id]')].map(host => host.shadowRoot?.querySelector(`[data-node-id="${CSS.escape(id)}"]`)).find(Boolean);
        if (!root) return [] as string[];
        const videos = [root, ...root.querySelectorAll('video')].filter((el): el is HTMLVideoElement => el instanceof HTMLVideoElement && el.checkVisibility({ visibilityProperty: true }));
        const hasFrame = async (video: HTMLVideoElement) => {
          if (!video.getAttribute('src') || video.error || video.readyState < 2 || !video.videoWidth || !video.videoHeight || video.seeking) return false;
          try {
            const bitmap = await createImageBitmap(video);
            const ok = bitmap.width > 0 && bitmap.height > 0;
            bitmap.close();
            return ok;
          } catch { return false; }
        };
        const twoFrames = () => new Promise<void>(done => {
          const timer = setTimeout(done, 150);
          requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); done(); }));
        });
        const deadline = Date.now() + 5_000;
        const world = document.getElementById('world');
        const previous = world?.style.cssText ?? '';
        const missing: HTMLVideoElement[] = [];
        try {
          for (const video of videos) {
            if (!video.getAttribute('src') || video.error) { missing.push(video); continue; }
            if (video.readyState < 2 && video.preload !== 'auto') video.preload = 'auto';
            if (world) {
              world.style.cssText = previous;
              const rect = video.getBoundingClientRect();
              if (rect.right <= 0 || rect.left >= window.innerWidth || rect.bottom <= 0 || rect.top >= window.innerHeight) {
                world.style.cssText = `position: absolute; left: 0; top: 0; transform: translate(${-Math.floor(rect.left)}px, ${-Math.floor(rect.top)}px)`;
              }
            }
            let ready = false;
            while (Date.now() < deadline && !video.error) {
              if (video.readyState >= 1 && (!video.videoWidth || !video.videoHeight)) break;
              if (video.readyState >= 2 && !video.seeking) {
                await twoFrames();
                if (await hasFrame(video)) { ready = true; break; }
              }
              await new Promise(done => setTimeout(done, 50));
            }
            if (!ready) missing.push(video);
          }
        } finally {
          if (world) world.style.cssText = previous;
        }
        return missing.map(el => el.dataset.nodeId ?? (el.closest('[data-node-id]') as HTMLElement | null)?.dataset.nodeId ?? '');
      }, nodeId);
    }) : [];
    const missingMedia = [...missingImages, ...missingVideos];
    // Shaders draw at the export scale (time 0 unless setTime froze another) before the screenshot.
    const fallback = await target.evaluate((ratio, id) => window.chortWorker.drawShaders(ratio, id), scale, nodeId);
    const box = await target.evaluate(id => window.chortWorker.rect(id), nodeId);
    if (!box || box.width <= 0 || box.height <= 0) throw Error('Node has no rendered box');
    return { box, fallback, missingMedia };
  }
  // Other artboards can overlap the target even on the same page.
  async function isolatePage(target: Page, doc: Doc, nodeId: string) {
    let node = doc.nodes[nodeId];
    while (node && doc.nodes[node.parent]) node = doc.nodes[node.parent];
    if (!node) return;
    await target.evaluate(keep => { for (const host of document.querySelectorAll<HTMLElement>('[data-artboard-id]')) host.hidden = host.dataset.artboardId !== keep; }, node.id);
  }
  const revealPage = (target: Page) => target.evaluate(() => { for (const host of document.querySelectorAll<HTMLElement>('[data-artboard-id]')) host.hidden = false; }).catch(() => { /* page closed or crashed */ });
  function captureClip(box: Box, options: CaptureOptions) {
    let clip = box;
    if (options.region) {
      const region = options.region;
      if (![region.x, region.y, region.width, region.height].every(Number.isFinite) || region.width <= 0 || region.height <= 0) throw Error('Invalid screenshot region');
      const left = Math.max(0, region.x), top = Math.max(0, region.y);
      const right = Math.min(box.width, region.x + region.width), bottom = Math.min(box.height, region.y + region.height);
      if (right <= left || bottom <= top) throw Error('Screenshot region outside node');
      clip = { x: box.x + left, y: box.y + top, width: right - left, height: bottom - top };
    }
    if (options.maxAspect) clip = { ...clip, height: Math.min(clip.height, clip.width * options.maxAspect) }; // top of a tall board
    return clip;
  }
  // Headless Chrome can only keep one tab active at a time; opening a tab while another captures stalls Page.captureScreenshot.
  let foregroundQueue: Promise<unknown> = Promise.resolve();
  function inForeground<T>(fn: () => Promise<T>): Promise<T> {
    const next = foregroundQueue.catch(() => {}).then(fn);
    foregroundQueue = next;
    return next;
  }
  const newPage = () => inForeground(async () => (await browser()).newPage());
  function shootBox(target: Page, box: Box, format: 'png' | 'jpg' | 'webp', scale: number, options: CaptureOptions, quality?: number) {
    const clip = captureClip(box, options);
    const ratio = options.maxLongEdge ? Math.min(scale, options.maxLongEdge / Math.max(clip.width, clip.height)) : scale;
    return inForeground(async () => {
      await target.bringToFront();
      // Chrome paints nothing left of or above the page origin, so a board placed there moves into the page for its picture.
      const x = Math.ceil(Math.max(0, -clip.x)), y = Math.ceil(Math.max(0, -clip.y));
      const shift = (css: string) => target.evaluate(css => { document.getElementById('world')!.style.cssText = css; }, css);
      if (x || y) await shift(`position: absolute; left: 0; top: 0; transform: translate(${x}px, ${y}px)`);
      try {
        return new Uint8Array(await target.screenshot({ type: format === 'jpg' ? 'jpeg' : format, quality, omitBackground: !!options.transparent && format !== 'jpg', clip: { ...clip, x: clip.x + x, y: clip.y + y, scale: ratio }, captureBeyondViewport: true }));
      } finally { if (x || y) await shift(''); }
    });
  }
  // Probes candidate overflow on a transparent 1x surface and trims to the exact painted pixels unioned with the board box.
  async function trimOverflowBox(target: Page, nodeId: string, box: Box): Promise<Box> {
    const cand = await target.evaluate(id => window.chortWorker.paintBounds(id), nodeId);
    if (!cand) return box;
    const padL = Math.max(0, Math.round(box.x - cand.x));
    const padT = Math.max(0, Math.round(box.y - cand.y));
    const padR = Math.max(0, Math.round((cand.x + cand.width) - (box.x + box.width)));
    const padB = Math.max(0, Math.round((cand.y + cand.height) - (box.y + box.height)));
    if (!padL && !padT && !padR && !padB) return box;
    const probe = await shootBox(target, cand, 'png', 1, { transparent: true });
    const png = PNG.sync.read(Buffer.from(probe));
    const boardL = Math.min(png.width, padL);
    const boardT = Math.min(png.height, padT);
    const boardR = Math.max(boardL, png.width - padR);
    const boardB = Math.max(boardT, png.height - padB);
    const rowHasAlpha = (y: number, x0: number, x1: number) => {
      const base = y * png.width;
      for (let x = x0; x < x1; x++) if (png.data[(base + x) * 4 + 3] > 0) return true;
      return false;
    };
    const colHasAlpha = (x: number, y0: number, y1: number) => {
      for (let y = y0; y < y1; y++) if (png.data[(y * png.width + x) * 4 + 3] > 0) return true;
      return false;
    };
    let top = boardT, bottom = boardB, left = boardL, right = boardR;
    for (let y = 0; y < boardT; y++) if (rowHasAlpha(y, 0, png.width)) { top = y; break; }
    for (let y = png.height - 1; y >= boardB; y--) if (rowHasAlpha(y, 0, png.width)) { bottom = y + 1; break; }
    for (let x = 0; x < boardL; x++) if (colHasAlpha(x, top, bottom)) { left = x; break; }
    for (let x = png.width - 1; x >= boardR; x--) if (colHasAlpha(x, top, bottom)) { right = x + 1; break; }
    const spillL = boardL - left, spillT = boardT - top, spillR = right - boardR, spillB = bottom - boardB;
    if (!spillL && !spillT && !spillR && !spillB) return box;
    return { x: box.x - spillL, y: box.y - spillT, width: box.width + spillL + spillR, height: box.height + spillT + spillB };
  }
  function open(file: string, initial: Doc) {
    let currentFile = file;
    let page: Page | undefined;
    let published = structuredClone(initial);
    let stagedDoc: Doc | undefined;
    let faces = '', publishedFaces = '';
    let opening: Promise<Page> | undefined;
    let pageQueue: Promise<unknown> = Promise.resolve();
    const mountOptions = () => ({ assetPrefix: deps.assetPrefix?.(currentFile), fontFaces: faces });
    // Callers share one in-flight start, so a warm-up and the first write never open two pages.
    const ensure = () => opening ??= start().finally(() => { opening = undefined; });
    function run<T>(fn: (target: Page) => Promise<T>): Promise<T> {
      const next = pageQueue.catch(() => {}).then(async () => {
        if (captureCount >= BROWSER_RECYCLE_CAPTURES && activeOps === 0) await recycleBrowser();
        return withOp(async () => fn(await ensure()));
      });
      pageQueue = next;
      return next;
    }
    async function start() {
      if (captureCount >= BROWSER_RECYCLE_CAPTURES && activeOps === 0) await recycleBrowser();
      if (recycling) await recycling;
      if (page && !page.isClosed() && page.browser().connected) return page;
      return withOp(async () => {
        if (page && !page.isClosed() && page.browser().connected) return page;
        const created = await newPage();
        page = created;
        try {
          await gotoWorker(created, `${deps.baseUrl}/worker.html`, { waitUntil: 'domcontentloaded' });
          await created.waitForFunction(() => Boolean((window as any).chortWorker));
          await created.evaluate((doc, options) => window.chortWorker.mount(doc, options), stagedDoc ?? published, mountOptions());
          await syncFonts(created);
          await created.evaluate(() => document.fonts.ready.then(() => new Promise<void>(resolve => { const t = setTimeout(resolve, 100); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); resolve(); })); })));
          publishedFaces = faces;
          return created;
        } catch (error) {
          await created.close().catch(() => {});
          if (page === created) page = undefined;
          throw error;
        }
      });
    }
    async function syncFonts(target: Page) { faces = await syncPageFonts(target, faces); }
    const prepare = (target: Page, nodeId: string, scale: number) => preparePage(target, nodeId, scale);
    const isolate = (target: Page, nodeId: string) => isolatePage(target, stagedDoc ?? published, nodeId);
    const reveal = revealPage;
    const shoot = shootBox;
    const stage = {
      async apply(next: Doc, patches: Patch[], signal: AbortSignal) {
        if (signal.aborted) throw signal.reason ?? Error('Aborted');
        return run(async target => {
          if (signal.aborted) throw signal.reason ?? Error('Aborted');
          const previous = stagedDoc ?? published;
          await target.evaluate(patches => window.chortWorker.apply(patches), patches);
          if (fontsMayChange(previous, next, patches)) await syncFonts(target);
          stagedDoc = next;
          if (signal.aborted) throw signal.reason ?? Error('Aborted');
        });
      },
      async rollback(_inverse: Patch[]) {
        faces = publishedFaces;
        stagedDoc = undefined;
        if (!page || page.isClosed() || !page.browser().connected) return;
        return run(async target => {
          await target.evaluate((doc, options) => window.chortWorker.mount(doc, options), published, mountOptions());
        });
      },
      async mount(doc: Doc) {
        return run(async target => {
          await target.evaluate((next, options) => window.chortWorker.mount(next, options), doc, mountOptions());
          await syncFonts(target);
          published = doc; publishedFaces = faces;
        });
      },
      // Background start on open; a failure resurfaces on the next ensure().
      warm() { ensure().catch(() => {}); },
      commit(doc: Doc) { published = doc; stagedDoc = undefined; publishedFaces = faces; },
      async rekey(to: string) {
        if (to === currentFile) return;
        const prev = currentFile;
        pages.delete(prev);
        currentFile = to;
        pages.set(to, stage);
        if (page && !page.isClosed() && page.browser().connected && deps.assetPrefix?.(prev) !== deps.assetPrefix?.(to)) {
          const doc = stagedDoc ?? published;
          await run(target => target.evaluate((next, options) => window.chortWorker.mount(next, options), doc, mountOptions()));
        }
      },
      async normalize(html: string, target: Parameters<WorkerBridge['normalize']>[1]) { return run(page => page.evaluate((html, target) => window.chortWorker.normalize(html, target), html, target)); },
      async normalizeBatch(items: Parameters<WorkerBridge['normalizeBatch']>[0]) { return items.length ? run(page => page.evaluate(items => window.chortWorker.normalizeBatch(items), items)) : []; },
      async sanitizeMarkup(markup: Parameters<WorkerBridge['sanitizeMarkup']>[0]) { return run(page => page.evaluate(markup => window.chortWorker.sanitizeMarkup(markup), markup)); },
      async sanitizeMarkupBatch(items: Parameters<WorkerBridge['sanitizeMarkupBatch']>[0]) { return items.length ? run(page => page.evaluate(items => window.chortWorker.sanitizeMarkupBatch(items), items)) : {}; },
      async compileShaders(shaders: Shader[]) { return shaders.length ? run(page => page.evaluate(list => window.chortWorker.compileShaders(list), shaders)) : []; },
      async estimateDepth(source: string) {
        if (!ASSET_PATH.test(source)) throw Error(`Depth estimation requires a local document asset path, got: ${source}`);
        const url = `${deps.assetPrefix?.(currentFile) ?? `/files/${encodeURIComponent(currentFile)}/assets/`}${source.slice('assets/'.length)}`;
        return run(async page => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              page.evaluate(u => window.chortWorker.estimateDepth(u), url),
              new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Depth estimation timed out')), 60_000); }),
            ]);
          } finally { if (timer) clearTimeout(timer); }
        });
      },
      async measure(ids: string[]) { return run(page => page.evaluate(ids => window.chortWorker.measure(ids), ids)); },
      async measureCanvas(ids: string[]) { return run(page => page.evaluate(ids => window.chortWorker.measureCanvas(ids), ids)); },
      async standaloneHtml(id: string) {
        return run(page => page.evaluate(async (file, board) => {
          await document.fonts.ready;
          return window.chortWorker.standaloneHtml(file, board);
        }, currentFile, id));
      },
      async computed(ids: string[]) { return run(page => page.evaluate(ids => window.chortWorker.computed(ids), ids)); },
      async textValues(ids: string[]) {
        return run(page => page.evaluate(ids => Object.fromEntries(ids.map(id => {
          for (const host of document.querySelectorAll('[data-artboard-id]')) {
            const node = host.shadowRoot?.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
            if (node) return [id, node.textContent ?? ''];
          }
          return [id, ''];
        })), ids));
      },
      async fontFamilies(artboardIds: string[]) {
        return run(page => page.evaluate(artboardIds => {
          const families = new Set<string>();
          const first = (element: Element) => getComputedStyle(element).fontFamily.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '');
          for (const host of document.querySelectorAll('[data-artboard-id]')) {
            if (!artboardIds.includes((host as HTMLElement).dataset.artboardId ?? '')) continue;
            // Nodes with no font-family inherit the browser default ("Times"); that is not a font the file uses.
            const inherited = first(host);
            for (const element of host.shadowRoot?.querySelectorAll('*') ?? []) {
              const family = first(element);
              if (family && family !== inherited) families.add(family);
            }
          }
          return [...families];
        }, artboardIds));
      },
      async imageJpeg(source: string) {
        const url = `${deps.assetPrefix?.(currentFile) ?? `/files/${encodeURIComponent(currentFile)}/assets/`}${source.slice('assets/'.length)}`;
        return run(page => page.evaluate(async url => {
          const image = new Image(); image.src = url; await image.decode();
          const width = image.naturalWidth || 300, height = image.naturalHeight || 150;
          const ratio = Math.min(1, 1200 / Math.max(width, height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(width * ratio)); canvas.height = Math.max(1, Math.round(height * ratio));
          canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
          return { data: canvas.toDataURL('image/jpeg').split(',')[1], width, height };
        }, url));
      },
      async encodeImage(bytes: Uint8Array, format: 'webp' | 'jpeg' = 'webp', maxLongEdge = 1200) {
        const dataUrl = `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;
        return run(page => page.evaluate(async (url, mime, maxEdge) => {
          const image = new Image(); image.src = url; await image.decode();
          const width = image.naturalWidth || 1, height = image.naturalHeight || 1;
          const ratio = Math.min(1, maxEdge / Math.max(width, height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(width * ratio)); canvas.height = Math.max(1, Math.round(height * ratio));
          canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
          const encoded = canvas.toDataURL(mime, 0.8);
          const actualMime = encoded.slice(5, encoded.indexOf(';'));
          return { data: encoded.split(',')[1], mimeType: actualMime, width: canvas.width, height: canvas.height };
        }, dataUrl, `image/${format}`, maxLongEdge));
      },
      async supportsAvif() { return run(page => page.evaluate(() => document.createElement('canvas').toDataURL('image/avif').startsWith('data:image/avif'))); },
      // nodes: report only issues on these nodes, so a write looks up fonts for what it wrote instead of the whole board.
      async check(id: string, nodes?: string[], widths?: number[]) {
        return run(async target => {
          const doc = stagedDoc ?? published;
          const only = nodes && new Set(nodes);
          const children = new Map<string, string[]>();
          for (const node of Object.values(doc.nodes)) { const list = children.get(node.parent); if (list) list.push(node.id); else children.set(node.parent, [node.id]); }
          // The worker reads platform fonts only for text nodes under id.
          const wanted = new Set<string>();
          for (const queue = doc.nodes[id] ? [id] : []; queue.length;) { const at = queue.pop()!; if (doc.nodes[at].type === 'text' && (!only || only.has(at))) wanted.add(at); queue.push(...children.get(at) ?? []); }
          const platformFonts: Record<string, string[]> = Object.create(null);
          if (wanted.size) {
            const session = await target.createCDPSession();
            try {
              // CDP reads the last layout: unflushed nodes report no fonts and restyled ones their previous family.
              await target.evaluate(() => void document.documentElement.offsetHeight);
              await session.send('DOM.enable'); await session.send('CSS.enable');
              const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
              type Tree = (typeof root);
              const attribute = (node: Tree, name: string) => { const at = node.attributes?.indexOf(name) ?? -1; return at >= 0 && at % 2 === 0 ? node.attributes![at + 1] : undefined; };
              // Same element as host.shadowRoot.querySelector per board in order: first match in tree order, not inside nested shadow roots.
              const found = new Map<string, number>();
              const inBoard = (node: Tree) => { const id = attribute(node, 'data-node-id'); if (id !== undefined && wanted.has(id) && !found.has(id)) found.set(id, node.nodeId); for (const child of node.children ?? []) inBoard(child); };
              const hosts = (node: Tree) => { if (attribute(node, 'data-artboard-id') !== undefined) for (const shadow of node.shadowRoots ?? []) if (shadow.shadowRootType === 'open') inBoard(shadow); for (const child of node.children ?? []) hosts(child); };
              hosts(root);
              // One round trip for the batch: the protocol has no multi-node font call, so the requests are pipelined.
              const results = await Promise.allSettled([...found].map(async ([id, nodeId]) => [id, (await session.send('CSS.getPlatformFontsForNode', { nodeId })).fonts.map(font => font.familyName)] as const));
              for (const result of results) if (result.status === 'fulfilled') platformFonts[result.value[0]] = result.value[1];
            } catch { /* browser may not expose platform font data */ }
            finally { await session.detach(); }
          }
          const report = await target.evaluate((id, fonts, widths, scope) => window.chortWorker.check(id, fonts, widths, scope), id, platformFonts, widths, nodes);
          return only ? { ...report, issues: report.issues.filter(issue => only.has(issue.nodeId)) } : report;
        });
      },
      async rect(id: string) { return run(page => page.evaluate(id => window.chortWorker.rect(id), id)); },
      async measureContent(id: string, axes: 'height' | 'width' | 'both') {
        return run(async target => {
          await target.evaluate(() => document.fonts.ready);
          return target.evaluate((nodeId, fitAxes) => window.chortWorker.measureContent(nodeId, fitAxes), id, axes);
        });
      },
      async captureSheet(nodeId: string, format: 'png' | 'jpg' | 'webp', scale = 1, entries: { label: string; state?: string; theme?: string }[], options: Pick<CaptureOptions, 'width' | 'maxLongEdge' | 'region' | 'maxAspect' | 'stateNodeId' | 'time' | 'pointer'> = {}): Promise<{ bytes: Uint8Array; mime: string; width: number; height: number; missingMedia?: string[] }> {
        return withOp(async () => {
          if (!entries.length) throw Error('Contact sheet needs at least one state or theme');
          const missingMedia = new Set<string>();
          const tiles: { label: string; data: string; width: number; height: number }[] = [];
          const tileOptions = { ...(options.region ? { region: options.region } : {}), ...(options.maxAspect ? { maxAspect: options.maxAspect } : {}), ...(options.time !== undefined ? { time: options.time } : {}), ...(options.pointer !== undefined ? { pointer: options.pointer } : {}) };
          for (const entry of entries) {
            const shot = await stage.capture(nodeId, 'png', scale, { ...tileOptions, width: options.width, stateNodeId: options.stateNodeId, ...(entry.state !== undefined ? { state: entry.state } : {}), ...(entry.theme !== undefined ? { theme: entry.theme } : {}) });
            for (const id of shot.missingMedia ?? []) missingMedia.add(id);
            const box = shot.box && captureClip(shot.box, tileOptions);
            if (!box || box.width <= 0 || box.height <= 0) throw Error('Node has no rendered box');
            tiles.push({ label: entry.label, data: Buffer.from(shot.bytes).toString('base64'), width: Math.max(1, Math.round(box.width)), height: Math.max(1, Math.round(box.height)) });
          }
          const esc = (s: string) => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
          const cols = Math.min(tiles.length, tiles[0].width > 500 ? 2 : 4);
          const sheet = await newPage();
          try {
            await sheet.setViewport({ width: 1600, height: 1200, deviceScaleFactor: 1 });
            await sheet.setContent(`<!doctype html><html><head><style>
              * { box-sizing: border-box; margin: 0; padding: 0; }
              body { background: #0A0A0A; color: #A1A1A1; font: 400 12px/16px ui-monospace, SFMono-Regular, Menlo, monospace; display: inline-block; padding: 32px; }
              .grid { display: grid; grid-template-columns: repeat(${cols}, max-content); gap: 32px 24px; align-items: start; }
              .tile { display: flex; flex-direction: column; gap: 12px; }
              .label { width: 0; min-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
              .shot { border-radius: 4px; overflow: hidden; box-shadow: 0 0 0 1px #EDEDED24; background: repeating-conic-gradient(#171717 0% 25%, #101010 0% 50%) 50% / 16px 16px; display: flex; }
              img { display: block; }
            </style></head><body><div class="grid">${tiles.map(t => `<div class="tile"><div class="label">${esc(t.label)}</div><div class="shot"><img src="data:image/png;base64,${t.data}" width="${t.width}" height="${t.height}"></div></div>`).join('')}</div></body></html>`, { waitUntil: 'load' });
            const rect = await sheet.evaluate(() => {
              const b = document.body.getBoundingClientRect();
              return { x: b.x, y: b.y, width: Math.ceil(b.width), height: Math.ceil(b.height) };
            });
            const maxLongEdge = options.maxLongEdge ?? 1600;
            const ratio = Math.min(scale, maxLongEdge / Math.max(rect.width, rect.height));
            // Render at the output density so tiles captured at scale > 1 keep their pixels instead of being upsampled from 1x.
            await sheet.setViewport({ width: 1600, height: 1200, deviceScaleFactor: ratio });
            const bytes = new Uint8Array(await sheet.screenshot({ type: format === 'jpg' ? 'jpeg' : format, clip: { ...rect, scale: 1 }, captureBeyondViewport: true }));
            captureCount++;
            return { bytes, mime: format === 'jpg' ? 'image/jpeg' : `image/${format}`, width: Math.round(rect.width * ratio), height: Math.round(rect.height * ratio), ...(missingMedia.size ? { missingMedia: [...missingMedia] } : {}) };
          } finally { await sheet.close(); }
        });
      },
      async combinedPdf(nodeIds: string[]) {
        return withOp(async () => {
          const images = [];
          for (const id of nodeIds) {
            const shot = await stage.capture(id, 'png', 1, { transparent: true, includeOverflow: true });
            const box = shot.box;
            if (!box || box.width <= 0 || box.height <= 0) throw Error(`Node has no rendered box: ${id}`);
            images.push({ box, data: Buffer.from(shot.bytes).toString('base64') });
          }
          const printable = await newPage();
          try {
            const pages = images.map(({ box }, i) => `@page board${i}{size:${box.width}px ${box.height}px;margin:0}`).join('');
            const boards = images.map(({ data }, i) => `<section style="page:board${i}"><img src="data:image/png;base64,${data}"></section>`).join('');
            await printable.setContent(`<!doctype html><style>${pages}body{margin:0;background:#fff}img{display:block;width:100%;height:auto}</style>${boards}`, { waitUntil: 'load' });
            return new Uint8Array(await printable.pdf({ preferCSSPageSize: true, printBackground: true }));
          } finally { await printable.close(); }
        });
      },
      async interrupt() {
        const stale = page;
        page = undefined;
        if (!stale || stale.isClosed()) return;
        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            stale.close(),
            new Promise<void>(resolve => { timer = setTimeout(() => { timedOut = true; resolve(); }, 2_000); }),
          ]);
        } catch { /* canceled or crashed page */ }
        finally { clearTimeout(timer); }
        if (timedOut) await recycleBrowser(true);
      },
      async capture(nodeId: string, format: 'png' | 'jpg' | 'webp' | 'pdf' | 'svg', scale = 1, options: CaptureOptions = {}): Promise<{ bytes: Uint8Array; mime: string; box?: Box; fallback?: string[]; missingMedia?: string[] }> {
        return run(async target => {
          const doc = stagedDoc ?? published;
          if (options.width !== undefined && !doc.pages[doc.nodes[nodeId]?.parent]) throw Error('Pass a board nodeId to preview a width.');
          const previewed = options.state !== undefined;
          const themed = options.theme !== undefined;
          const timed = options.time !== undefined;
          const pointed = options.pointer !== undefined;
          try {
            if (previewed) {
              const targetState = options.state === 'default' ? undefined : options.state;
              await target.evaluate((id, state) => window.chortWorker.previewState(id, state), stateBoundary(doc, nodeId, options.state, options.stateNodeId), targetState);
            }
            if (themed) {
              const targetTheme = options.theme === 'default' ? undefined : options.theme;
              await target.evaluate((id, theme) => window.chortWorker.previewTheme(id, theme), nodeId, targetTheme);
            }
            if (options.width !== undefined) await target.evaluate((id, width) => window.chortWorker.previewWidth(id,width), nodeId, options.width);
            if (pointed) await target.evaluate(pointer => window.chortWorker.setPointer(pointer), options.pointer!);
            await isolate(target, nodeId);
            // The clip is the box at rest, like a video: a move must not shift or shrink it.
            const rest = await prepare(target, nodeId, scale), { box } = rest;
            if (timed) await target.evaluate((seconds, id) => window.chortWorker.setTime(seconds, id, false), options.time!, nodeId);
            const { fallback, missingMedia } = timed ? await prepare(target, nodeId, scale) : rest;
            if (format === 'svg') {
              if (doc.nodes[nodeId]?.type !== 'svg') throw Error('SVG export requires an SVG node');
              const svg = await target.evaluate((id, scale, width, height) => {
                for (const host of document.querySelectorAll('[data-artboard-id]')) {
                  const node = host.shadowRoot?.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
                  const svg = node?.querySelector('svg');
                  if (svg) {
                    const copy = svg.cloneNode(true) as SVGSVGElement;
                    if (!copy.hasAttribute('viewBox')) copy.setAttribute('viewBox', `0 0 ${width} ${height}`);
                    copy.setAttribute('width', String(width * scale)); copy.setAttribute('height', String(height * scale));
                    return copy.outerHTML;
                  }
                }
                return null;
              }, nodeId, scale, box.width, box.height);
              if (!svg) throw Error('SVG export requires an SVG node');
              captureCount++;
              return { bytes: new TextEncoder().encode(svg), mime: 'image/svg+xml', box };
            }
            const captureBox = options.includeOverflow && !options.region && !options.maxAspect && Boolean(doc.pages[doc.nodes[nodeId]?.parent])
              ? await trimOverflowBox(target, nodeId, box)
              : box;
            if (format === 'pdf') {
              const previous = await target.evaluate(({ x, y, width, height, scale }) => {
                const world = document.getElementById('world')!;
                const old = { transform: world.style.transform, transformOrigin: world.style.transformOrigin, position: world.style.position, left: world.style.left, top: world.style.top, width: document.body.style.width, height: document.body.style.height, overflow: document.body.style.overflow, margin: document.body.style.margin, htmlOverflow: document.documentElement.style.overflow };
                world.style.transform = `translate(${-x * scale}px, ${-y * scale}px) scale(${scale})`;
                world.style.transformOrigin = '0 0';
                world.style.position = 'fixed';
                world.style.left = '0';
                world.style.top = '0';
                document.body.style.width = `${width * scale}px`;
                document.body.style.height = `${height * scale}px`;
                document.body.style.overflow = 'hidden';
                document.body.style.margin = '0';
                document.documentElement.style.overflow = 'hidden';
                return old;
              }, { ...captureBox, scale });
              try {
                const bytes = await target.pdf({ width: `${captureBox.width * scale}px`, height: `${captureBox.height * scale}px`, printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
                captureCount++;
                return { bytes, mime: 'application/pdf', box: captureBox, ...(fallback.length ? { fallback } : {}), ...(missingMedia.length ? { missingMedia } : {}) };
              } finally { await target.evaluate(old => { const world = document.getElementById('world')!; world.style.transform = old.transform; world.style.transformOrigin = old.transformOrigin; world.style.position = old.position; world.style.left = old.left; world.style.top = old.top; document.body.style.width = old.width; document.body.style.height = old.height; document.body.style.overflow = old.overflow; document.body.style.margin = old.margin; document.documentElement.style.overflow = old.htmlOverflow; }, previous); }
            }
            const bytes = await shoot(target, captureBox, format, scale, options);
            captureCount++;
            return { bytes, mime: format === 'jpg' ? 'image/jpeg' : `image/${format}`, box: captureBox, ...(fallback.length ? { fallback } : {}), ...(missingMedia.length ? { missingMedia } : {}) };
          } finally {
            if (pointed) await target.evaluate(() => window.chortWorker.setPointer(null)).catch(() => { /* page closed or crashed */ });
            if (timed) await target.evaluate(id => window.chortWorker.setTime(null, id), nodeId).catch(() => { /* page closed or crashed */ });
            if (options.width !== undefined) await target.evaluate(id => window.chortWorker.previewWidth(id), nodeId).catch(() => { /* page closed or crashed */ });
            if (previewed) await target.evaluate(() => window.chortWorker.previewState(null)).catch(() => { /* page closed or crashed */ });
            if (themed) await target.evaluate(() => window.chortWorker.previewTheme(null)).catch(() => { /* page closed or crashed */ });
            await reveal(target);
          }
        });
      },
      // One frame per 1/30 s: freeze the clock (shaders and video positions), shoot the raster path as JPEG, pipe to ffmpeg.
      async record(nodeId: string, format: VideoFormat, scale: number, seconds: number) {
        checkVideo(seconds, scale);
        return run(async target => {
          try {
            await isolate(target, nodeId);
            const { box } = await prepare(target, nodeId, scale);
            checkVideo(seconds, scale, Math.max(box.width, box.height));
            const bytes = await encodeVideo(format, async write => {
              for (let frame = 0; frame < Math.round(seconds * VIDEO_FPS); frame++) {
                await target.evaluate(async (time, ratio, id) => {
                  await window.chortWorker.setTime(time, id, false);
                  window.chortWorker.drawShaders(ratio, id);
                }, frame / VIDEO_FPS, scale, nodeId);
                await write(await shoot(target, box, 'jpg', scale, {}, 95));
                captureCount++;
              }
            });
            return { bytes, mime: `video/${format}` };
          } finally {
            await reveal(target);
            await target.evaluate(id => window.chortWorker.setTime(null, id), nodeId).catch(() => { /* page closed or crashed */ });
          }
        });
      },
      async close() {
        if (page && !page.isClosed()) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([page.close(), new Promise<void>(resolve => { timer = setTimeout(resolve, 2_000); })]);
          } catch (error) {
            if (page.browser().connected && !page.isClosed()) throw error;
          } finally { clearTimeout(timer); }
        }
        page = undefined;
        pages.delete(currentFile);
        scheduleIdleClose();
      },
    };
    pages.set(currentFile, stage);
    return stage;
  }
  return {
    open,
    get: (file: string) => pages.get(file),
    browserPid: async () => (await browserPromise)?.process()?.pid ?? null,
    recycle: () => recycleBrowser(),
    snapshot: async (url: string, width: number, board?: BoardSnapshot) => { notSelf(url); return withOp(async () => snapshotPage(await browser(), url, width, board)); },
    digest: async (url: string, width: number) => { notSelf(url); return withOp(async () => digestPage(await browser(), url, width)); },
    captureUrl: async (url: string, width: number, height?: number) => { notSelf(url); return withOp(async () => captureUrl(await browser(), url, width, height)); },
    async captureDoc(file: string, doc: Doc, nodeId: string, scale = 1, options?: { withThumb?: boolean }): Promise<{ bytes: Uint8Array; mime: string; width: number; height: number; thumbnail?: Uint8Array; boardThumbnail?: Uint8Array }> {
      if (captureCount >= BROWSER_RECYCLE_CAPTURES && activeOps === 0) await recycleBrowser();
      return withOp(async () => {
        const target = await newPage();
        try {
          await gotoWorker(target, `${deps.baseUrl}/worker.html`, { waitUntil: 'domcontentloaded' });
          await target.waitForFunction(() => Boolean((window as any).chortWorker));
          await target.evaluate((next, options) => window.chortWorker.mount(next, options), doc, { assetPrefix: deps.assetPrefix?.(file), fontFaces: '' });
          await syncPageFonts(target, '');
          await target.evaluate(() => document.fonts.ready.then(() => new Promise<void>(resolve => { const t = setTimeout(resolve, 100); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); resolve(); })); })));
          await isolatePage(target, doc, nodeId);
          const { box } = await preparePage(target, nodeId, scale);
          const bytes = await shootBox(target, box, 'png', scale, {});
          const thumbnail = options?.withThumb ? await shootBox(target, box, 'webp', 1, { maxLongEdge: 480, maxAspect: 10 / 16 }, 80).catch(() => undefined) : undefined;
          const boardBox = box.height > 8000 ? { ...box, height: 8000 } : box;
          const boardThumbnail = options?.withThumb ? await shootBox(target, boardBox, 'webp', 1, { maxLongEdge: 2400 }, 80).catch(() => undefined) : undefined;
          captureCount++;
          return { bytes, mime: 'image/png', width: Math.round(box.width * scale), height: Math.round(box.height * scale), ...(thumbnail ? { thumbnail } : {}), ...(boardThumbnail ? { boardThumbnail } : {}) };
        } finally {
          await target.close().catch(() => {});
        }
      });
    },
    localFonts: () => localFontPromise ??= withOp(async () => {
      let target: Page | undefined;
      try {
        target = await newPage();
        await gotoWorker(target, `${deps.baseUrl}/worker.html`, { waitUntil: 'domcontentloaded' });
        const session = await target.createCDPSession();
        await session.send('Browser.grantPermissions', { origin: new URL(deps.baseUrl).origin, permissions: ['localFonts'] });
        const faces = await target.evaluate(async () => {
          const query = (window as Window & { queryLocalFonts?: () => Promise<{ family: string; style: string }[]> }).queryLocalFonts;
          if (!query) return [];
          const fonts = await Promise.race([
            query(),
            new Promise<null>(resolve => setTimeout(() => resolve(null), 2_000)),
          ]);
          return fonts && fonts.map(({ family, style }) => ({ family, style }));
        });
        if (!faces) throw Error('Listing the installed fonts timed out'); // asked again next time, like any other failure
        return localFamilies(faces);
      } catch {
        localFontPromise = undefined;
        return [];
      }
      finally { await target?.close().catch(() => {}); }
    }),
    async capture(file: string, nodeId: string, format: 'png' | 'jpg' | 'webp' | 'pdf' | 'svg', scale = 1, options?: CaptureOptions) {
      const page = pages.get(file);
      if (!page) throw Error(`File not loaded: ${file}`);
      return page.capture(nodeId, format, scale, options);
    },
    async record(file: string, nodeId: string, format: VideoFormat, scale: number, seconds: number) {
      const page = pages.get(file);
      if (!page) throw Error(`File not loaded: ${file}`);
      return page.record(nodeId, format, scale, seconds);
    },
    async close() { pages.clear(); await recycleBrowser(true); },
  };
}
