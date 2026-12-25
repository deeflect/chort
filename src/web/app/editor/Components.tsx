// Components in the editor (boards 31-35, 37-39): menu items and actions, the inspector's Component / Instance sections,
// the canvas chip, the dock's insert popover and the message pill. Rules and wording: components.ts.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, Component, Diamond, Minus, RotateCcw, SquareDashed, Unlink, X } from 'lucide-react';
import { BUILT_IN_STATES, mainAt, mainOf, stateCount, stateName, statesOf } from '../../../shared/states.ts';
import type { Doc, Node } from '../../../shared/types.ts';
import { client } from '../store.ts';
import { Button, Field, IconButton, ItemRow, Keycap, ResetRing, SearchField, SelectTrigger } from '../ui/controls.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { Popover } from '../ui/Popover.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { canCreate, changesOf, componentIndex, componentList, instanceOf, instancesOf, overKeys, placement, stateLabel, type Change } from './components.ts';
import { icon } from './Layers.tsx';
import { childrenOf, pageOfNode, type Camera, type Rect } from './logic.ts';
import { Section } from './right/styles/Section.tsx';
import type { Ctx } from './right/styles/context.ts';
import { getCamera } from './camera.ts';
import { editLayers } from './editLayers.ts';
import { closeMessage, editingIn, editState, fail, getEditing, pageOf, reveal, run, select, setPage, useMessage } from './state.ts';
import { Properties, PropertyDefinition, propertyLayers } from './ComponentProperties.tsx';
import { leaveFade } from '../ui/motion.ts';
import './components.css';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const mod = MAC ? '⌘' : 'Ctrl ';
const current = () => client.documents.get(client.current ?? '')?.doc;
const currentRevision = (doc: Doc) => {
  const opened = client.documents.get(client.current ?? '');
  return opened?.doc === doc ? opened.rev : undefined;
};

// Show these nodes: switch to their page, select, pan the first into view.
function show(ids: string[]) {
  const doc = current(), file = client.current;
  const live = doc ? ids.filter(id => doc.nodes[id]) : [];
  if (!doc || !file || !live.length) return;
  const page = pageOfNode(doc, live[0]);
  if (page && page !== pageOf(file)) setPage(page);
  select(live);
  reveal(live[0]);
}

export const createComponent = (ids: string[]) => { const doc = current(); if (doc && canCreate(doc, ids)) void run({ name: 'createComponent', args: { id: ids[0] } }); };
export function detach(ids: string[]) {
  const doc = current();
  const roots = doc ? [...new Set(ids.flatMap(id => instanceOf(doc, id)?.id ?? []))] : [];
  if (roots.length) void run({ name: 'detachInstance', args: { ids: roots } });
}
export const goToMain = (id: string) => { const doc = current(), root = doc && instanceOf(doc, id); if (root) show([root.source!]); };
export const selectInstances = (main: string) => { const doc = current(); if (doc) show(instancesOf(doc, main)); };

const widthOf = (id: string) => (client.mirror.renderer.element(id) as HTMLElement | null)?.offsetWidth ?? 0;

// A new instance and its selection: into `parent` (appended), placed by `placement` beside the main or, on the page, centred on `at`.
async function insert(doc: Doc, main: string, parent: string, at?: { x: number; y: number }) {
  const el = client.mirror.renderer.element(main) as HTMLElement | null;
  const set = placement(doc, main, parent, widthOf(main), at && { x: Math.round(at.x - (el?.offsetWidth ?? 0) / 2), y: Math.round(at.y - (el?.offsetHeight ?? 0) / 2) });
  const ids = await run({ name: 'insertInstance', args: { component: main, parent, ...(set ? { styles: { set } } : {}) } });
  if (ids?.length) show([ids[0]]);
}
// Main menu: the instance goes in as the main's next sibling, placed by `placement`.
async function createInstance(main: string) {
  const doc = current();
  if (!doc) return;
  const node = doc.nodes[main], set = placement(doc, main, node.parent, widthOf(main));
  const next = childrenOf(doc, node.parent).find(sibling => sibling.order > node.order);
  const ids = await run({ name: 'insertInstance', args: { component: main, parent: node.parent, ...(next ? { before: next.id } : {}), ...(set ? { styles: { set } } : {}) } });
  if (ids?.length) show([ids[0]]);
}

