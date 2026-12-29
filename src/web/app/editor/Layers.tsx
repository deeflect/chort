import { boardLabel, liveTurns } from '../logic.ts';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Columns3, Component, Diamond, Eye, EyeOff, Frame, Image, Lock, LockOpen, Rows3, Shapes, Square, StickyNote, Type, Video } from 'lucide-react';
import type { Doc, Node, Turn } from '../../../shared/types.ts';
import { Field, IconButton, ResetRing } from '../ui/controls.tsx';
import { Glyph } from '../ui/glyph/Glyph.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { isInstance } from './components.ts';
import { childrenOf, childMap, dotRows, dropTarget, flattenLayers, inLayerOrder, isHidden, layerRange, tokenPrefix, tokenType, touchedWithin, type Drop } from './logic.ts';
import { NodeMenu, toggleHidden, toggleLocked } from './NodeMenu.tsx';
import { useDots, useTurnMarks } from './live.ts';
import { getUi } from '../store.ts';
import { pageOf, reveal, run, select } from './state.ts';
import { LayerFilter, LayerFilterEmpty } from './LayerFilter.tsx';
import { filterLayers, setTokenFilter, tokenUses, useTokenFilter } from './layerFilter.ts';
import { TokenPreview } from './TokenEditor.tsx';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const VIRTUAL_THRESHOLD = 150, ROW_HEIGHT = 28, OVERSCAN = 20;
const style = (node: Node, property: string) => [...node.styles].reverse().find(([name]) => name === property)?.[1];

export function icon(doc: Doc, node: Node) {
  if (node.component) return Component;
  if (isInstance(doc, node)) return Diamond;
  if (doc.pages[node.parent]) return Frame;
  if (node.type === 'text') return Type;
  if (node.type === 'image') return Image;
  if (node.type === 'video') return Video;
  if (node.type === 'svg') return Shapes;
  if (style(node, 'display')?.includes('flex')) return style(node, 'flex-direction')?.startsWith('column') ? Rows3 : Columns3;
  return Square;
}

type Actions = {
  down: (event: React.PointerEvent, id: string) => void;
  key: (event: React.KeyboardEvent, index: number) => void;
  click: (event: React.MouseEvent, id: string, selected: boolean) => void;
  menu: (event: React.MouseEvent, id: string, selected: boolean) => void;
  toggle: (id: string) => void;
  rename: (id: string | null) => void;
};
type RowProps = {
  project?: string; doc: Doc; rev: number; node: Node; index: number; depth: number; hasChildren: boolean; expanded: boolean; selected: boolean; focusable: boolean;
  twin?: number; status?: Turn['status']; leaving: boolean; actor?: string; touched: boolean; drop: string; renaming: boolean; match: boolean; on: { current: Actions };
};

// rev is a prop because nodes are patched in place: a node edit leaves every other prop equal.
const Row = memo(function Row({ project, twin, doc, node, index, depth, hasChildren, expanded, selected, focusable, status, leaving, actor, touched, drop, renaming, match, on }: RowProps) {
  const Icon = icon(doc, node);
  const artboard = !!doc.pages[node.parent];
  const width = project && artboard && style(node, 'width')?.match(/^([0-9.]+)px$/)?.[1];
  const hidden = isHidden(node), locked = !!node.locked;
  return <div data-row={index} role="treeitem" aria-level={depth + 1} aria-selected={selected} aria-expanded={hasChildren ? expanded : undefined}
    tabIndex={focusable ? 0 : -1}
    className={`layer interactive${selected ? ' is-selected' : ''}${hidden ? ' is-hidden' : ''}${artboard ? ' is-artboard' : ''}${match ? ' is-match' : ''}${drop}`}
    style={{ paddingLeft: `calc(var(--spacing-2) + ${depth} * var(--spacing-4))` }}
    onPointerDown={event => on.current.down(event, node.id)}
    // A clipped name slides to its tail on hover (CSS); measured here because names and widths change.
    onPointerEnter={event => { const el = event.currentTarget.querySelector('.layer-name'); el?.classList.toggle('is-long', el.scrollWidth > el.clientWidth); }}
    onContextMenu={event => on.current.menu(event, node.id, selected)}
    onClick={event => on.current.click(event, node.id, selected)}
    onKeyDown={event => on.current.key(event, index)}>
    <span className="layer-chevron" onClick={event => { event.stopPropagation(); if (hasChildren) on.current.toggle(node.id); }} onPointerDown={event => event.stopPropagation()} aria-hidden>
      {hasChildren && <ChevronDown size={12} strokeWidth={2.5} />}
    </span>
    <Icon size={14} strokeWidth={1.5} className="layer-icon" aria-hidden />
    {renaming
      ? <Field className="field-inline layer-rename" aria-label="Name" defaultValue={node.name} autoFocus onFocus={event => event.currentTarget.select()}
          onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') { event.currentTarget.value = node.name; event.currentTarget.blur(); }
          }}
          onBlur={event => {
            on.current.rename(null);
            const name = event.currentTarget.value.trim();
            if (name && name !== node.name) void run({ name: 'renameNodes', args: { ids: [node.id], name } });
          }} />
      : <span className="layer-name" title={node.name} onDoubleClick={() => on.current.rename(node.id)}><span>{artboard ? boardLabel(node.name, project) : node.name}{twin && ` (${twin})`}</span></span>}
    {width && !renaming && <span className="project-width">{width}</span>}
    <span className="layer-actions" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      <IconButton tabIndex={-1} className={`layer-action${hidden ? ' is-set' : ''}`} icon={hidden ? EyeOff : Eye} label={hidden ? 'Show' : 'Hide'} aria-pressed={hidden} onClick={() => toggleHidden([node.id])} />
      <IconButton tabIndex={-1} className={`layer-action${locked ? ' is-set' : ''}`} icon={locked ? Lock : LockOpen} label={locked ? 'Unlock' : 'Lock'} aria-pressed={locked} onClick={() => toggleLocked([node.id])} />
    </span>
    {node.note && <Tooltip label="Has a note"><span className="note-mark layer-note" role="img" aria-label="Has a note"><StickyNote size={12} strokeWidth={1.5} aria-hidden /></span></Tooltip>}
    <span className="layer-trailing">
      {!!node.over?.length && <ResetRing tabIndex={-1} label="Reset changes" onPointerDown={event => event.stopPropagation()}
        onClick={event => { event.stopPropagation(); void run({ name: 'resetOverrides', args: { id: node.id } }); }} />}
      {status ? <Glyph state={status} size={16} label={actor} enter leaving={leaving} /> : touched && <span className="mark-dot" role="img" aria-label="Changed" />}
    </span>
  </div>;
});

