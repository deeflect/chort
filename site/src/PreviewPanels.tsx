import type { KeyboardEvent, ReactNode } from 'react';
import { Check, Columns3, Diamond, File, Frame, History, MessageCircle, Plus, Rows3, SlidersHorizontal, StickyNote, Type, Undo2 } from 'lucide-react';
import { Logo } from '../../src/web/app/ui/Logo.tsx';
import { GlyphMark } from './GlyphMark.tsx';
import { Swap } from './Swap.tsx';
import { COMMENT, FILLABLE, FILLS, LAYERS, ROUNDED, TEXTS, TURNS, U, hasChildren, order, type Box, type Edit, type Id, type Kind, type Run } from './previewModel.ts';

const ICONS: Record<Kind, typeof Frame> = { frame: Frame, row: Columns3, col: Rows3, text: Type, card: Diamond };
const icon = (I: typeof Frame, size = 16) => <I size={size} strokeWidth={1.5} aria-hidden />;

export function LayerTree({ landed, selected, open, select, toggle, nudge }: {
  landed: number; selected: Id | null; open: Partial<Record<Id, boolean>>;
  select: (id: Id) => void; toggle: (id: Id) => void; nudge: (id: Id) => (event: KeyboardEvent) => void;
}) {
  let cut = Infinity; // rows deeper than a collapsed parent are hidden
  const rows = LAYERS.slice(0, landed).filter(layer => {
    if (layer.depth > cut) return false;
    cut = hasChildren(layer.id) && !open[layer.id] ? layer.depth : Infinity;
    return true;
  });
  return <ul aria-label="Layers">
    {rows.map(item => <li key={item.id}>
      <div className={`row layer interactive${selected === item.id ? ' is-selected' : ''}${item.depth === 0 ? ' is-board' : ''}`} onClick={() => select(item.id)}>
        <span className="indent">{Array.from({ length: item.depth }, (_, i) => <i key={i} />)}</span>
        {hasChildren(item.id)
          ? <button className="chev interactive" onClick={event => { event.stopPropagation(); toggle(item.id); }} aria-label={open[item.id] ? 'Collapse' : 'Expand'} aria-expanded={!!open[item.id]}><Chevron open={!!open[item.id]} /></button>
          : <span className="chev" />}
        {icon(ICONS[item.kind])}
        <button className="row-name" onKeyDown={nudge(item.id)} aria-pressed={selected === item.id}>{item.swap ? <Swap id={item.swap} mirror /> : item.name}</button>
        {item.note && <StickyNote size={12} strokeWidth={1.5} className="row-note" aria-hidden />}
        {item.depth === 0 && <span className="mono row-meta">1280</span>}
      </div>
    </li>)}
    {landed === LAYERS.length && <li aria-hidden><span className="row layer is-board interactive inert"><span className="indent" /><span className="chev"><Chevron open={false} /></span>{icon(Frame)}<span className="row-name">Pricing · mobile</span><span className="mono row-meta">390</span></span></li>}
  </ul>;
}

const Chevron = ({ open }: { open: boolean }) =>
  <svg width="16" height="16" viewBox="-4 -4 32 32" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={open ? 'm6 9 6 6 6-6' : 'm9 18 6-6-6-6'} /></svg>;

export type Tab = 'design' | 'comments' | 'history';
type Values = { box: Box; fill?: number; radius?: number; text?: string };