// The component group of the layer and canvas menus (board 32), with its separator; empty for a multi-selection of plain layers.
export function componentItems(doc: Doc | undefined, ids: string[]): (MenuItem | 'separator')[] {
  if (!doc) return [];
  const node = ids.length === 1 ? doc.nodes[ids[0]] : undefined;
  if (node?.component) {
    const count = componentIndex(doc, currentRevision(doc)).counts.get(node.id) ?? 0;
    return [
      { label: 'Create instance', icon: Diamond, onSelect: () => void createInstance(node.id) },
      { label: 'Select instances', icon: SquareDashed, trailing: <span className="mono">{count}</span>, disabled: !count, onSelect: () => selectInstances(node.id) },
      'separator',
    ];
  }
  const root = node && instanceOf(doc, node.id);
  if (root) return [
    { label: 'Go to main', icon: ArrowUpRight, onSelect: () => goToMain(root.id) },
    { label: 'Detach instance', icon: Unlink, keycap: `⌥${mod}B`, onSelect: () => detach([root.id]) },
    { label: 'Reset all changes', icon: RotateCcw, disabled: !changesOf(doc, root.id).length, onSelect: () => void run({ name: 'resetOverrides', args: { id: root.id, deep: true } }) },
    'separator',
  ];
  if (ids.some(id => instanceOf(doc, id))) return [{ label: 'Detach instance', icon: Unlink, keycap: `⌥${mod}B`, onSelect: () => detach(ids) }, 'separator'];
  return [{ label: 'Create component', icon: Component, keycap: `⌥${mod}K`, disabled: !canCreate(doc, ids), onSelect: () => createComponent(ids) }, 'separator'];
}

