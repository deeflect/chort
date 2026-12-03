import { useState } from 'react';
import { Menu as Lines, Minus, Square, SquareDashed, Underline as UnderlineIcon, Waves } from 'lucide-react';
import type { Node } from '../../../../../shared/types.ts';
import { decoration, LINE_STYLES, OUTLINE_FAMILY, OUTLINE_STYLES, readBorder, readBorderSides, readOutline, readStroke, readUnderline, removeBorder, removeFamily, STROKE_FAMILY, toggleBorder, toggleFamily, writeBorder, writeBorderSides, writeDecoration, writeOutline, writeStroke, type BorderSide, type BorderValue, type Four, type Underline as UnderlineValue } from '../../../../inspect/box.ts';
import { authored, toggleDeclaration, write } from '../../../../inspect/model.ts';
import { LineSample, SideSample, TextSample, type MenuItem } from '../../../ui/Menu.tsx';
import { ColorField } from './ColorField.tsx';
import { apply, field, title, type Ctx } from './context.ts';
import { parseCss } from '../../../../inspect/color.ts';
import { choice, NumberField, Select } from './NumberField.tsx';
import { Section } from './Section.tsx';
import { overRing } from '../../Components.tsx';
import { SIDES as SIDE_MARKS } from './Sides.tsx';
import { byAgent, colourOf, Eye_, hidden, pxOnly, pxOrAuto, Remove, spacer } from './rows.tsx';