export function RightPanel({ tab, setTab, view, live, done, undone, selected, values, set, openThread, undo }: {
  tab: Tab; setTab: (tab: Tab) => void; view: Pick<Run, 'pin'>; live: boolean; done: number; undone: number;
  selected: Id | null; values: Values | null;
  set: (patch: Edit) => void;
  openThread: () => void; undo: () => void;
}) {
  const tabButton = (id: Tab, label: string, children: ReactNode) =>
    <button className={`segment interactive${tab === id ? ' is-current' : ''}`} onClick={() => setTab(id)} aria-pressed={tab === id} aria-label={label}>{children}</button>;
  const kept = TURNS.slice(0, done - undone).map((turn, index) => ({ ...turn, index })).reverse();
  return <aside className="right">
    <div className="right-tabs">
      <span className="segments right-segments">
        {tabButton('design', 'Design', icon(SlidersHorizontal))}
        {tabButton('comments', 'Comments', <>{icon(MessageCircle)}{view.pin === 'open' && <span className="badge mono">1</span>}</>)}
        <span className="segment interactive inert" aria-hidden>{icon(File)}</span>
        {tabButton('history', 'History', icon(History))}
      </span>
    </div>
    {tab === 'design' && <>
      {selected && values ? <Inspector id={selected} values={values} set={set} /> : <section className="panel" aria-hidden>
        <h3>Page</h3>
        <div className="fields one"><span className="field interactive inert"><span className="swatch" /><span className="mono field-value">#0A0A0A</span><span className="mono field-unit">100%</span></span></div>
      </section>}
      <section className="panel" aria-hidden><h3>Notes</h3><p className="note interactive inert">Plans rise in one by one, 80 ms apart. Take it lifts 2 px on hover.</p></section>
      <section className="panel" aria-hidden><h3 className="panel-row">Tokens<span className="icon-button interactive inert">{icon(Plus)}</span></h3></section>
      <section className="panel agents" aria-hidden>
        <h3>Agents</h3>
        <div className="agent-row interactive inert"><span className="agent-logo"><Logo client="claude-code" size={14} /></span><span className="grow">Claude Code</span><i className={live ? 'is-live' : ''} /></div>
        <div className="agent-row interactive inert"><span className="agent-logo"><Logo client="codex" size={14} /></span><span className="grow">Codex</span><i /></div>
      </section>
    </>}
    {tab === 'comments' && <section className="panel list">
      <h3>Comments</h3>
      {view.pin !== 'none' && <button className="thread-row interactive" onClick={openThread}>
        <span className="avatar">D</span>
        <span className="thread-text"><span className="thread-head">{COMMENT.author}<span className="mono">{COMMENT.time}</span>{view.pin === 'resolved' && <span className="resolved">{icon(Check, 14)}Resolved</span>}</span>
          <span className="thread-body">{COMMENT.text}</span></span>
      </button>}
    </section>}
    {tab === 'history' && <section className="panel list">
      <h3 className="panel-row">History<button className="text-button interactive" onClick={undo} disabled={live || !kept.length}>{icon(Undo2, 14)}Undo turn</button></h3>
      {kept.map(turn => <div key={turn.index} className="history-row">
        <GlyphMark size={16} state="idle" tone="fg-2" /><span className="row-name">{turn.title}</span><span className="mono row-meta">Claude Code</span>
      </div>)}
    </section>}
  </aside>;
}

function Inspector({ id, values, set }: { id: Id; values: Values; set: (patch: Edit) => void }) {
  const { box } = values;
  const num = (key: 'x' | 'y' | 'w' | 'h' | 'radius', label: string, value: number, locked = false) =>
    <label key={key} className="field"><span className="field-key">{label}</span>
      {locked ? <span className="mono field-value">{Math.round(value)}</span>
        : <input key={Math.round(value)} className="mono field-value" defaultValue={Math.round(value)} inputMode="numeric" aria-label={label}
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) event.currentTarget.blur(); }}
          onBlur={event => { const v = Number(event.currentTarget.value); if (Number.isFinite(v) && Math.round(v) !== Math.round(value)) set({ [key]: v } as Edit); else event.currentTarget.value = String(Math.round(value)); }} />}
    </label>;
  return <section className="panel">
    <h3>{LAYERS[order(id)].name}</h3>
    <div className="fields">
      {num('x', 'X', box.x * U, id === 'board')}{num('y', 'Y', box.y * U, id === 'board')}{num('w', 'W', box.w * U)}{num('h', 'H', box.h * U)}
      {ROUNDED.includes(id) && num('radius', 'R', (values.radius ?? 0) * U)}
    </div>
    {FILLABLE.includes(id) && <div className="swatches" role="radiogroup" aria-label="Fill">
      {FILLS.map((fill, index) => <button key={fill.value} className={`swatch-choice${values.fill === index ? ' is-current' : ''}`} style={{ background: fill.value }}
        role="radio" aria-checked={values.fill === index} aria-label={fill.value} title={fill.value} onClick={() => set({ fill: index })} />)}
    </div>}
    {id in TEXTS && <div className="fields one">
      <input key={values.text} className="field text-field" defaultValue={values.text} aria-label="Text"
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) event.currentTarget.blur(); }}
        onBlur={event => { if (event.currentTarget.value && event.currentTarget.value !== values.text) set({ text: event.currentTarget.value }); }} />
    </div>}
  </section>;
}
