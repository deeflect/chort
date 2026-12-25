import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Doc, Guide } from '../../../shared/types.ts';
import { canvas, client, getUi } from '../store.ts';
import { edges, gridLines, rulerOrigin, rulerStep, snapGuide, type Camera, type Prefs, type Rect } from './logic.ts';
import { getCamera, onCamera, useCamera } from './camera.ts';
import { boardRects, getPrefs, pageOf, run, select } from './state.ts';

const SIZE = 20; // ruler strip thickness, screen px
type Board = Rect & { id: string };
type Pick = Guide & { file: string; page: string; owner: string; index: number };

// A pointer down off the guide or a file or page change clears the pick. Delete removes it.
let picked: Pick | null = null;
let cancelDrag: (() => void) | null = null;
const listeners = new Set<() => void>();
const setPick = (next: Pick | null) => { if (next === picked) return; picked = next; listeners.forEach(fn => fn()); };
const getGuidePick = () => picked;
export const clearGuidePick = () => { cancelDrag?.(); setPick(null); };
// The canvas a float may cover, in window space: the overlay less the ruler rails when they show, the top pills and the
// bottom control row, so an open thread never hides the file chip, inspector, review pills or the dock.
export function canvasBounds(): DOMRect | null {
  const overlay = document.querySelector('.overlay'), host = overlay?.getBoundingClientRect();
  if (!overlay || !host) return null;
  // Panels floating over the canvas (Editor.tsx); read from the variables because the panel itself may still be sliding in.
  const style = getComputedStyle(overlay), over = (side: string) => parseFloat(style.getPropertyValue(`--over-${side}`)) || 0;
  const rail = document.querySelector('.overlay .ruler.is-top') ? SIZE : 0;
  const shown = (selector: string) => [...document.querySelectorAll(selector)].filter(el => !el.closest('[inert]')).map(el => el.getBoundingClientRect()).filter(box => box.height);
  const top = Math.max(host.top + rail, ...shown('.file-chip, .review-nav, .right-pill, .review-comments').map(box => box.bottom));
  const bottom = shown('.canvas-tools')[0]?.top ?? host.bottom;
  return new DOMRect(host.left + rail + over('left'), top, host.width - rail - over('left') - over('right'), bottom - top);
}
export function removePickedGuide(): boolean {
  const pick = picked, doc = pick && activeDoc(pick.file, pick.page);
  const list = doc && guidesOf(doc, pick.page, pick.owner);
  clearGuidePick();
  if (!pick || !list || !sameGuide(list, pick)) return false;
  void run({ name: 'setGuides', args: { id: pick.owner, guides: list.filter((_, i) => i !== pick.index) } });
  return true;
}
const activeDoc = (file: string, page: string) => getUi().active === file && pageOf(file) === page ? client.documents.get(file)?.doc : undefined;
const guidesOf = (doc: Doc, page: string, owner: string): Guide[] | undefined => {
  const target = owner === page ? doc.pages[page] : doc.nodes[owner]?.parent === page ? doc.nodes[owner] : undefined;
  return target && (target.guides ?? []);
};
const sameGuide = (list: Guide[], pick: Pick) => list[pick.index]?.axis === pick.axis && list[pick.index].at === pick.at;

// The board under a world point, topmost (last painted) first.
function boardAt(boards: Board[], x: number, y: number): Board | undefined {
  for (let i = boards.length - 1; i >= 0; i--) {
    const b = boards[i];
    if (x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) return b;
  }
}

type Live = { axis: Guide['axis']; existing?: Pick; clientX: number; clientY: number; ctrlKey: boolean };
type Ink = { mark: string; fg: string; font: string };
type SnapCache = { doc: Doc; rev: number | undefined; camera: Camera; width: number; height: number; inset: number; boards: Map<string, number[]>; owners: Map<string, number[]> };