const BORDER = /^(\d*\.?\d+)px\s+(solid|dashed|dotted|double)\s+(.+)$/;
const SIDES = ['All', 'Top', 'Right', 'Bottom', 'Left', 'Custom'] as const;
type Side = typeof SIDES[number];
const sideOf = (widths: Four): Side => widths.every(n => n === widths[0]) ? 'All' : widths.filter(n => n).length === 1 ? SIDES[1 + widths.findIndex(n => n)] : 'Custom';
// Border: the colour row (token aware), width and style, and the side menu. Stroke on svg is a colour and a width.
export function Border(ctx: Ctx) {
  const { nodes, doc, facts } = ctx;
  const svg = nodes.every(node => node.type === 'svg');
  const id = svg ? 'stroke' : 'border', property = id;
  const node = nodes[0];
  // Sides read from `border`, `border-width` and `border-top` and the like; null when they cannot be represented.
  const sides = svg ? null : readBorder(node.styles) ?? readBorder(node.off ?? []);
  const sidesLive = !svg && !!readBorder(node.styles);
  const offSides = !svg && !!readBorderSides(node.off ?? [])?.some(lined);
  const live = nodes.some(n => authored(n, property)) || sidesLive, off = !live && (offSides || nodes.some(n => hidden(n, property) || !svg && !!readBorder(n.off ?? [])));
  const [custom, setCustom] = useState(false);
  const value = field(ctx, id);
  const add = () => apply(() => write(id, svg ? '#000000' : '1px solid #000000', nodes, facts));
  const each = !svg && !sides && nodes.length === 1 ? readBorderSides(node.styles) : null;
  if (each?.some(lined)) return <BorderSides ctx={ctx} node={node} sides={each} />;
  if (!live && !off) return <Section title="Border" empty onAdd={add} />;
  const toggle = () => apply(() => sides || offSides ? toggleBorder(node) : ({ updates: nodes.flatMap(n => toggleDeclaration(n, property).updates ?? []) }));
  const remove = () => apply(() => svg ? { updates: nodes.map(n => ({ id: n.id, remove: [property], off: (n.off ?? []).filter(([name]) => name !== property) })) } : removeBorder(node));
  const raw = sides ? `${sides.widths[0]}px ${sides.style} ${sides.color}` : live ? (value.mixed ? '' : authored(node, property) ?? '') : node.off?.find(([name]) => name === property)?.[1] ?? '';
  const parts = svg ? null : BORDER.exec(raw) ?? BORDER.exec(value.computed ?? '');
  const color = svg ? (parseCss(raw) ? raw : value.computed ?? raw) : parts?.[3] ?? '';
  const token = /^var\((--[\w-]+)\)$/.exec(svg ? raw : parts?.[3] ?? '')?.[1];
  // With readable sides every edit goes through writeBorder, so `border-width` and side shorthands stay consistent.
  const edit = (next: Partial<BorderValue>) => apply(() => writeBorder(node, { ...sides!, ...next }));
  const compose = (css: string) => svg ? css : `${parts?.[1] ?? 1}px ${parts?.[2] ?? 'solid'} ${css}`;
  const setColor = (css: string) => sides ? edit({ color: css }) : apply(() => write(id, compose(css), nodes, facts));
  const literal = svg ? value.computed : BORDER.exec(value.computed ?? '')?.[3];
  const side = sides ? (custom ? 'Custom' : sideOf(sides.widths)) : 'All';
  const at = SIDES.indexOf(side) - 1;
  const width = !sides ? (parts ? `${parts[1]}px` : '') : side === 'Custom' ? '' : `${side === 'All' ? sides.widths[0] : sides.widths[at]}px`;
  const setWidth = (n: number) => sides ? edit({ widths: side === 'All' ? [n, n, n, n] : sides.widths.map((w, i) => i === at ? n : w) as Four })
    : parts && apply(() => write(id, `${n}px ${parts[2]} ${parts[3]}`, nodes, facts));
  const pick = (next: Side) => {
    setCustom(next === 'Custom');
    if (!sides || next === 'Custom') return;
    const w = Math.max(...sides.widths) || 1;
    edit({ widths: next === 'All' ? [w, w, w, w] : [0, 1, 2, 3].map(i => i === SIDES.indexOf(next) - 1 ? w : 0) as Four });
  };
  const colourField = svg || parts
    ? <ColorField label="Border" value={token ? (literal ?? color) : color} token={token} mixed={value.mixed && !sides} dot={value.byAgent} tokens={doc.tokens}
        onCommit={setColor} onBind={name => setColor(`var(${name})`)} onDetach={() => literal && setColor(literal)} />
    : <NumberField label="Border" value={raw} className="is-wide" format={css => css} parse={text => text.trim() || null} onCommit={css => apply(() => write(id, css, nodes, facts))} />;
  const controls = <><Eye_ on={live} label="border" onToggle={toggle} /><Remove label="border" onRemove={remove} /></>;
  const setStyle = (style: string) => sides ? edit({ style }) : apply(() => write(id, `${parts![1]}px ${style} ${parts![3]}`, nodes, facts));
  // Two rows: width, sides (with the line style in the same menu), eye and remove; then the colour.
  return <Section title="Border" onAdd={live ? undefined : add}>
    <div className="ins-rows">
      {parts ? <div className={`ins-row is-thirds${live ? '' : ' is-off'}`}>
        <NumberField label="Border width" lead={Minus} value={width} mixed={side === 'Custom'} min={0} disabled={!live} onCommit={css => { const n = Number.parseFloat(css); if (n >= 0) setWidth(n); }} />
        <Select label="Border sides and style" lead={sides ? Square : undefined} value={sides ? side : title(parts[2])} disabled={!live}
          items={() => [...(sides ? [...SIDES.flatMap((name): MenuItem[] => [...(name === 'Custom' ? ['separator' as const] : []), choice(name, name === side, () => pick(name), undefined, { preview: name !== 'Custom' && <SideSample sides={name.toLowerCase() as 'all'} /> })]), 'separator' as const] : []),
            ...LINES.map(style => choice(title(style), style === parts[2], () => setStyle(style), undefined, { preview: <LineSample style={style} /> }))]} />
        {controls}
      </div> : <div className={`ins-row${live ? '' : ' is-off'}`}>{colourField}{controls}</div>}
      {parts && <div className={`ins-row is-thirds${live ? '' : ' is-off'}`}>{colourField}{spacer}{spacer}</div>}
      {parts && live && sides && side === 'Custom' && <div className="ins-quad">
        {SIDE_MARKS.map((mark, i) => <NumberField key={i} label={`Border ${['top', 'right', 'bottom', 'left'][i]} width`} lead={mark}
          value={`${sides.widths[i]}px`} min={0} onCommit={css => { const n = Number.parseFloat(css); if (n >= 0) edit({ widths: sides.widths.map((w, k) => k === i ? n : w) as Four }); }} />)}
      </div>}
      {svg && live && <div className="ins-grid">
        <NumberField label="Border width" lead={Minus} value={field(ctx, 'strokeWidth').value || '1px'} mixed={field(ctx, 'strokeWidth').mixed} min={0}
          onCommit={css => { const n = Number.parseFloat(css); if (n >= 0) apply(() => write('strokeWidth', `${n}px`, nodes, facts)); }} />
      </div>}
    </div>
  </Section>;
}

