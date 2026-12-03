import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { ChevronDown, Archive, File, Hand, Hash, MessageCircle, Minus, MousePointer2, PanelLeft, PenTool, Plus, Redo2, Square, StickyNote, Type, Undo2, X } from 'lucide-react';
import { GlyphMark } from './GlyphMark.tsx';
import { agent } from './agent.ts';
import { Swap } from './Swap.tsx';
import { Comet } from './WorkingOutline.tsx';
import { LayerTree, RightPanel, type Tab } from './PreviewPanels.tsx';
import { BOARD, COMMENT, EMPTY, END, FILL_DEFAULT, FILLS, PLANS, SNAPSHOT, TEXTS, TURNS, U, ZOOMS, order, parentOf, shown, type Box, type Edit, type Id, type Run } from './previewModel.ts';
import './preview.css';

// The editor as drawn on L11: a scripted agent draws a pricing board in turns, and the visitor can select, move, edit, comment-read, undo, zoom and pan.
type Measured = Box & { r: number };
const PAN: [number, number] = [120, 88]; // the board centred in the 760 × 756 canvas of a 1280 frame
const DEFAULT_ZOOM = 41;

// The pieces the preview draws but does not wire (class "inert") answer a press with one dim-and-settle, so a click reads as "not here", never as broken.
export const inertPress = ({ target }: { target: EventTarget | null }) => {
  const el = (target as Element | null)?.closest?.<HTMLElement>('.inert');
  if (!el) return null;
  el.classList.remove('is-pressed-inert');
  void el.offsetWidth; // restart the dip on every press
  el.classList.add('is-pressed-inert');
  return el;
};