function visibleTargets(axis: Guide['axis'], boards: Board[], cache: SnapCache): number[] {
  const { camera: { x, y, zoom }, width, height, inset } = cache;
  const intersects = (rect: Rect) => rect.x < (width - x) / zoom && rect.y < (height - y) / zoom &&
    rect.x + rect.width > (inset - x) / zoom && rect.y + rect.height > (inset - y) / zoom;
  // A wheel can update the camera before the canvas has painted it. Read world geometry from the applied transform.
  const origin = canvas.getBoundingClientRect(), scale = new DOMMatrixReadOnly(canvas.style.transform).a;
  const renderer = client.mirror.renderer;
  return boards.flatMap(board => {
    if (!intersects(board)) return [];
    const cached = cache.boards.get(board.id);
    if (cached) return cached;
    const candidates: number[] = [];
    for (const el of renderer.hosts.get(board.id)?.shadowRoot?.querySelectorAll<HTMLElement>('[data-node-id]') ?? []) {
      if (renderer.element(el.dataset.nodeId!) !== el) continue;
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const rect = { x: (box.left - origin.left) / scale, y: (box.top - origin.top) / scale, width: box.width / scale, height: box.height / scale };
      if (intersects(rect) && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) candidates.push(...edges(rect, axis));
    }
    cache.boards.set(board.id, candidates);
    return candidates;
  });
}

type AxisKey = { shift: number; zoom: number; span: number; ratio: number; bandStart: number; bandSize: number };
const sameAxis = (a: AxisKey | null, b: AxisKey) => !!a && a.shift === b.shift && a.zoom === b.zoom && a.span === b.span && a.ratio === b.ratio && a.bandStart === b.bandStart && a.bandSize === b.bandSize;

// Placed by transform from the overlay's corner: a pan writes no layout properties.
const guideStyle = (axis: Guide['axis'], screen: number, span: Rect | null) => axis === 'x'
  ? { left: 0, top: 0, transform: `translate(${screen}px, ${span ? span.y : 0}px)`, width: 1, height: span ? span.height : '100%' }
  : { left: 0, top: 0, transform: `translate(${span ? span.x : 0}px, ${screen}px)`, height: 1, width: span ? span.width : '100%' };

// Guides and layout grids follow the camera reactively only when actually present or dragged.
function RulerOverlays({ doc, file, page, boards, prefs, pick, live, resolve, drag, view }: {
  doc: Doc; file: string; page: string; boards: Board[]; prefs: Prefs; pick: Pick | null; live: Live | null;
  resolve: (live: Live, cam: Camera, bounds: Board[], current: Doc, revision: number | undefined, prefs: Prefs, box: DOMRect) => { axis: Guide['axis']; owner: string; index: number | null; at: number; screen: number; remove: boolean };
  drag: (event: React.PointerEvent, axis: Guide['axis'], existing?: Pick) => void;
  view: () => DOMRect | null;
}) {
  const camera = useCamera();
  if (!camera) return null;
  const rev = client.documents.get(file)?.rev;
  const { zoom } = camera;
  const box = live && view();
  const shown = live && box && resolve(live, camera, boards, doc, rev, prefs, box);
  const lines: { key: string; screen: number; span: Rect | null; item: Pick }[] = [];
  if (prefs.guides) for (const [owner, base] of [[page, null] as const, ...boards.map(b => [b.id, b] as const)]) guidesOf(doc, page, owner)?.forEach((g, index) => {
    if (shown && shown.index === index && shown.owner === owner) return;
    const offset = base ? base[g.axis] : 0, screen = Math.round((g.at + offset) * zoom + (g.axis === 'x' ? camera.x : camera.y)); // whole px keeps the 1px line crisp
    lines.push({ key: `${owner}:${index}`, screen, item: { file, page, owner, index, axis: g.axis, at: g.at }, span: base && { x: base.x * zoom + camera.x, y: base.y * zoom + camera.y, width: base.width * zoom, height: base.height * zoom } });
  });
  return <>
    {prefs.layoutGrids && boards.map(board => {
      const node = doc.nodes[board.id];
      if (!node?.grids) return null;
      const rect = { left: 0, top: 0, transform: `translate(${board.x * zoom + camera.x}px, ${board.y * zoom + camera.y}px)`, width: board.width * zoom, height: board.height * zoom };
      const own = gridLines(node.grids, board.width, board.height);
      const bands = (edges: number[], axis: 'x' | 'y') => edges.flatMap((start, i) => i % 2 ? [] : [<div key={`${axis}${i}`} className="layout-band"
        style={axis === 'x' ? { left: start * zoom, width: (edges[i + 1] - start) * zoom, top: 0, height: '100%' } : { top: start * zoom, height: (edges[i + 1] - start) * zoom, left: 0, width: '100%' }} />]);
      return <div key={board.id} className="layout-grid" aria-hidden style={rect}>
        {node.grids.map((grid, index) => grid.kind === 'grid' && <div key={index} className="layout-cells" style={{ backgroundSize: `${grid.size * zoom}px ${grid.size * zoom}px` }} />)}
        {bands(own.x, 'x')}{bands(own.y, 'y')}
      </div>;
    })}
    {lines.map(({ key, screen, span, item }) => <div key={key} className={`ruler-guide guide-hit is-${item.axis}${pick?.file === file && pick.page === page && pick.owner === item.owner && pick.index === item.index && pick.axis === item.axis && pick.at === item.at ? ' is-picked' : ''}`}
      style={guideStyle(item.axis, screen, span)} onPointerDown={event => drag(event, item.axis, item)} />)}
    {shown && <>
      <div className={`ruler-guide is-${shown.axis}${shown.remove ? ' is-removing' : ''}`} style={guideStyle(shown.axis, shown.screen, null)} />
      <span className="mark-pill" style={shown.axis === 'x' ? { left: shown.screen, top: SIZE + 16 } : { top: shown.screen, left: SIZE + 24 }}>{shown.at}</span>
    </>}
  </>;
}