// Inspector, under the header: Component for a main (board 32), Instance for a node in an instance (boards 33, 38), States on a main and its layers (board 36).
export function ComponentSection({ doc, nodes, single }: Ctx) {
  const rev = currentRevision(doc);
  const owner = single && mainAt(doc.nodes, single.id);
  const root = single && !owner && !single.component ? instanceOf(doc, single.id) : null;
  const rootId = root?.id;
  const changes = useMemo(() => rootId ? changesOf(doc, rootId) : [], [doc, rev, rootId]);
  const properties = useMemo(() => single && (single.component || single.id === root?.id) ? propertyLayers(doc, single) : [], [doc, rev, single, root]);
  if (!single) {
    const main = nodes.length > 1 ? mainOf(doc.nodes, nodes[0]) : undefined;
    return main && nodes.every(node => mainOf(doc.nodes, node) === main) && statesOf(doc.nodes, main.id).length ? <Section title="Instance"><StateSelect doc={doc} roots={nodes} /></Section> : null;
  }
  if (owner && !single.component) return <><PropertyDefinition key={single.id} doc={doc} main={owner} node={single} /><StatesSection key={owner.id} doc={doc} main={owner} /></>;
  if (single.component) {
    const count = componentIndex(doc, rev).counts.get(single.id) ?? 0;
    const go = (last: boolean) => {
      const instances = instancesOf(doc, single.id);
      const id = last ? instances.at(-1) : instances[0];
      if (id) show([id]);
    };
    return <><Properties key={single.id} doc={doc} root={single} rows={properties} /><Section title="Component">
      <div className="comp-row">
        <div className="comp-field"><Diamond size={14} strokeWidth={1.5} aria-hidden /><span className="comp-field-name">Instances</span><span className="mono">{count}</span></div>
        <Tooltip label="Previous instance"><IconButton icon={ChevronLeft} label="Previous instance" disabled={!count} onClick={() => go(true)} /></Tooltip>
        <Tooltip label="Next instance"><IconButton icon={ChevronRight} label="Next instance" disabled={!count} onClick={() => go(false)} /></Tooltip>
      </div>
    </Section><StatesSection key={single.id} doc={doc} main={single} /></>;
  }
  if (!root) return null;
  const actions = <div className="comp-actions">
    <Button icon={RotateCcw} disabled={!changes.length} onClick={() => void editLayers({ name: 'resetOverrides', args: { id: root.id, deep: true } })}>Reset all</Button>
    <Button icon={Unlink} onClick={() => detach([root.id])}>Detach</Button>
  </div>;
  const exposed = properties.filter(({ source }) => source.propertyName);
  if (exposed.length) {
    const other = changes.filter(change => !exposed.some(({ node }) => node.id === change.id && change.keys.every(key => node.type === 'text' ? key === '@text' : key === '@svg' || key === 'display')));
    return <><Properties key={single.id} doc={doc} root={root} rows={properties} go={() => goToMain(root.id)} />
      {!!statesOf(doc.nodes, root.source!).length && <Section title="States"><StateSelect doc={doc} roots={[root]} /></Section>}
      <Section title="Instance">{actions}{!!other.length && <InstanceChanges doc={doc} changes={other} />}</Section></>;
  }
  return <Section title="Instance">
    <div className="comp-row">
      <div className="comp-field"><Component size={14} strokeWidth={1.5} aria-hidden /><span className="comp-field-name">{doc.nodes[root.source!].name}</span></div>
      <Tooltip label="Go to main"><IconButton icon={ArrowUpRight} label="Go to main" onClick={() => goToMain(root.id)} /></Tooltip>
    </div>
    {mainOf(doc.nodes, single) && <StateSelect doc={doc} roots={[single]} />}
    {actions}
    {changes.length > 0 && <InstanceChanges doc={doc} changes={changes} />}
  </Section>;
}

const InstanceChanges = memo(function InstanceChanges({ doc, changes }: { doc: Doc; changes: Change[] }) {
  return <div className="comp-changes" role="list" aria-label="Changes">
    <div className="comp-changes-head"><span>Changes</span><span className="mono">{changes.length}</span></div>
    {changes.map(change => {
      const Icon = icon(doc, doc.nodes[change.id]);
      return <div key={`${change.id}:${change.label}`} className="comp-change" role="listitem">
        <Icon size={14} strokeWidth={1.5} className="comp-change-icon" aria-hidden />
        <span className="comp-change-name">{change.name}</span>
        <span className="mono comp-change-key">{change.label}</span>
        <Tooltip label="Reset"><IconButton icon={RotateCcw} size={14} label={`Reset ${change.label} on ${change.name}`} onClick={() => void editLayers({ name: 'resetOverrides', args: { id: change.id, keys: change.keys } })} /></Tooltip>
      </div>;
    })}
  </div>;
});

