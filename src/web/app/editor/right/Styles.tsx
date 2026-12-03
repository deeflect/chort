import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Doc, Node } from '../../../../shared/types.ts';
import { blank, byState, sections, TAIL, unclaimed, type Facts, type SectionId } from '../../../inspect/model.ts';
import { colourKey, markupColours } from '../../../inspect/palette.ts';
import { client } from '../../store.ts';
import { Agents, useInfo } from '../../ui/Agents.tsx';
import { PlainButton } from '../../ui/controls.tsx';
import { runsIn } from '../../../inspect/richtext.ts';
import { readRuns } from '../richdom.ts';
import { useDots } from '../live.ts';
import { getCamera } from '../camera.ts';
import { useEditor, useTextEdit, type TextEdit } from '../state.ts';
import type { Ctx } from './styles/context.ts';
import { NoteField } from './Notes.tsx';
import { Presets } from './Presets.tsx';
import { Colours } from './styles/Colours.tsx';
import { Css, Export } from './styles/Css.tsx';
import { Page, Tokens } from './styles/Document.tsx';
import { Align, Header } from './styles/Header.tsx';
import { Appearance } from './styles/Appearance.tsx';
import { Flex, Layout } from './styles/Layout.tsx';
import { Image } from './styles/Media.tsx';
import { Text } from './styles/Text.tsx';
import { toBox } from './styles/logic.ts';
import { Effects } from './styles/Effects.tsx';
import { Background, Fill } from './styles/Fill.tsx';
import { Border, Outline, Stroke, Underline } from './styles/Lines.tsx';
import { Mask } from './styles/Mask.tsx';
import { Position } from './styles/Position.tsx';
import { ComponentSection } from '../Components.tsx';
import { LayoutGrid } from './styles/LayoutGrid.tsx';
import { shownStyles } from '../components.ts';

// Computed values read() prefers over authored ones. left/top and letter-spacing stay authored on purpose.
const COMPUTED = ['opacity', 'font-family', 'font-weight', 'font-size', 'line-height', 'background-color', 'color', 'border', 'stroke', 'fill', 'border-radius', 'gap', 'padding',
  'flex-direction', 'justify-content', 'align-items', 'overflow', 'position', 'mix-blend-mode', 'text-align', 'object-fit', 'margin-left', 'margin-top', 'border-left-width', 'border-top-width', 'border-right-width', 'border-bottom-width'];

// Measured facts for the selection: computed styles, sizes, and boxes in canvas px (screen rect / zoom).
function measure(doc: Doc, nodes: Node[], zoom: number, touched: Facts['touched']): Facts {
  const renderer = client.mirror.renderer;
  const parent = nodes.length ? doc.nodes[nodes[0].parent] : undefined;
  const facts: Facts = { boxes: {}, computed: {}, touched, parent, parentBox: null };
  for (const node of [...nodes, ...(parent ? [parent] : [])]) {
    const el = renderer.element(node.id);
    if (!el?.isConnected) { facts.boxes![node.id] = null; continue; }
    const style = getComputedStyle(el);
    facts.computed![node.id] = Object.fromEntries([...COMPUTED.map(property => [property, style.getPropertyValue(property)]),
      ['width', `${el.offsetWidth}px`], ['height', `${el.offsetHeight}px`]]);
    facts.boxes![node.id] = toBox(el.getBoundingClientRect(), zoom);
  }
  if (parent) facts.parentBox = facts.boxes![parent.id] ?? null;
  // What left/top/right/bottom of the first node resolve against: its offset parent's padding box, which is often not the parent.
  const block = nodes.length ? renderer.element(nodes[0].id)?.offsetParent as HTMLElement | null : null;
  if (block) { const box = toBox(block.getBoundingClientRect(), zoom); facts.block = { x: box.x + block.clientLeft, y: box.y + block.clientTop, width: block.clientWidth, height: block.clientHeight }; }
  return facts;
}