// Rulers, ruler guides and layout grids, drawn in the overlay from the camera.
// Ruler strips paint directly on onCamera() without React re-renders; guides/grids subscribe only when present.
export function Rulers({ doc, file, page, selection, selWorld, boards, prefs, view }: {
  doc: Doc; file: string; page: string; selection: string[]; selWorld: Rect | null; boards: Board[]; prefs: Prefs; view: () => DOMRect | null;
}) {
  const pick = useSyncExternalStore(fn => { listeners.add(fn); return () => listeners.delete(fn); }, getGuidePick);
  const [live, setLive] = useState<Live | null>(null);
  const snapCache = useRef<SnapCache | null>(null);
  const lengthRef = useRef({ top: 0, left: 0 });
  const top = useRef<HTMLCanvasElement>(null), left = useRef<HTMLCanvasElement>(null), ink = useRef<Ink | null>(null);
  const topCtx = useRef<CanvasRenderingContext2D | null>(null), leftCtx = useRef<CanvasRenderingContext2D | null>(null);
  const lastTop = useRef<AxisKey | null>(null), lastLeft = useRef<AxisKey | null>(null);
  const origin = rulerOrigin(doc, selection, boards);
  const stateRef = useRef({ origin, selWorld, rulers: prefs.rulers });
  stateRef.current = { origin, selWorld, rulers: prefs.rulers };
  const rev = client.documents.get(file)?.rev;
  useLayoutEffect(() => clearGuidePick, [file, page]);

  const paintRulers = useCallback((camera: Camera | null, force = false) => {
    const colors = ink.current, { origin, selWorld, rulers } = stateRef.current;
    if (!rulers || !colors || !camera) return;
    const { zoom } = camera;
    const step = rulerStep(zoom), minor = step / (String(step)[0] === '2' ? 4 : 5), ratio = devicePixelRatio;
    for (const [el, ctxRef, lastRef, horizontal] of [[top.current, topCtx, lastTop, true], [left.current, leftCtx, lastLeft, false]] as const) {
      if (!el) continue;
      const span = horizontal ? lengthRef.current.top : lengthRef.current.left;
      if (!span) continue;
      const shift = horizontal ? camera.x + origin.x * zoom : camera.y + origin.y * zoom;
      const bandStart = selWorld ? (horizontal ? selWorld.x * zoom + camera.x : selWorld.y * zoom + camera.y) : NaN;
      const bandSize = selWorld ? (horizontal ? selWorld.width * zoom : selWorld.height * zoom) : NaN;
      const key: AxisKey = { shift, zoom, span, ratio, bandStart, bandSize };
      if (!force && sameAxis(lastRef.current, key)) continue;
      lastRef.current = key;
      const width = Math.round((horizontal ? span : SIZE) * ratio), height = Math.round((horizontal ? SIZE : span) * ratio);
      if (el.width !== width || el.height !== height) { el.width = width; el.height = height; } // resizing clears the canvas, so only on a size change
      const ctx = ctxRef.current ?? (ctxRef.current = el.getContext('2d'));
      if (!ctx) continue;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, horizontal ? span : SIZE, horizontal ? SIZE : span);
      if (!horizontal) ctx.transform(0, 1, 1, 0, 0, 0); // the left strip is the top strip with x and y swapped, ticks toward the canvas
      if (selWorld) { ctx.fillStyle = colors.mark; ctx.globalAlpha = 0.24; ctx.fillRect(bandStart, 0, bandSize, SIZE); ctx.globalAlpha = 1; }
      ctx.fillStyle = colors.fg;
      ctx.font = colors.font;
      ctx.textBaseline = 'top';
      ctx.beginPath();
      const majors: [number, number][] = [];
      for (let value = Math.floor(-shift / zoom / minor) * minor; value * zoom + shift < span; value += minor) {
        const x = Math.round(value * zoom + shift) + 0.5, major = Math.abs(value / step - Math.round(value / step)) < 1e-6;
        ctx.rect(x - 0.5, major ? 0 : SIZE - 4, 1, major ? SIZE : 4);
        if (major) majors.push([x, Math.round(value)]);
      }
      ctx.fill();
      if (horizontal) {
        for (const [x, value] of majors) ctx.fillText(String(value), x + 3, 3);
      } else if (majors.length) {
        ctx.setTransform(0, ratio, -ratio, 0, 0, 0); // rotated +90deg once for all left-ruler labels
        for (const [x, value] of majors) ctx.fillText(String(value), x + 3, -15);
      }
    }
  }, []);

  // Strip lengths from a ResizeObserver and colours read once per mount (the editor chrome has one theme): no layout reads per frame.
  useLayoutEffect(() => {
    const t = top.current, l = left.current;
    topCtx.current = leftCtx.current = null;
    lastTop.current = lastLeft.current = null;
    if (!prefs.rulers || !t || !l) return;
    const css = getComputedStyle(t);
    ink.current = { mark: css.getPropertyValue('--color-mark'), fg: css.color, font: `${css.fontWeight} ${css.fontSize} ${css.fontFamily}` };
    lengthRef.current = { top: t.clientWidth, left: l.clientHeight };
    paintRulers(getCamera(), true);
    let alive = true;
    void document.fonts.load(ink.current.font).then(() => { if (alive) paintRulers(getCamera(), true); }); // redraw once Inter is in
    const observer = new ResizeObserver(() => {
      lengthRef.current = { top: t.clientWidth, left: l.clientHeight };
      paintRulers(getCamera(), true);
    });
    observer.observe(t); observer.observe(l);
    const stopCamera = onCamera(cam => paintRulers(cam));
    return () => { alive = false; observer.disconnect(); stopCamera(); };
  }, [prefs.rulers, paintRulers]);

  useEffect(() => {
    const clear = (event: PointerEvent) => { if (!(event.target as Element).closest?.('.guide-hit')) setPick(null); };
    window.addEventListener('pointerdown', clear, true);
    return () => window.removeEventListener('pointerdown', clear, true);
  }, []);

  useLayoutEffect(() => {
    paintRulers(getCamera());
  }, [selWorld?.x, selWorld?.y, selWorld?.width, selWorld?.height, origin.x, origin.y, prefs.rulers, paintRulers]);

  // Ruler or guide drag: the guide follows the pointer with a readout; back over its ruler removes it.
  // Resolved against the camera of the moment, so a pan mid-drag (wheel) keeps the guide under the pointer.
  const resolve = ({ axis, existing, clientX, clientY, ctrlKey }: Live, cam: Camera, bounds: Board[], current: Doc, revision: number | undefined, prefs: Prefs, box: DOMRect) => {
    const x = clientX - box.left, y = clientY - box.top;
    const screen = axis === 'x' ? x : y, world = (screen - (axis === 'x' ? cam.x : cam.y)) / cam.zoom;
    const owner = existing?.owner ?? boardAt(bounds, (x - cam.x) / cam.zoom, (y - cam.y) / cam.zoom)?.id ?? page;
    const board = bounds.find(b => b.id === owner), base = board?.[axis] ?? 0;
    const remove = prefs.rulers && screen < SIZE;
    let at = Math.round(world - base);
    if (prefs.snap && !ctrlKey && !remove) {
      const { width, height } = box, inset = prefs.rulers ? SIZE : 0;
      let cache = snapCache.current;
      if (!cache || cache.doc !== current || cache.rev !== revision || cache.camera !== cam || cache.width !== width || cache.height !== height || cache.inset !== inset) {
        cache = snapCache.current = { doc: current, rev: revision, camera: cam, width, height, inset, boards: new Map(), owners: new Map() };
      }
      let positions = cache.owners.get(owner);
      if (!positions) {
        const targets = visibleTargets(axis, board ? [board] : owner === page ? bounds : [], cache);
        positions = [...new Set(targets.map(target => Math.round(target - base)))].sort((a, b) => a - b);
        cache.owners.set(owner, positions);
      }
      at = snapGuide(world - base, positions, cam.zoom);
    }
    return { axis, owner, index: existing?.index ?? null, at, screen: (at + base) * cam.zoom + (axis === 'x' ? cam.x : cam.y), remove };
  };
  function drag(event: React.PointerEvent, axis: Guide['axis'], existing?: Pick) {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    cancelDrag?.();
    if (existing) { setPick(existing); select([]); }
    if (!view()) return;
    const original = existing && guidesOf(doc, page, existing.owner)?.[existing.index];
    const point = (e: PointerEvent): Live => ({ axis, existing, clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey });
    const pointer = event.pointerId;
    let moved = false;
    const move = (e: PointerEvent) => { if (e.pointerId === pointer) { moved = true; setLive(point(e)); } };
    const cancel = (e: PointerEvent) => { if (e.pointerId === pointer) end(); };
    const end = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel);
      cancelDrag = null;
      snapCache.current = null;
      setLive(null);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      const current = activeDoc(file, page), cam = getCamera(), box = canvas.parentElement?.getBoundingClientRect();
      const revision = client.documents.get(file)?.rev;
      const done = moved && current && cam && box ? resolve(point(e), cam, current === doc && revision === rev ? boards : boardRects(current, page), current, revision, getPrefs(), box) : null;
      end();
      if (!done || !current) return;
      const list = guidesOf(current, page, done.owner);
      if (!list || existing && (list[existing.index] !== original || !sameGuide(list, existing))) { setPick(null); return; }
      const next = done.index === null ? [...list, { axis, at: done.at }] : list.map((g, i) => i === done.index ? { axis, at: done.at } : g);
      if (done.remove) { if (done.index !== null) { setPick(null); void run({ name: 'setGuides', args: { id: done.owner, guides: list.filter((_, i) => i !== done.index) } }); } return; }
      if (!existing || existing.at !== done.at) {
        if (existing) setPick({ ...existing, at: done.at });
        void run({ name: 'setGuides', args: { id: done.owner, guides: next } });
      }
    };
    cancelDrag = end;
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel);
  }

  const hasGuides = prefs.guides && (!!doc.pages[page]?.guides?.length || boards.some(b => !!doc.nodes[b.id]?.guides?.length));
  const hasGrids = prefs.layoutGrids && boards.some(b => !!doc.nodes[b.id]?.grids?.length);

  return <>
    {(hasGuides || hasGrids || live) && <RulerOverlays doc={doc} file={file} page={page} boards={boards} prefs={prefs} pick={pick} live={live} resolve={resolve} drag={drag} view={view} />}
    {prefs.rulers && <>
      <canvas ref={top} className="ruler is-top" onPointerDown={event => drag(event, 'y')} />
      <canvas ref={left} className="ruler is-left" onPointerDown={event => drag(event, 'x')} />
      <div className="ruler is-corner" aria-hidden />
    </>}
  </>;
}
