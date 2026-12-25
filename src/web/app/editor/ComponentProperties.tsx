import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowUpRight, Minus, Shapes, Type } from 'lucide-react';
import type { Doc, Node } from '../../../shared/types.ts';
import { api } from '../../client/api.ts';
import { runsIn, textOf, toHtml } from '../../inspect/richtext.ts';
import { safeInline, safeSvg } from '../../worker/normalize.ts';
import { Field, IconButton, ResetRing, SelectTrigger } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { childMap } from './logic.ts';
import { readRuns } from './richdom.ts';
import { Picker } from './right/styles/Picker.tsx';
import { Section } from './right/styles/Section.tsx';
import { editLayers } from './editLayers.ts';

type Property = { node: Node; source: Node };

export function propertyLayers(doc: Doc, root: Node): Property[] {
  const kids = childMap(doc), rows: Property[] = [];
  function visit(parent: string) {
    for (const node of kids.get(parent) ?? []) {
      const source = node.source ? doc.nodes[node.source] : node;
      if (!source || source.component || source.source || (root.component && node.source)) continue;
      if (node.type === 'frame') visit(node.id);
      else if (node.type === 'text' || node.type === 'svg') rows.push({ node, source });
    }
  }
  visit(root.id);
  return rows;
}

function define(node: Node, name: string | null) {
  void editLayers({ name: 'setComponentProperty', args: { id: node.id, name } });
}

function expose(doc: Doc, main: Node, node: Node) {
  const taken = new Set(propertyLayers(doc, main).map(({ node }) => node.propertyName?.toLowerCase()));
  const base = (node.type === 'svg' ? 'Icon' : node.name.trim() || 'Label').slice(0, 90);
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = base + ' ' + n;
  define(node, name);
}

function Row({ name, children, reset }: { name: string; children: ReactNode; reset?: () => void }) {
  return <div className="ins-extra">
    <div className="comp-prop-label"><span className="ins-extra-label" title={name}>{name}</span>
      {reset && <Tooltip label="Reset"><ResetRing label={'Reset ' + name} onClick={reset} /></Tooltip>}
    </div>
    <div className="ins-extra-control">{children}</div>
  </div>;
}

function Input({ label, value, save, maxLength }: { label: string; value: string; save: (value: string) => void; maxLength?: number }) {
  const [draft, setDraft] = useState<string>();
  return <Field className="ins-field field-row" aria-label={label} value={draft ?? value} maxLength={maxLength}
    onChange={event => setDraft(event.target.value)} onBlur={event => {
      const next = event.target.value;
      setDraft(undefined);
      if (next !== value) save(next);
    }} onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') { event.currentTarget.value = value; event.currentTarget.blur(); }
      if (event.key === 'Enter') event.currentTarget.blur();
    }} />;
}

function TextValue({ label, node }: { label: string; node: Node }) {
  const runs = useMemo(() => {
    const element = document.createElement('div');
    element.innerHTML = safeInline(node.text ?? '');
    return readRuns(element).runs;
  }, [node.text]);
  const text = textOf(runs);
  return <Input label={label} value={text} save={next => {
    let start = 0, end = 0;
    while (start < Math.min(text.length, next.length) && text[start] === next[start]) start++;
    while (end < Math.min(text.length, next.length) - start && text[text.length - end - 1] === next[next.length - end - 1]) end++;
    const style = runsIn(runs, start, start + 1)[0]?.style ?? runs.at(-1)?.style ?? {};
    const html = toHtml([...runsIn(runs, 0, start), { text: next.slice(start, next.length - end), style }, ...runsIn(runs, text.length - end, text.length)]);
    void editLayers({ name: 'setText', args: { id: node.id, text: html } });
  }} />;
}