const LINES = ['solid', 'dashed', 'dotted', 'double'];
const lined = (side: BorderSide) => side.width > 0 && side.style !== 'none' && side.style !== 'hidden';
// Sides that differ in style or colour: one colour row and a width and style pair per drawn side, written back as side shorthands.
function BorderSides({ ctx, node, sides }: { ctx: Ctx; node: Node; sides: BorderSide[] }) {
  const edit = (i: number, next: Partial<BorderSide>) => apply(() => writeBorderSides(node, sides.map((side, k) => k === i ? { ...side, ...next } : side)));
  const names = ['Top', 'Right', 'Bottom', 'Left'];
  return <Section title="Border">
    <div className="ins-rows">
      {sides.map((side, i) => { if (!lined(side)) return null; const colour = colourOf(ctx, side.color); return <div key={i} className="ins-rows">
        <div className="ins-row">
          <ColorField label={`Border ${names[i].toLowerCase()}`} value={colour.value} token={colour.token} tokens={ctx.doc.tokens}
            onCommit={css => edit(i, { color: css })} onBind={name => edit(i, { color: `var(${name})` })} onDetach={() => colour.value && edit(i, { color: colour.value })} />
          <Eye_ on label="border" onToggle={() => apply(() => toggleBorder(node))} />
          <Remove label={`border ${names[i].toLowerCase()}`} onRemove={() => edit(i, { style: 'none' })} />
        </div>
        <div className="ins-grid">
          <NumberField label={`Border ${names[i].toLowerCase()} width`} lead={names[i][0]} value={`${side.width}px`} min={0} onCommit={css => { const n = Number.parseFloat(css); if (n >= 0) edit(i, { width: n }); }} />
          <Select label={`Border ${names[i].toLowerCase()} style`} value={title(side.style)} items={() => LINES.map(style => choice(title(style), style === side.style, () => edit(i, { style }), undefined, { preview: <LineSample style={style} /> }))} />
        </div>
      </div>; })}
    </div>
  </Section>;
}


// Underline details: only while underline is on. Defaults (solid, Auto) are written as no declaration.
export function Underline(ctx: Ctx) {
  const node = ctx.single!;
  const lines = decoration(authored(node, 'text-decoration'))!;
  const value = readUnderline(node);
  const set = (patch: UnderlineValue) => apply(() => writeDecoration(ctx.nodes, lines, patch));
  const colour = colourOf(ctx, value.color ?? 'currentcolor');
  const dot = byAgent(ctx, 'text-decoration') || byAgent(ctx, 'text-underline');
  return <Section title={lines.underline ? 'Underline' : 'Strikethrough'} onRemove={() => apply(() => writeDecoration(ctx.nodes, lines.underline ? { ...lines, underline: false } : { ...lines, strike: false }))} removeLabel="Remove underline">
    <div className="ins-grid">
      <Select label="Underline style" lead={Waves} value={title(value.style ?? 'solid')} dot={dot}
        items={() => LINE_STYLES.map(style => choice(title(style), style === (value.style ?? 'solid'), () => set({ style: style === 'solid' ? undefined : style }), undefined, { preview: <TextSample style={{ textDecoration: `underline ${style}` }} /> }))} />
      <NumberField label="Underline thickness" lead={Lines} value={value.thickness ?? 'auto'} {...pxOrAuto(false)} onCommit={css => set({ thickness: css === 'auto' ? undefined : css })} />
      <NumberField label="Underline offset" lead={UnderlineIcon} value={value.offset ?? 'auto'} {...pxOrAuto(true)} onCommit={css => set({ offset: css === 'auto' ? undefined : css })} />
      <ColorField label="Underline" value={colour.value} token={colour.token} tokens={ctx.doc.tokens}
        onCommit={css => set({ color: css })} onBind={name => set({ color: `var(${name})` })} onDetach={() => colour.value && set({ color: colour.value })}>{false}</ColorField>
    </div>
  </Section>;
}