export function AppPreview() {
  const [run, setRun] = useState<Run>(SNAPSHOT);
  const [undone, setUndone] = useState(0);
  const [now, setNow] = useState(0);
  const [selected, setSelected] = useState<Id | null>(null);
  const [hovered, setHovered] = useState<Id | null>(null);
  const [open, setOpen] = useState<Partial<Record<Id, boolean>>>({ board: true, hero: true, plans: true });
  const [offsets, setOffsets] = useState<Partial<Record<Id, [number, number]>>>({});
  const [edits, setEdits] = useState<Partial<Record<Id, Edit>>>({});
  const [boxes, setBoxes] = useState<Partial<Record<Id, Measured>>>({});
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [pan, setPan] = useState<[number, number]>(PAN);
  const [tool, setTool] = useState<'move' | 'hand'>('move');
  const [tab, setTab] = useState<Tab>('design');
  const [thread, setThread] = useState(false);
  const app = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  const undoneRef = useRef(0);
  const drag = useRef<{ kind: 'layer'; id: Id; x: number; y: number; from: [number, number]; r: Box } | { kind: 'pan'; x: number; y: number; from: [number, number] } | null>(null);
  const z = zoom / 100 * U; // screen px per board px
  const view = shown(run, undone);

  const later = (fn: () => void, ms: number) => { timers.current.push(window.setTimeout(fn, ms)); };
  // One agent turn: waits for quiet and the page-wide lock, then plays its steps; the comet runs on the board for all of it.
  const playTurn = (index: number, then: () => void) => {
    if (performance.now() < agent.quietUntil || !agent.take('preview', 'board')) { later(() => playTurn(index, then), 250); return; }
    setRun(r => ({ ...r, live: true, started: performance.now() }));
    let t = 0;
    for (const [gap, patch] of TURNS[index].steps) { t += gap; later(() => setRun(r => ({ ...r, ...patch })), t); }
    later(() => { setRun(r => ({ ...r, live: false, at: null, done: index + 1 })); agent.release('preview'); then(); }, t + 200);
  };
  const finish = () => { timers.current.forEach(clearTimeout); timers.current = []; setRun(END); agent.release('preview'); };

  useEffect(() => {
    void document.fonts.ready.then(() => setBoxes({})); // the serif changes the board's line boxes once it loads
    if (!document.documentElement.classList.contains('arrive')) { setRun(END); return; }
    setRun(EMPTY);
    const seen = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      seen.disconnect();
      const wrap = app.current!.closest('[data-land]');
      const go = () => {
        if (!document.documentElement.classList.contains('arrive')) { setRun(END); return; } // a load scrolled down shows the finished page
        if (wrap && !wrap.matches('.is-landed') || document.documentElement.classList.contains('building') || document.querySelector('.loader')) { later(go, 100); return; } // the page draws the frame first
        playTurn(0, () => later(() => {
          setRun(r => ({ ...r, pin: 'open' })); // Dee comments on the middle plan
          later(() => { if (!undoneRef.current) playTurn(1, () => {}); }, 1800);
        }, 600));
      };
      go();
    }, { threshold: 0.4 });
    seen.observe(app.current!);
    return () => { seen.disconnect(); timers.current.forEach(clearTimeout); agent.release('preview'); };
  }, []);
  useEffect(() => {
    if (!run.live) return;
    const tick = window.setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(tick);
  }, [run.live]);

  // Boxes of every layer in canvas-area pixels, for the selection, hover, the agent outline and the pin.
  useLayoutEffect(() => {
    const host = area.current!.getBoundingClientRect();
    const next: Partial<Record<Id, Measured>> = {};
    area.current!.querySelectorAll<HTMLElement>('[data-id]').forEach(el => {
      const r = el.getBoundingClientRect();
      next[el.dataset.id as Id] = { x: r.left - host.left, y: r.top - host.top, w: r.width, h: r.height, r: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 };
    });
    setBoxes(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
  });

  const on = (id: Id) => order(id) < view.landed;
  // A layer's box in board pixels, relative to the board.
  const rel = (id: Id): Box | null => {
    const b = boxes[id], board = boxes.board;
    return b && board ? { x: (b.x - board.x) / z, y: (b.y - board.y) / z, w: b.w / z, h: b.h / z } : null;
  };
  const move = (id: Id, dx: number, dy: number, base = offsets[id] ?? [0, 0], r = rel(id)) => {
    if (!r || id === 'board') return;
    const [ox, oy] = offsets[id] ?? [0, 0];
    const W = edits.board?.w ?? BOARD, H = edits.board?.h ?? BOARD;
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    const x = clamp(base[0] + dx, -(r.x - ox), W - (r.x - ox) - r.w);
    const y = clamp(base[1] + dy, -(r.y - oy), H - (r.y - oy) - r.h);
    setOffsets(prev => ({ ...prev, [id]: [Math.round(x), Math.round(y)] }));
  };
  const select = (id: Id | null) => {
    setSelected(id);
    if (!id) return;
    const up: Partial<Record<Id, boolean>> = {};
    for (let p = parentOf(id); p; p = parentOf(p)) up[p] = true; // the tree opens to show what the board selected
    setOpen(prev => ({ ...prev, ...up }));
  };
  const idAt = (target: EventTarget) => {
    const id = (target as HTMLElement).closest<HTMLElement>('[data-id]')?.dataset.id as Id | undefined;
    return id && on(id) ? id : null;
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('.dock, .zoom, .canvas-pin, .thread-card, .inert')) return;
    setThread(false);
    if (tool === 'hand' || event.button === 1) {
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { kind: 'pan', x: event.clientX, y: event.clientY, from: pan };
      return;
    }
    const id = idAt(event.target);
    select(id);
    const r = id && rel(id);
    if (!id || id === 'board' || !r) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { kind: 'layer', id, x: event.clientX, y: event.clientY, from: offsets[id] ?? [0, 0], r };
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) { setHovered(tool === 'move' ? idAt(event.target) : null); return; }
    if (d.kind === 'pan') setPan([d.from[0] + event.clientX - d.x, d.from[1] + event.clientY - d.y]);
    else move(d.id, (event.clientX - d.x) / z, (event.clientY - d.y) / z, d.from, d.r);
  };
  const nudge = (id: Id) => (event: KeyboardEvent) => {
    const step = event.shiftKey ? 10 : 1;
    const keys: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const by = keys[event.key];
    if (!by) return;
    event.preventDefault();
    setSelected(id);
    move(id, by[0], by[1]);
  };
  // Zoom about the canvas centre; clicking the percent fits the board.
  const zoomTo = (next: number) => {
    const host = area.current!.getBoundingClientRect(), cx = host.width / 2, cy = host.height / 2, k = next / zoom;
    setZoom(next);
    setPan([cx - (cx - pan[0]) * k, cy - (cy - pan[1]) * k]);
  };
  const fit = () => {
    const host = area.current!.getBoundingClientRect();
    const next = Math.round(Math.min(DEFAULT_ZOOM, (host.width - 120) / BOARD / U * 100, (host.height - 200) / BOARD / U * 100));
    const size = BOARD * next / 100 * U;
    setZoom(next);
    setPan([Math.round((host.width - size) / 2), Math.round((host.height - size) / 2 - 30)]);
  };
  const set = (patch: Edit) => {
    const id = selected, r = id && rel(id);
    if (!id || !r) return;
    if (patch.x !== undefined || patch.y !== undefined) {
      const [ox, oy] = offsets[id] ?? [0, 0];
      setOffsets(prev => ({ ...prev, [id]: [Math.round(ox + (patch.x !== undefined ? patch.x / U - r.x : 0)), Math.round(oy + (patch.y !== undefined ? patch.y / U - r.y : 0))] }));
      return;
    }
    const edit: Edit = { ...patch };
    for (const key of ['w', 'h', 'radius'] as const) if (edit[key] !== undefined) edit[key] = Math.max(0, edit[key]! / U);
    setEdits(prev => ({ ...prev, [id]: { ...prev[id], ...edit } }));
  };
  const undo = () => { const next = undone + 1; undoneRef.current = next; setUndone(next); setSelected(null); setThread(false); };

  const fillOf = (id: Id) => edits[id]?.fill ?? (id === 'also' && view.dark ? 4 : FILL_DEFAULT[id]);
  const look = (id: Id): CSSProperties => {
    const [x, y] = offsets[id] ?? [0, 0], e = edits[id], fill = e?.fill ?? (id === 'also' && view.dark ? 4 : undefined);
    return { ...(x || y ? { translate: `${x}px ${y}px` } : {}), ...(e?.w !== undefined ? { width: e.w, flex: 'none' } : {}), ...(e?.h !== undefined ? { height: e.h } : {}),
      ...(e?.radius !== undefined ? { borderRadius: e.radius } : {}), ...(fill !== undefined ? { background: FILLS[fill].value } : {}) };
  };
  const layer = (id: Id, cls: string) => ({ 'data-id': id, className: `${cls} ${on(id) ? 'is-on' : 'is-off'}${FILLS[fillOf(id) ?? 0].dark ? ' is-dark' : ''}`, style: look(id) });
  const text = (id: Id) => edits[id]?.text ?? TEXTS[id];

  const seconds = run.live ? Math.max(0, Math.floor((now - run.started) / 1000)) : 0;
  const timer = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const toArea = (b?: Box) => b && { left: b.x, top: b.y, width: b.w, height: b.h };
  const sel = selected && on(selected) ? boxes[selected] : undefined;
  const hov = hovered && hovered !== selected && on(hovered) ? boxes[hovered] : undefined;
  const at = run.at && boxes[run.at];
  const board = boxes.board, also = boxes.also;
  const pinAt = also && on('also') && view.pin !== 'none' ? { x: also.x + also.w - 16, y: also.y + also.h - 8 } : null;
  const selRel = selected && rel(selected);
  const quiet = () => { agent.quietUntil = performance.now() + 6000; };

  return <div className="app" ref={app} onPointerDownCapture={quiet} onPointerDown={inertPress} onKeyDownCapture={quiet}>
    <div className="app-tabs" aria-hidden>
      <span className="dots"><i /><i /><i /></span>
      <span className="tab-home interactive inert"><GlyphMark state="idle" tone="fg-2" size={16} /></span>
      <span className="tab interactive inert"><File size={16} strokeWidth={1.5} />Kiln · site<span className="tab-x interactive inert"><X size={14} strokeWidth={1.5} /></span></span>
      <span className="tab is-current interactive inert"><GlyphMark size={16} />Gratis<span className="tab-x interactive inert"><X size={14} strokeWidth={1.5} /></span></span>
      <span className="tab interactive inert"><File size={16} strokeWidth={1.5} />Field notes<span className="tab-x interactive inert"><X size={14} strokeWidth={1.5} /></span></span>
      <span className="grow" />
      <span className="tab-new interactive inert"><Plus size={16} strokeWidth={1.5} /></span>
    </div>
    <div className="app-body">
      <aside className="left">
        <div className="file" aria-hidden>
          <span className="file-switch interactive inert"><span className="file-tile">G</span><span className="file-name">Gratis</span><ChevronDown size={14} strokeWidth={1.5} className="file-chev" /></span>
          <span className="grow" /><span className="icon-button interactive inert"><PanelLeft size={16} strokeWidth={1.5} /></span>
        </div>
        <div className="pages" aria-hidden>
          <div className="pages-head"><span>Pages</span><span className="icon-button interactive inert"><Plus size={16} strokeWidth={1.5} /></span></div>
          <div className="row is-selected interactive inert"><File size={16} strokeWidth={1.5} /><span className="row-name">Pricing</span><span className="mono row-meta">3</span></div>
          <div className="row interactive inert"><File size={16} strokeWidth={1.5} /><span className="row-name">Changelog</span><span className="mono row-meta">2</span></div>
          <div className="row interactive inert"><Archive size={16} strokeWidth={1.5} /><span className="row-name">Archive</span><span className="mono row-meta">2</span></div>
        </div>
        <div className="layers">
          <div className="segments" aria-hidden><span className="segment is-current interactive inert">Layers</span><span className="segment interactive inert">Theme</span></div>
          <LayerTree landed={view.landed} selected={selected} open={open} select={select} nudge={nudge} toggle={id => setOpen(prev => ({ ...prev, [id]: !prev[id] }))} />
        </div>
        <div className="status">
          <span className="status-main interactive inert"><GlyphMark state={run.live ? 'working' : 'idle'} size={20} />
          <span className="status-word" aria-live="polite">{run.live ? 'Drawing' : 'Idle'}</span></span>
          {run.live && <><span className="mono status-time">{timer}</span>
            <button className="stop-button interactive" onClick={finish} aria-label="Stop"><span /></button></>}
        </div>
      </aside>

      <div className={`area${tool === 'hand' ? ' is-hand' : ''}`} ref={area} onPointerDown={down} onPointerMove={moveDrag}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onPointerLeave={() => setHovered(null)}>
        <svg className="area-dots" aria-hidden><defs><pattern id="dots" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="10" cy="10" r="1" /></pattern></defs><rect width="100%" height="100%" fill="url(#dots)" /></svg>
        {board && <div className={`board-label interactive inert ${on('board') ? 'is-on' : 'is-off'}${run.live ? ' is-live' : ''}`} style={{ left: board.x, top: board.y - 24 }} aria-hidden>
          <span className="board-glyph"><GlyphMark size={16} state={run.live ? 'drawing' : 'idle'} /></span><span>Pricing</span><StickyNote size={12} strokeWidth={1.5} className="row-note" /><span className="mono">{Math.round(board.w / z * U)} × {Math.round(board.h / z * U)}</span></div>}
        <div className="world" style={{ transform: `translate(${pan[0]}px, ${pan[1]}px) scale(${z})` }}>
          <div {...layer('board', 'board')} data-comet="board" aria-hidden>
            <div {...layer('nav', 'b-nav')}><span className="serif">Gratis</span><span>Pricing</span><span>Changelog</span><span className="b-signin">Sign in</span></div>
            <div {...layer('hero', 'b-hero')}>
              <p {...layer('title', 'serif b-title')}>{text('title')}</p>
              <p {...layer('sub', 'b-sub')}>{edits.sub?.text ?? <Swap id="billed" />}</p>
            </div>
            <div {...layer('plans', 'b-plans')}>
              {PLANS.map(plan => <div key={plan.id} {...layer(plan.id, `b-card b-${plan.id}`)}>
                <span className="b-card-name">{plan.name}</span>
                <span className="b-price"><span className="serif">$0</span><span>/mo</span></span>
                <span className="b-features">{plan.features.map(f => <span key={f}>{f}</span>)}</span>
                <span className="b-take">Take it</span>
              </div>)}
            </div>
            <div {...layer('footer', 'b-footer')} />
          </div>
        </div>
        {board && on('board') && <Comet block="board" style={toArea(board)} />}
        {hov && <div className="hover-outline" style={toArea(hov)} aria-hidden />}
        {run.live && board && <div className={`agent-outline${at ? '' : ' is-gone'}`} style={toArea(at || board)} aria-hidden><span className="agent-tag"><GlyphMark size={14} tone="on-mark" /></span></div>}
        {sel && selRel && <div className="selection" style={toArea(sel)} aria-hidden><i /><i /><i /><i />
          <span className="size-pill mono">{Math.round(selRel.w * U)} × {Math.round(selRel.h * U)}</span></div>}
        {pinAt && <button className={`canvas-pin${view.pin === 'resolved' ? ' is-resolved' : ''}${thread ? ' is-open' : ''}`} style={{ left: pinAt.x, top: pinAt.y }}
          onClick={() => { setThread(!thread); setTab('comments'); }} aria-label={`${COMMENT.author}'s comment`} aria-expanded={thread}>D</button>}
        {pinAt && thread && <div className="thread-card" style={{ left: pinAt.x + 32, top: pinAt.y }} role="dialog" aria-label={`${COMMENT.author}'s comment`}>
          <span className="thread-head"><span className="avatar">D</span>{COMMENT.author}<span className="mono">{COMMENT.time}</span></span>
          <span className="thread-body">{COMMENT.text}</span>
          {view.pin === 'resolved' && <span className="resolved"><GlyphMark size={14} state="idle" />Resolved</span>}
        </div>}
        <div className="dock">
          <button className={`tool interactive${tool === 'move' ? ' is-current' : ''}`} onClick={() => setTool('move')} aria-label="Move" aria-pressed={tool === 'move'}><MousePointer2 size={16} strokeWidth={1.5} /></button>
          <button className={`tool interactive${tool === 'hand' ? ' is-current' : ''}`} onClick={() => setTool('hand')} aria-label="Hand" aria-pressed={tool === 'hand'}><Hand size={16} strokeWidth={1.5} /></button>
          {[Hash, Square, PenTool, Type, MessageCircle].map((I, i) => <span key={i} className="tool interactive inert" aria-hidden><I size={16} strokeWidth={1.5} /></span>)}
          <span className="tool interactive inert" aria-hidden><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M8 1.5 10 3.5 8 5.5 6 3.5Z M3.5 6 5.5 8 3.5 10 1.5 8Z M12.5 6 14.5 8 12.5 10 10.5 8Z M8 10.5 10 12.5 8 14.5 6 12.5Z" strokeLinejoin="round" /></svg></span>
          <span className="dock-sep" />
          <span className="tool interactive inert" aria-hidden><Undo2 size={16} strokeWidth={1.5} /></span>
          <span className="tool is-off" aria-hidden><Redo2 size={16} strokeWidth={1.5} /></span>
        </div>
        <div className="zoom">
          <button className="tool interactive" onClick={() => zoomTo(ZOOMS.filter(v => v < zoom).at(-1) ?? zoom)} disabled={zoom <= ZOOMS[0]} aria-label="Zoom out"><Minus size={16} strokeWidth={1.5} /></button>
          <button className="mono zoom-value interactive" onClick={fit} aria-label="Zoom to fit">{zoom}%</button>
          <button className="tool interactive" onClick={() => zoomTo(ZOOMS.find(v => v > zoom) ?? zoom)} disabled={zoom >= ZOOMS[ZOOMS.length - 1]} aria-label="Zoom in"><Plus size={16} strokeWidth={1.5} /></button>
        </div>
      </div>

      <RightPanel tab={tab} setTab={setTab} view={view} live={run.live} done={run.done} undone={undone} selected={selected && on(selected) ? selected : null}
        values={selected && selRel ? { box: selRel, fill: fillOf(selected), radius: boxes[selected] ? boxes[selected]!.r / z : undefined, text: text(selected) } : null}
        set={set} undo={undo} openThread={() => { setThread(true); select('also'); }} />
    </div>
  </div>;
}