// Range mode: one virtual node per run inside the edited range (node styles overlaid with the run's), computed facts from the run's element.
function rangeOf(node: Node, edit: TextEdit, facts: Facts): Ctx['range'] {
  const el = client.mirror.renderer.element(node.id);
  if (!el || edit.start === edit.end) return undefined;
  const { runs, els } = readRuns(el);
  const inside = new Set(runsIn(runs, edit.start, edit.end));
  const range: NonNullable<Ctx['range']> = { nodes: [], facts: { ...facts, computed: { ...facts.computed }, touched: { ...facts.touched } }, count: edit.end - edit.start };
  runs.forEach((run, index) => {
    if (!inside.has(run)) return;
    const id = `${node.id}:${index}`, style = getComputedStyle(els[index]);
    range.nodes.push({ ...node, id, styles: [...node.styles, ...Object.entries(run.style)] });
    range.facts.computed![id] = Object.fromEntries(COMPUTED.map(property => [property, style.getPropertyValue(property)]));
    if (facts.touched?.[node.id]) range.facts.touched![id] = facts.touched[node.id];
  });
  return range;
}

const PAINT_PROP = /^(?:background(?:-color|-image)?|color|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|-webkit-text-stroke(?:-color)?|fill|stroke|box-shadow|text-shadow)$/;
const COLOUR_TOKEN = /url\([^)]*\)|#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|color)\([^()]*\)|var\(--[\w-]+\)/gi;
// Empty sections a node rarely needs fold under one quiet More row (still one click away); a text node keeps only its Fill (text colour) in view.
const SECONDARY = ['background', 'stroke', 'outline', 'inner', 'filters', 'mask', 'grid'];
const folded = (node: Node, id: string) => SECONDARY.includes(id) || node.type === 'text' && (id === 'border' || id === 'shadow');

// Lightweight short-circuit presence check so collapsed Selection colours avoids scanning & sorting every descendant.
function hasSelectionColours(doc: Doc, nodes: Node[]): boolean {
  if (!nodes.length) return false;
  const all = Object.values(doc.nodes);
  const lone = nodes.length === 1 && !all.some(node => node.parent === nodes[0].id);
  if (lone) return markupColours(nodes[0].svg ?? '').some(colourKey);
  const byParent = new Map<string, Node[]>();
  for (const node of all) {
    const bucket = byParent.get(node.parent);
    if (bucket) bucket.push(node); else byParent.set(node.parent, [node]);
  }
  const seen = new Set<string>();
  const queue = [...nodes];
  while (queue.length) {
    const node = queue.pop()!;
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    if (node.svg && markupColours(node.svg).some(colourKey)) return true;
    const paint = node.styles.filter(style => PAINT_PROP.test(style[0]));
    if (paint.length) {
      const raw = new Set(unclaimed(node));
      for (const style of paint) {
        if (raw.has(style)) continue;
        for (const [css] of style[1].matchAll(COLOUR_TOKEN)) if (colourKey(css)) return true;
      }
    }
    const kids = byParent.get(node.id);
    if (kids) for (const kid of kids) queue.push(kid);
  }
  return false;
}