// Text stroke: colour and width longhands; a stroke the fields cannot show stays CSS rows and keeps the plus disabled.
export function Stroke(ctx: Ctx) {
  const node = ctx.single!;
  const live = readStroke(node.styles), value = live ?? readStroke(node.off ?? []);
  const present = node.styles.some(([name]) => STROKE_FAMILY.includes(name));
  if (!value) return <Section title="Stroke" empty addLabel="Add stroke" addDisabled={present} onAdd={() => apply(() => writeStroke(node, { color: '#000000', width: '1px' }))} />;
  const edit = (next: Partial<typeof value>) => apply(() => writeStroke(node, { ...value, ...next }));
  const colour = colourOf(ctx, value.color);
  return <Section title="Stroke" onRemove={() => apply(() => removeFamily(node, STROKE_FAMILY))} removeLabel="Remove stroke">
    <div className="ins-rows">
      <div className={`ins-row${live ? '' : ' is-off'}`}>
        <ColorField label="Stroke" value={colour.value} token={colour.token} dot={overRing(ctx.single, '-webkit-text-stroke') ?? byAgent(ctx, '-webkit-text-stroke')} tokens={ctx.doc.tokens}
          onCommit={color => edit({ color })} onBind={name => edit({ color: `var(${name})` })} onDetach={() => colour.value && edit({ color: colour.value })} />
        <Eye_ on={!!live} label="stroke" onToggle={() => apply(() => toggleFamily(node, STROKE_FAMILY))} />
        {spacer}
      </div>
      {live && <div className="ins-grid">
        <NumberField label="Stroke width" lead={Minus} value={value.width} min={0} parse={pxOnly} onCommit={css => !css.startsWith('-') && edit({ width: css })} />
      </div>}
    </div>
  </Section>;
}

// Outline: colour, width, style and offset longhands; an `outline` shorthand is read and replaced on the first edit.
export function Outline(ctx: Ctx) {
  const node = ctx.single;
  if (!node) return null;
  const live = readOutline(node.styles), value = live ?? readOutline(node.off ?? []);
  const present = node.styles.some(([name]) => OUTLINE_FAMILY.includes(name));
  if (!value) return <Section title="Outline" empty addLabel="Add outline" addDisabled={present} onAdd={() => apply(() => writeOutline(node, { color: '#000000', width: '1px', style: 'solid', offset: '0' }))} />;
  const edit = (next: Partial<typeof value>) => apply(() => writeOutline(node, { ...value, ...next }));
  const colour = colourOf(ctx, value.color);
  return <Section title="Outline" onRemove={() => apply(() => removeFamily(node, OUTLINE_FAMILY))} removeLabel="Remove outline">
    <div className="ins-rows">
      <div className={`ins-row${live ? '' : ' is-off'}`}>
        <ColorField label="Outline" value={colour.value} token={colour.token} dot={overRing(ctx.single, 'outline') ?? byAgent(ctx, 'outline')} tokens={ctx.doc.tokens}
          onCommit={color => edit({ color })} onBind={name => edit({ color: `var(${name})` })} onDetach={() => colour.value && edit({ color: colour.value })} />
        <Eye_ on={!!live} label="outline" onToggle={() => apply(() => toggleFamily(node, OUTLINE_FAMILY))} />
        {spacer}
      </div>
      {live && <div className="ins-grid">
        <NumberField label="Outline width" lead={Minus} value={value.width} min={0} parse={pxOnly} onCommit={css => !css.startsWith('-') && edit({ width: css })} />
        <Select label="Outline style" value={title(value.style)} items={() => OUTLINE_STYLES.map(style => choice(title(style), style === value.style, () => edit({ style }), undefined, { preview: <LineSample style={style} /> }))} />
        <NumberField label="Outline offset" lead={SquareDashed} value={value.offset} parse={pxOnly} onCommit={offset => edit({ offset })} />
      </div>}
    </div>
  </Section>;
}