// States of a main (board 36): Default, then its states with their change counts. A row is the state the inspector edits and the canvas shows.
function StatesSection({ doc, main }: { doc: Doc; main: Node }) {
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const editing = getEditing();
  const current = editing?.main === main.id ? editing.state : null;
  const names = statesOf(doc.nodes, main.id), free = BUILT_IN_STATES.filter(name => !names.includes(name));
  const add = (name: string) => void editLayers({ name: 'editStates', args: { id: main.id, add: [name] } });
  const commit = () => {
    const name = draft?.trim() ?? '';
    if (!name) return setDraft(null);
    if (!stateName(name)) return fail('State names are lowercase letters, digits and dashes, start with a letter, at most 32 characters, and not "default"');
    if (names.includes(name)) return fail(`${stateLabel(name)} is already a state`);
    setDraft(null);
    add(name);
  };
  return <Section title="States" addLabel="Add state" onAdd={setMenu}>
    <div className="comp-states">
      {[null, ...names].map(name => <div key={name ?? ''} className="comp-state">
        <ItemRow label={stateLabel(name)} className={name === current ? 'is-selected' : ''} aria-pressed={name === current}
          trailing={name && <span className="mono">{stateCount(doc.nodes, main.id, name) || ''}</span>} onClick={() => editState(name ? { main: main.id, state: name } : null)} />
        {name && <Tooltip label="Remove"><IconButton icon={Minus} size={14} label={`Remove ${stateLabel(name)}`} className="comp-state-remove"
          onClick={() => void editLayers({ name: 'editStates', args: { id: main.id, remove: [name] } })} /></Tooltip>}
      </div>)}
      {draft !== null && <Field className="field-row" autoFocus aria-label="State name" placeholder="Name" value={draft} onChange={event => setDraft(event.currentTarget.value)}
        onBlur={() => { if (!draft.trim()) setDraft(null); }}
        onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') commit(); if (event.key === 'Escape') setDraft(null); }} />}
    </div>
    {menu && <Menu anchor={menu} align="end" label="Add state" onClose={() => setMenu(null)}
      items={[...free.map(name => ({ label: stateLabel(name), onSelect: () => add(name) })), ...(free.length ? ['separator' as const] : []), { label: 'Custom…', onSelect: () => setDraft('') }]} />}
  </Section>;
}

// The state instance roots of one main are shown in (board 36); hidden while the main has none.
function StateSelect({ doc, roots }: { doc: Doc; roots: Node[] }) {
  const names = statesOf(doc.nodes, mainOf(doc.nodes, roots[0])!.id);
  if (!names.length) return null;
  const picked = new Set(roots.map(root => root.state ?? null)), one = picked.size === 1 ? [...picked][0] : undefined;
  return <div className="comp-row">
    <span className="comp-label">State</span>
    <SelectTrigger label="State" className="comp-state-select" value={one === undefined ? 'Mixed' : stateLabel(one)}
      items={() => [null, ...names].map(name => ({ label: stateLabel(name), checked: name === one, onSelect: () => void editLayers({ name: 'pickState', args: { ids: roots.map(root => root.id), state: name } }) }))} />
  </div>;
}

// Override ring for an inspector field (board 33): resets the field's keys on this node to the main's.
// While a state is edited it marks the field's properties in that state instead, and removes them from it.
export function overRing(node: Node | null, property: string) {
  const state = node && editingIn([node.id]);
  if (node && state) {
    const keys = (Object.hasOwn(node.states ?? {}, state) ? node.states![state] : []).map(([name]) => name).filter(name => name.startsWith(property));
    return keys.length ? <ResetRing label="Reset to default" onClick={() => void editLayers({ name: 'setStyles', args: { ids: [node.id], remove: keys, state } })} /> : null;
  }
  const keys = overKeys(node, property);
  return node && keys.length ? <ResetRing label="Reset to main" onClick={() => void editLayers({ name: 'resetOverrides', args: { id: node.id, keys } })} /> : null;
}

// Canvas chip (board 31) above the selected or hovered main or instance. Rects are read once per target and doc change and
// kept in canvas space, so following the camera costs no layout reads.
export function ComponentChips({ doc, rev, ids, screen, camera }: { doc: Doc; rev: number | undefined; ids: (string | null)[]; screen: (id: string) => Rect | null; camera: Camera }) {
  const targets = [...new Set(ids.flatMap(id => {
    const node = id ? doc.nodes[id] : undefined, target = node?.component ? node : node && instanceOf(doc, node.id);
    return target && !doc.pages[target.parent] ? [target.id] : []; // a board has its own label
  }))];
  const placed = useMemo(() => {
    const cam = getCamera();
    return cam ? targets.flatMap(id => { const rect = screen(id); return rect ? [{ id, x: (rect.x - cam.x) / cam.zoom, y: (rect.y - cam.y) / cam.zoom }] : []; }) : [];
  }, [targets.join(), doc, rev]);
  const editing = getEditing();
  return <>{placed.map(({ id, x, y }) => {
    const node = doc.nodes[id];
    if (!node) return null;
    const main = node.component ? node : doc.nodes[node.source!];
    return <div key={id} className="comp-chip" aria-hidden style={{ left: 0, top: 0, translate: `${x * camera.zoom + camera.x}px ${y * camera.zoom + camera.y}px` }}>
      {node.component ? <Component size={12} strokeWidth={1.5} /> : <Diamond size={12} strokeWidth={1.5} />}
      <span className="comp-chip-name">{main.name}{node.component && editing?.main === id ? ` · ${stateLabel(editing.state)}` : ''}</span>
      {node.component && <span className="mono">{componentIndex(doc, rev).counts.get(id) ?? 0}</span>}
    </div>;
  })}</>;
}

// A row's thumbnail: a copy of the main as it is when the popover opens, scaled to fit; the icon when it is not rendered.
function Thumb({ main }: { main: string }) {
  const [copy] = useState(() => {
    const el = client.mirror.renderer.element(main);
    if (!el?.offsetWidth || !el.offsetHeight) return null;
    const copy = el.cloneNode(true) as HTMLElement;
    for (const node of [copy, ...copy.querySelectorAll('[id]')]) node.removeAttribute('id');
    // The copy leaves the board's shadow tree: hide the app's own variables, then carry the tokens and inherited text styles the main resolved there.
    const computed = getComputedStyle(el);
    for (const name of getComputedStyle(document.body)) if (name.startsWith('--')) copy.style.setProperty(name, 'initial');
    for (const name of computed) if (name.startsWith('--')) copy.style.setProperty(name, computed.getPropertyValue(name));
    for (const name of ['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align']) copy.style.setProperty(name, computed.getPropertyValue(name));
    Object.assign(copy.style, { position: 'absolute', left: '50%', top: '50%', margin: '0', width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px`, pointerEvents: 'none' });
    return copy;
  });
  return <span className="comp-thumb" aria-hidden ref={box => {
    if (!box || !copy || copy.parentNode === box) return;
    const scale = Math.min(box.clientWidth / Number.parseFloat(copy.style.width), box.clientHeight / Number.parseFloat(copy.style.height));
    copy.style.transform = `translate(-50%, -50%) scale(${scale})`;
    box.append(copy);
  }}>{!copy && <Component size={14} strokeWidth={1.5} />}</span>;
}

// A result row: the row inserts; Go to main covers the count on hover and focus, as a state's remove does.
const ComponentChoice = memo(function ComponentChoice({ id, name, count, active, choose, go, point }: { id: string; name: string; count: number; active: boolean; choose: (id: string) => void; go: (id: string) => void; point: (id: string) => void }) {
  return <div className="comp-choice" id={`comp-choice-${id}`} role="row" aria-selected={active} onPointerMove={() => point(id)}>
    <div role="gridcell" className="comp-choice-insert">
      <ItemRow tabIndex={active ? 0 : -1} className={active ? 'is-selected' : ''} label={name} onClick={() => choose(id)} lead={<Thumb main={id} />} trailing={<span className="mono">{count}</span>} />
    </div>
    <div role="gridcell" className="comp-choice-main">
      <Tooltip label="Go to main"><IconButton icon={ArrowUpRight} label={`Go to main of ${name}`} tabIndex={active ? 0 : -1} className="comp-choice-go" onClick={() => go(id)} /></Tooltip>
    </div>
  </div>;
});

// Dock button and insert popover (board 34). ⇧I toggles it (the canvas sends chort:components).
export const ComponentsButton = memo(function ComponentsButton({ doc, rev, selected, center }: { doc: Doc | null; rev: number | undefined; selected: string | null; center: () => { x: number; y: number } }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string | null>(null); // the arrow-key or pointer result; the first while null or filtered out
  useEffect(() => {
    const toggle = () => setAnchor(open => open ? null : document.querySelector('.dock')?.getBoundingClientRect() ?? null);
    window.addEventListener('chort:components', toggle);
    return () => window.removeEventListener('chort:components', toggle);
  }, []);
  const close = useCallback(() => { setAnchor(null); setQuery(''); setPicked(null); }, []);
  const index = doc && anchor ? componentIndex(doc, rev) : null;
  const rows = useMemo(() => index ? componentList(index, query) : [], [index, query]);
  const choose = useCallback((main: string) => {
    if (!doc) return;
    close();
    const target = selected ? doc.nodes[selected] : undefined;
    const into = target?.type === 'frame' && !instanceOf(doc, target.id) && target.id !== main ? target.id : null;
    const page = client.current ? pageOf(client.current) : null;
    if (into) void insert(doc, main, into);
    else if (page) {
      const cam = getCamera(), at = center();
      void insert(doc, main, page, cam ? { x: (at.x - cam.x) / cam.zoom, y: (at.y - cam.y) / cam.zoom } : { x: 0, y: 0 });
    }
  }, [doc, selected, center, close]);
  const go = useCallback((main: string) => { close(); show([main]); }, [close]);
  const at = Math.max(0, rows.findIndex(row => row.id === picked));
  const activeId = rows[at] && `comp-choice-${rows[at].id}`;
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId, query]);
  return <>
    <Tooltip label="Components" keys="⇧I">
      <IconButton icon={Component} label="Components" pressed={!!anchor} className="dock-button" aria-haspopup="dialog" aria-expanded={!!anchor}
        onClick={event => anchor ? close() : setAnchor(event.currentTarget.closest('.dock')!.getBoundingClientRect())} />
    </Tooltip>
    {anchor && <Popover anchor={anchor} label="Components" className="comp-pop" onClose={close}>
      {index?.rows.length ? <>
        <SearchField className="field-row comp-search" placeholder="Search" aria-label="Search components" value={query} onChange={value => { setQuery(value); setPicked(null); }}
          role="combobox" aria-haspopup="grid" aria-expanded aria-controls="comp-list" aria-activedescendant={activeId}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape' && !query) return close();
            if (event.key === 'Enter') { event.preventDefault(); if (rows[at]) choose(rows[at].id); return; }
            const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
            if (!step || !rows.length) return;
            event.preventDefault();
            setPicked(rows[(at + step + rows.length) % rows.length].id);
          }} />
        <div id="comp-list" className="comp-list" role="grid" aria-label="Components">
          {rows.map((row, index) => <ComponentChoice key={row.id} {...row} active={index === at} choose={choose} go={go} point={setPicked} />)}
        </div>
        {!rows.length && <span className="comp-none" role="status">No matches</span>}
      </> : <div className="comp-empty">
        <Component size={14} strokeWidth={1.5} aria-hidden />
        <span>No components</span>
        <ItemRow className="comp-create" label="Create component" trailing={<Keycap>{`⌥${mod}K`}</Keycap>} disabled={!doc || !selected || !canCreate(doc, [selected])}
          onClick={() => { if (selected) createComponent([selected]); }} />
      </div>}
    </Popover>}
  </>;
});

// Top-centre message for the person's own op (board 35); stays until closed, replaced, or the person's next operation or undo.
export function MessagePill() {
  const message = useMessage();
  return <div className="comp-message-slot" role="status" aria-live="polite">
    {message && <div ref={leaveFade} className="comp-message">
      <span className="comp-message-text" title={message.text}>{message.text}</span>
      {message.ids.length > 0 && <Button className="comp-message-action" onClick={() => show(message.ids)}>Show</Button>}
      {message.undo !== false && <Button className="comp-message-action" onClick={() => { client.undo(message.file); closeMessage(); }}>Undo</Button>}
      <IconButton icon={X} label="Close" className="dock-button" onClick={closeMessage} />
    </div>}
  </div>;
}