export function Styles({ selection }: { selection: string[] }) {
  const { file, doc, page, turn, tool, editing } = useEditor();
  const textEdit = useTextEdit();
  const info = useInfo();
  const dots = useDots(turn);
  const rev = client.documents.get(file)?.rev ?? 0;
  const key = selection.join();
  const editingKey = editing ? `${editing.main}:${editing.state}` : '';
  const dotsKey = selection.map(id => `${id}:${Array.isArray(dots[id]) ? dots[id].join(',') : dots[id] ?? ''}`).join('|');

  const nodes = useMemo(() => {
    if (!doc) return [];
    const selected = selection.map(id => doc.nodes[id]).filter(Boolean);
    // Fields show what the canvas draws: a picked or edited state's effective values (so the measured facts match too).
    return selected.map(node => { const styles = shownStyles(doc, node, editing); return styles === node.styles ? node : { ...node, styles }; });
  }, [doc, rev, key, editingKey]);

  const facts = useMemo(() => doc ? measure(doc, nodes, getCamera()?.zoom ?? 1, dots) : ({} as Facts), [doc, rev, key, editingKey, dotsKey]);
  const single = nodes.length === 1 ? nodes[0] : null;
  const range = single && textEdit?.id === single.id ? rangeOf(single, textEdit, facts) : undefined;
  const hasRange = !!range;
  const hasColours = useMemo(() => doc ? hasSelectionColours(doc, nodes) : false, [doc, rev, key, editingKey]);

  const { shown, more } = useMemo(() => {
    if (!doc) return { shown: [], more: [] };
    const list = sections(nodes, facts, hasColours).filter(id => !(hasRange && id === 'notes')).flatMap(id => id === 'effects' ? ['shadow', 'inner', 'filters'] as const : [id]);
    if (!single || hasRange) return { shown: list, more: [] };
    const ordered = byState(list, id => blank(single, id));
    const more = ordered.filter(id => folded(single, id) && blank(single, id));
    return { shown: ordered.filter(id => !more.includes(id)), more };
  }, [doc, rev, key, editingKey, hasColours, hasRange]);
  const [moreOpen, setMoreOpen] = useState(false);

  if (!doc || !page) return <div className="right-body" />;
  if (tool === 'frame' && !nodes.length) return <div className="right-body"><Presets doc={doc} page={page} /></div>;
  const movable = nodes.length > 0 && nodes.every(node => !doc.nodes[node.parent] || ['absolute', 'fixed'].includes(facts.computed?.[node.id]?.position ?? ''));
  const ctx: Ctx = { doc, nodes, ids: nodes.map(node => node.id), facts, single, movable, ...(range ? { range } : {}) };
  const render: Record<Exclude<SectionId, 'effects'> | 'shadow' | 'inner' | 'filters', () => ReactNode> = {
    page: () => <Page doc={doc} page={page} />, tokens: () => <Tokens doc={doc} />, agents: () => <Agents info={info} />,
    header: () => <><Header {...ctx} /><ComponentSection {...ctx} /></>, align: () => <Align {...ctx} />, position: () => <Position {...ctx} />, layout: () => <Layout {...ctx} />, flex: () => <Flex {...ctx} />,
    text: () => <Text {...ctx} />, image: () => <Image {...ctx} />, appearance: () => <Appearance {...ctx} />, fill: () => <Fill {...ctx} />, background: () => <Background {...ctx} />,
    underline: () => <Underline {...ctx} />, stroke: () => <Stroke {...ctx} />, outline: () => <Outline {...ctx} />,
    border: () => <Border {...ctx} />, shadow: () => <Effects {...ctx} part="shadow" />, inner: () => <Effects {...ctx} part="inner" />, filters: () => <Effects {...ctx} part="filters" />, mask: () => <Mask {...ctx} />, grid: () => <LayoutGrid {...ctx} />,
    colours: () => <Colours ctx={ctx} rev={rev} selectionKey={key} editingKey={editingKey} />, css: () => <Css {...ctx} rev={rev} selectionKey={key} editingKey={editingKey} />,
    notes: () => single ? <NoteField key={single.id} id={single.id} note={single.note} /> : <NoteField key={page} id={page} note={doc.pages[page]?.note} />,
    export: () => <Export {...ctx} file={file} />,
  };
  const slot = (id: typeof shown[number]) => <div key={`${id}:${key}`} className="ins-slot">{render[id]()}</div>;
  const tail = shown.findIndex(id => TAIL.includes(id));
  const head = tail < 0 ? shown : shown.slice(0, tail), rest = tail < 0 ? [] : shown.slice(tail);
  return <div className="right-body">
    {head.map(slot)}
    {more.length > 0 && <section className="ins-section is-empty ins-more-sections" aria-label="More properties">
      <PlainButton className="ins-head ins-more interactive" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>
        <span className="ins-title">More</span>
        <ChevronDown size={12} strokeWidth={2} className="ins-chevron" aria-hidden />
      </PlainButton>
    </section>}
    {moreOpen && more.map(slot)}
    {rest.map(slot)}
  </div>;
}