export type RenameRequest = { id: string; consume: () => void };
export function Layers({ project, doc, rev, page, selection, turn, turns = liveTurns(turn), rename }: { project?: string; doc: Doc; rev: number; page: string; selection: string[]; turn: Turn | null; turns?: Turn[]; rename?: RenameRequest }) {
  const [expanded, setExpanded] = useState(() => {
    const roots = project && childMap(doc, rev).get(page);
    return new Set<string>(roots && roots.length === 1 ? [roots[0].id] : []);
  });
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewHeight, setViewHeight] = useState(600);
  const dragged = useRef(false);
  const cancelDrag = useRef<(() => void) | null>(null);
  const anchor = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // doc is patched in place (client/state.ts), so rev is what marks a change to it.
  const kids = useMemo(() => childMap(doc), [doc, rev]);
  const [query, setQuery] = useState('');
  // A token's uses (from the token editor) replace the name filter while they are for this document and page.
  const tokenFilter = useTokenFilter();
  const token = tokenFilter?.doc === doc && tokenFilter.page === page ? tokenFilter.token : null;
  useEffect(() => {
    if (!token) return;
    if (list.current) list.current.scrollTop = 0;
    setScrollTop(0);
  }, [token]);
  const filtered = !!token || !!query.trim();
  const found = useMemo(() => token ? tokenUses(doc, page, token, kids) : filterLayers(doc, page, query, kids), [doc, page, query, kids, token]);
  const matches = useMemo(() => new Set(found.matches), [found]);
  const tree = useMemo(() => flattenLayers(doc, page, expanded, kids), [doc, page, expanded, kids]);
  // While filtering, rows are the matches under their ancestors; the tree's own expansion is left as it was.
  const rows = filtered ? found.rows : tree;
  const virtual = rows.length > VIRTUAL_THRESHOLD;
  const start = virtual ? Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN) : 0;
  const end = virtual ? Math.min(rows.length, Math.ceil((scrollTop + viewHeight) / ROW_HEIGHT) + OVERSCAN) : rows.length;
  const visible = virtual ? rows.slice(start, end) : rows;
  const selectionKey = selection.join('\0');
  const selectionSet = useMemo(() => new Set(selection), [selectionKey]);
  const anySelected = visible.some(row => selectionSet.has(row.node.id));
  const own = useDots(turn), rawTouched = turns.length > 1 ? Object.assign({}, ...turns.map(({ touched }) => touched), own) as Turn['touched'] : own;
  const touchedKey = Object.keys(rawTouched).filter(id => rawTouched[id]).join('\0');
  const touched = useMemo(() => rawTouched, [touchedKey]);
  // What a call names glows at least 600 ms (stepMarks), on the row that is open to show it, as the dots do.
  const calls = useTurnMarks(turns, 'targets');
  const shownKey = calls.shown.join('\0');
  const named = useMemo(() => Object.fromEntries(calls.shown.map(id => [id, '*' as const])), [shownKey]);
  const glows = useMemo(() => shownKey ? dotRows(doc, page, named, expanded, kids) : new Set<string>(), [doc, rev, page, shownKey, named, expanded, kids]);
  const dots = useMemo(() => touchedKey ? dotRows(doc, page, touched, expanded, kids) : new Set<string>(), [doc, rev, page, touchedKey, touched, expanded, kids]);

  useEffect(() => {
    const el = list.current;
    if (!virtual || !el) return;
    if (el.clientHeight) setViewHeight(el.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => { if (entry.contentRect.height) setViewHeight(entry.contentRect.height); });
    observer.observe(el);
    return () => observer.disconnect();
  }, [virtual]);

  // Selecting on the canvas reveals the row: expand every ancestor.
  useEffect(() => {
    const open = new Set(expanded);
    for (const id of selection) for (let node = doc.nodes[doc.nodes[id]?.parent]; node; node = doc.nodes[node.parent]) open.add(node.id);
    if (open.size !== expanded.size) setExpanded(open);
  }, [selection.join()]);
  useEffect(() => {
    if (!selection.length && !renaming) return;
    if (virtual && list.current) {
      const idx = rows.findIndex(row => renaming ? row.node.id === renaming : selectionSet.has(row.node.id));
      if (idx < 0) return;
      const top = idx * ROW_HEIGHT, height = list.current.clientHeight || viewHeight;
      if (top < list.current.scrollTop) { list.current.scrollTop = top; setScrollTop(top); }
      else if (top + ROW_HEIGHT > list.current.scrollTop + height) { const next = top + ROW_HEIGHT - height; list.current.scrollTop = next; setScrollTop(next); }
      return;
    }
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selection.join(), virtual, renaming, renaming ? rows : null]);
  useEffect(() => {
    if (!rename) return;
    const open = new Set(expanded);
    for (let node = doc.nodes[doc.nodes[rename.id]?.parent]; node; node = doc.nodes[node.parent]) open.add(node.id);
    if (open.size !== expanded.size) setExpanded(open);
    setRenaming(rename.id);
    rename.consume();
  }, [rename]);
  useEffect(() => {
    const collapse = () => setExpanded(new Set());
    window.addEventListener('chort:collapse-layers', collapse);
    return () => window.removeEventListener('chort:collapse-layers', collapse);
  }, []);

  useEffect(() => () => cancelDrag.current?.(), []);

  const toggle = (id: string) => { if (filtered) return; const next = new Set(expanded); if (!next.delete(id)) next.add(id); setExpanded(next); };

  function down(event: React.PointerEvent, id: string) {
    if (event.button !== 0 || renaming || filtered) return; // filtered rows are not siblings, so no drag reorder
    cancelDrag.current?.();
    const originFile = getUi().active;
    const originPage = page;
    const ids = selectionSet.has(id) ? selection : [id];
    const startY = event.clientY;
    let target: Drop | null = null, dragging = false;
    dragged.current = false;
    const move = (e: PointerEvent) => {
      if (!dragging && Math.abs(e.clientY - startY) < 4) return;
      dragging = dragged.current = true;
      const row = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-row]');
      if (!row) { target = null; setDrop(null); return; }
      const box = row.getBoundingClientRect();
      target = dropTarget(doc, rows, Number(row.dataset.row), (e.clientY - box.top) / box.height, ids);
      setDrop(target);
    };
    const stop = () => {
      if (cancelDrag.current === cancel) cancelDrag.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      setDrop(null);
    };
    const up = () => {
      stop();
      if (dragging && target && originFile && getUi().active === originFile && pageOf(originFile) === originPage) {
        void run({ name: 'moveNodes', args: { ids: inLayerOrder(doc, originPage, ids), parent: target.parent, before: target.before } });
      }
    };
    const cancel = () => { target = null; dragging = false; stop(); };
    cancelDrag.current = cancel;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  }

  function key(event: React.KeyboardEvent, index: number) {
    const row = rows[index];
    const focus = (at: number) => {
      const target = list.current?.querySelector(`[data-row="${at}"]`) as HTMLElement | null;
      if (target) { target.focus(); return; }
      if (virtual && list.current) {
        const next = Math.max(0, at * ROW_HEIGHT - ROW_HEIGHT * 2);
        list.current.scrollTop = next;
        setScrollTop(next);
        requestAnimationFrame(() => (list.current?.querySelector(`[data-row="${at}"]`) as HTMLElement | null)?.focus());
      }
    };
    if (event.key === 'ArrowDown') focus(Math.min(rows.length - 1, index + 1));
    else if (event.key === 'ArrowUp') focus(Math.max(0, index - 1));
    else if (event.key === 'ArrowRight' && row.hasChildren && !row.expanded) toggle(row.node.id);
    else if (event.key === 'Home') focus(0);
    else if (event.key === 'End') focus(rows.length - 1);
    else if (event.key === 'ArrowLeft' && row.expanded) toggle(row.node.id);
    else if (event.key === 'ArrowLeft') { const parent = rows.findIndex(item => item.node.id === row.node.parent); if (parent < 0) return; focus(parent); }
    else if (event.key === 'Enter' || event.key === ' ') select([row.node.id]);
    else if (event.key === 'F2') setRenaming(row.node.id);
    else if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) { select(selectionSet.has(row.node.id) ? selection : [row.node.id]); setMenu((event.currentTarget as HTMLElement).getBoundingClientRect()); }
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  // Rows call through this ref so their handlers see the latest selection and rows without breaking memo.
  const actions = useRef<Actions>(null!);
  actions.current = {
    down, key, toggle, rename: setRenaming,
    menu: (event, id, selected) => {
      event.preventDefault();
      if (!selected) select([id]);
      setMenu(new DOMRect(event.clientX, event.clientY, 0, 0));
    },
    click: (event, id, selected) => {
      if (dragged.current) { dragged.current = false; return; }
      if (event.shiftKey) { select(layerRange(rows, anchor.current ?? selection.at(-1) ?? null, id)); return; }
      anchor.current = id;
      if (MAC ? event.metaKey : event.ctrlKey) select(selected ? selection.filter(item => item !== id) : [...selection, id]);
      else select([id]);
    },
  };

  const filter = (value: string) => {
    setQuery(value);
    if (list.current) list.current.scrollTop = 0;
    setScrollTop(0);
  };
  // Enter: the first match, or the one after the selected match.
  const revealMatch = () => {
    const at = found.matches.indexOf(selection.at(-1) ?? '');
    const id = found.matches[(at + 1) % found.matches.length];
    select([id]);
    reveal(id);
  };

  // Boards that would read the same get a number, in page order.
  const twins = useMemo(() => {
    const seen = new Map<string, number>(), numbers = new Map<string, number>();
    for (const node of childrenOf(doc, page)) {
      const label = boardLabel(node.name, project), n = (seen.get(label) ?? 0) + 1;
      seen.set(label, n);
      if (n > 1) numbers.set(node.id, n);
    }
    return numbers;
  }, [doc, rev, page, project]);

  return <>
  <LayerFilter value={query} count={found.matches.length} onChange={filter} onReveal={revealMatch}
    onFocusResults={() => list.current?.querySelector<HTMLElement>('[data-row]')?.focus()}
    token={token ? { name: token, short: token.slice(tokenPrefix(doc, token).length), lead: <TokenPreview type={tokenType(doc, token)} value={doc.tokens[token] ?? ''} tokens={doc.tokens} />, onClear: () => setTokenFilter(null) } : undefined} />
  <div ref={list} className={`layers${filtered ? ' is-filtered' : ''}`} role="tree" aria-label="Layers"
    onScroll={virtual ? event => setScrollTop(event.currentTarget.scrollTop) : undefined}>
    {filtered && !rows.length && <LayerFilterEmpty query={token ?? query} />}
    {virtual && start > 0 && <div style={{ height: start * ROW_HEIGHT }} aria-hidden />}
    {visible.map((row, offset) => {
      const index = start + offset;
      const { node } = row;
      const writing = glows.has(node.id) ? touchedWithin(doc, named, [node.id]) : [];
      const caller = calls.by.get(writing.find(id => !calls.leaving.includes(id)) ?? writing[0]);
      const indicator = drop && drop.index === index && !drop.inside ? ' drop-before' : drop && drop.index === index + 1 && !drop.inside && !(rows[index + 1]) ? ' drop-after' : '';
      const selected = selectionSet.has(node.id);
      // Tab must always enter the tree: when no rendered row is selected the first rendered one takes the stop.
      const focusable = selected || (!anySelected && offset === 0);
      return <Row key={node.id} project={project} twin={twins.get(node.id)} doc={doc} rev={rev} node={node} index={index} depth={row.depth} hasChildren={row.hasChildren} expanded={row.expanded}
        selected={selected} focusable={focusable} status={caller?.status} leaving={writing.every(id => calls.leaving.includes(id))} actor={caller?.actor.name}
        touched={dots.has(node.id)} drop={`${drop?.inside && drop.parent === node.id ? ' drop-inside' : ''}${indicator}`} renaming={renaming === node.id} match={filtered && matches.has(node.id)} on={actions} />;
    })}
    {virtual && end < rows.length && <div style={{ height: (rows.length - end) * ROW_HEIGHT }} aria-hidden />}
    {menu && selection.length > 0 && <NodeMenu anchor={menu} ids={selection} onClose={() => setMenu(null)} />}
  </div>
  </>;
}