type Artwork = { name: string; svg: string };
let library: Promise<Artwork[]> | undefined;
const iconName = (name: string) => name.charAt(0).toUpperCase() + name.slice(1).replaceAll('-', ' ');
function IconValue({ label, node }: { label: string; node: Node }) {
  const [anchor, setAnchor] = useState<DOMRect>();
  const [icons, setIcons] = useState<Artwork[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!anchor) return;
    setFailed(false);
    (library ??= api('icons.list', {})).then(setIcons, () => { library = undefined; setFailed(true); });
  }, [anchor]);
  const current = node.svg?.match(/data-icon="([\w-]+)"/)?.[1];
  const preview = useMemo(() => safeSvg(node.svg ?? ''), [node.svg]);
  const hidden = node.styles.some(([key, value]) => key === 'display' && value === 'none');
  const value = hidden ? 'None' : current ? iconName(current) : node.name;
  const rows = useMemo(() => {
    const choices = icons.filter(icon => hidden || icon.name !== current).map(({ name, svg }) => ({
      key: name, label: iconName(name), preview: svg,
    }));
    return [{ key: 'none', label: 'None', icon: Minus, checked: hidden },
      ...(!hidden && preview ? [{ key: 'current', label: value, checked: true, preview }] : []), ...choices];
  }, [icons, current, preview, value, hidden]);
  const pick = (key: string) => {
    const id = node.id;
    if (key === 'none') {
      if (!hidden) void editLayers({ name: 'setStyles', args: { ids: [id], set: [['display', 'none']] } });
      return;
    }
    const artwork = icons.find(icon => icon.name === key);
    if (!artwork) return;
    // Keep intrinsic sizing when the original SVG has no CSS dimensions.
    const template = document.createElement('template');
    template.innerHTML = preview + artwork.svg;
    const next = template.content.lastElementChild!;
    const original = template.content.firstElementChild;
    for (const dimension of ['width', 'height']) {
      const size = original?.getAttribute(dimension);
      if (size) next.setAttribute(dimension, size);
    }
    const svg = next.outerHTML;
    const replace = { name: 'setSvg' as const, args: { id, svg } };
    void editLayers(hidden ? { name: 'batch', args: { operations: [replace, { name: 'setStyles', args: { ids: [id], remove: ['display'] } }] } } : replace);
  };
  return <>
    <SelectTrigger label={label} className="ins-field field-row ins-select" value={value} open={!!anchor}
      lead={!hidden && preview ? <img className="picker-artwork" alt="" width={14} height={14} src={'data:image/svg+xml,' + encodeURIComponent(preview)} /> : undefined}
      onOpen={el => setAnchor(el.getBoundingClientRect())} />
    {anchor && <Picker anchor={anchor} label="Choose icon" onClose={() => setAnchor(undefined)} onPick={pick} limit={60}
      rows={rows} />}
    {failed && <span role="alert">Icons unavailable</span>}
  </>;
}

function Value({ node, source, label }: Property & { label: string }) {
  const keys = node.type === 'text' ? ['@text'] : ['@svg', 'display'];
  const overridden = node !== source && node.over?.some(k => keys.includes(k));
  return <Row name={label} reset={overridden ? () => void editLayers({ name: 'resetOverrides', args: { id: node.id, keys } }) : undefined}>
    {node.type === 'text' ? <TextValue node={node} label={label} /> : <IconValue node={node} label={label} />}
  </Row>;
}

export function PropertyDefinition({ doc, main, node }: { doc: Doc; main: Node; node: Node }) {
  if (node.type !== 'text' && node.type !== 'svg') return null;
  if (!node.propertyName) return <Section title="Property" empty addLabel="Expose property" onAdd={() => expose(doc, main, node)} />;
  return <Section title="Property" onRemove={() => define(node, null)}>
    <Row name="Name"><Input label="Property name" value={node.propertyName} maxLength={100} save={name => { if (name.trim()) define(node, name); }} /></Row>
    <Row name="Type"><span className="comp-prop-type">{node.type === 'text' ? 'Text' : 'Icon'}</span></Row>
    <Value node={node} source={node} label="Default" />
  </Section>;
}

export function Properties({ doc, root, rows, go }: { doc: Doc; root: Node; rows: Property[]; go?: () => void }) {
  const [anchor, setAnchor] = useState<DOMRect>();
  const eligible = rows.filter(({ source }) => !source.propertyName);
  const exposed = rows.filter(({ source }) => source.propertyName);
  if (!exposed.length && (!root.component || !eligible.length)) return null;
  return <><Section title="Properties" empty={!exposed.length} addLabel="Expose property" onAdd={root.component && eligible.length ? setAnchor : undefined}
    actions={go && <Tooltip label="Go to main"><IconButton icon={ArrowUpRight} label="Go to main" onClick={go} /></Tooltip>}>
    {exposed.map(({ source, node }) => <Value key={node.id} node={node} source={source} label={source.propertyName!} />)}
  </Section>
    {anchor && <Picker anchor={anchor} label="Expose property" rows={eligible.map(({ node }) => ({
      key: node.id, label: node.name, icon: node.type === 'svg' ? Shapes : Type,
    }))} onPick={id => expose(doc, root, doc.nodes[id])} onClose={() => setAnchor(undefined)} />}
  </>;
}
