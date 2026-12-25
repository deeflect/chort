import type { WorkerBridge } from '../../shared/worker.ts';
import { standaloneHtml } from '../client/standalone.ts';
import { Renderer } from '../render/apply.ts';
import { estimateDepth } from '../render/depth-infer.ts';
import { normalize, safeInline, safeSvg } from './normalize.ts';
import { measure, measureContent, computed, rect, paintBounds } from './measure.ts';
import { check, previewWidth } from './check.ts';

let restoreWidth: (() => void) | undefined;
const renderer = new Renderer(document.getElementById('world')!);

// Video frames for an export clock: seek and wait for the frame, capped at 2 s so a broken file is left as is.
async function seek(video: HTMLVideoElement, seconds: number) {
  if (video.error || video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) return;
  const deadline = Date.now() + 2_000;
  const once = (event: string) => new Promise<boolean>(done => {
    const timer = setTimeout(() => done(false), Math.max(0, deadline - Date.now()));
    video.addEventListener(event, () => { clearTimeout(timer); done(true); }, { once: true });
  });
  if (video.readyState < 1 && !await once('loadedmetadata')) return;
  const time = video.loop ? seconds % video.duration : Math.min(seconds, video.duration - 0.001);
  if (!Number.isFinite(time)) return;
  const seeked = once('seeked');
  video.currentTime = Math.max(0, time);
  await seeked;
}
const boards = (id?: string) => [...document.querySelectorAll<HTMLElement>('[data-artboard-id]')].filter(host => id === undefined || host.shadowRoot?.querySelector(`[data-node-id="${CSS.escape(id)}"]`));

const sanitizeOne = (markup: { text?: string; svg?: string }) => ({
  ...(markup.text === undefined ? {} : { text: safeInline(markup.text) }),
  ...(markup.svg === undefined ? {} : { svg: safeSvg(markup.svg) }),
});

const bridge: WorkerBridge = {
  mount: (doc, options) => renderer.mount(doc, options),
  setFontFaces: css => renderer.setFontFaces(css),
  apply: patches => renderer.apply(patches),
  normalize,
  normalizeBatch: items => items.map(item => normalize(item.html, item.target)),
  sanitizeMarkup: sanitizeOne,
  sanitizeMarkupBatch: items => Object.fromEntries(items.map(item => [item.id, sanitizeOne(item)])),
  measure: ids => measure(renderer, ids),
  measureCanvas(ids) {
    const { style } = renderer.container;
    const previous = style.cssText;
    // Match the editor canvas's containing block so percent board coordinates and sizes resolve the same way.
    style.cssText = 'position:absolute;left:0;top:0;width:0;height:0';
    try { return measure(renderer, ids); }
    finally { style.cssText = previous; }
  },
  standaloneHtml: (file, id) => standaloneHtml(renderer, file, id),
  computed: ids => computed(renderer, ids),
  check: (id, fonts, widths, only) => check(renderer, id, fonts, widths, only),
  rect: id => rect(renderer, id),
  paintBounds: id => paintBounds(renderer, id),
  measureContent: (id, axes) => measureContent(renderer, id, axes),
  previewWidth: (id, width) => {
    restoreWidth?.();
    restoreWidth = width === undefined ? undefined : previewWidth(renderer,id,width);
  },
  previewState: (mainId, state) => renderer.previewState(mainId, state),
  previewTheme: (rootId, theme) => renderer.previewTheme(rootId, theme),
  setTime: async (seconds, root, draw) => {
    // The whole board moves, not only the node: a layer inside a fading frame fades with it.
    const hosts = boards(root), videos = hosts.flatMap(host => [...(host.shadowRoot?.querySelectorAll('video') ?? [])]);
    renderer.setTime(seconds, root === undefined ? undefined : hosts[0]?.dataset.artboardId ?? root, draw);
    for (const video of videos) video.pause();
    if (seconds === null) { for (const video of videos) if (video.readyState > 0) video.currentTime = 0; return; }
    await Promise.all(videos.map(video => seek(video, seconds)));
  },
  setPointer: pointer => renderer.setPointer(pointer),
  compileShaders: shaders => renderer.compileShaders(shaders),
  drawShaders: (ratio, nodeId) => renderer.drawShaders(ratio, nodeId),
  estimateDepth: imageUrl => estimateDepth(imageUrl),
};

declare global { interface Window { chortWorker: WorkerBridge } }
window.chortWorker = bridge;
