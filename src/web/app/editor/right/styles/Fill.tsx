import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Blend, Image as ImageIcon, Plus, RotateCw, Sparkles, Square, Type } from 'lucide-react';
import type { Doc, Node, Shader } from '../../../../../shared/types.ts';
import { SCALE, SHADER_DEFAULT, SPEED } from '../../../../../shared/shader.ts';
import { addFill, convertLayer, editFill, gradientCss, layerCss, moveFill, readFill, removeFill, solidText, TEXT_GRADIENT, textGradient, toggleFill, writeTextGradient, type FillRow, type Gradient, type Layer, type Place, type Stop } from '../../../../inspect/fill.ts';
import { toggleFamily } from '../../../../inspect/box.ts';
import { authored, bind, detach, toggleDeclaration, write, type SetStylesArgs } from '../../../../inspect/model.ts';
import { FieldButton, IconButton, Segmented, Swatch } from '../../../ui/controls.tsx';
import { Popover } from '../../../ui/Popover.tsx';
import { Menu, type MenuItem } from '../../../ui/Menu.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { ColorField } from './ColorField.tsx';
import { apply, createColourToken, field, type Ctx } from './context.ts';
import { formatCss } from '../../../../inspect/color.ts';
import { readColour } from './ColourPicker.tsx';
import { run, useEditor } from '../../state.ts';
import { IMAGE_ACCEPT, newTokenName, uploadMime } from '../../logic.ts';
import { TokenEditor } from '../../TokenEditor.tsx';
import { choice, NumberField, Select } from './NumberField.tsx';
import { Section } from './Section.tsx';
import { overRing } from '../../Components.tsx';
import { byAgent, Eye_, hidden, pickOf, Remove, text, TOKEN, useReorder } from './rows.tsx';

// Fill: the row stack on one frame or svg; text colour, several nodes and an unreadable `background` keep the single colour row.
export function Fill(ctx: Ctx) {
  if (ctx.single?.type === 'text') return <TextFill ctx={ctx} node={ctx.single} />;
  if (ctx.nodes.length && ctx.nodes.every(node => node.type === 'svg')) return <SvgFill {...ctx} />;
  const node = ctx.nodes.length === 1 && ctx.nodes[0].type !== 'text' ? ctx.nodes[0] : null;
  const rows = node && readFill(node);
  const extra = node?.type === 'frame' && (authored(node, 'color') || hidden(node, 'color')) ? <TextColour ctx={ctx} node={node} /> : null;
  return node && rows ? <FillRows ctx={ctx} node={node} rows={rows} extra={extra} /> : <ColourFill {...ctx} extra={extra} />;
}

// A fill's colour row. From an unbound literal the picker's Tokens tab can create a token: one save makes it and binds this fill.
// The editor is tied to the literal it opened on, so a fill that changes under it closes it rather than binding something else.
const COLOR = '--color-';
function FillColour({ doc, live = true, bindTo, ...props }: Omit<Parameters<typeof ColorField>[0], 'tokens' | 'onBind' | 'onCreate'> & { doc: Doc; live?: boolean; bindTo: (token: string) => SetStylesArgs }) {
  const [create, setCreate] = useState<{ anchor: DOMRect; value: string } | null>(null);
  const open = create && live && !props.token && !props.mixed && create.value === props.value ? create : null;
  if (create && !open) setCreate(null);
  return <>
    <ColorField {...props} tokens={doc.tokens} onBind={token => apply(() => bindTo(token))} onCreate={live ? anchor => setCreate({ anchor, value: props.value }) : undefined} />
    {open && <TokenEditor doc={doc} onDone={() => setCreate(null)} create={(name, value) => createColourToken(name, value, () => bindTo(name))}
      edit={{ anchor: open.anchor, name: null, prefix: COLOR, type: 'color', short: newTokenName(doc, COLOR).slice(COLOR.length), value: open.value, theme: null }} />}
  </>;
}

// A frame's `color`, the colour its text inherits: a row under the fill rows, its mark in the fill-type column.
function TextColour({ ctx, node }: { ctx: Ctx; node: Node }) {
  const live = authored(node, 'color'), value = field(ctx, 'textColor');
  const shown = live ? (!TOKEN.test(live) ? live : value.value) : node.off?.find(([name]) => name === 'color')?.[1] ?? '';
  return <div className={`ins-row${live ? '' : ' is-off'}`}>
    <FillColour label="Text colour" value={shown} token={live ? value.token : undefined} dot={value.byAgent} doc={ctx.doc} live={!!live}
      onCommit={css => apply(() => write('textColor', css, [node], ctx.facts))} bindTo={token => bind('textColor', token, [node])} onDetach={() => apply(() => detach('textColor', [node], ctx.facts))} />
    <Tooltip label="Text colour"><span className="ins-row-spacer ins-row-mark"><Type size={14} strokeWidth={1.5} aria-hidden /></span></Tooltip>
    <Eye_ on={!!live} label="text colour" onToggle={() => apply(() => toggleDeclaration(node, 'color'))} />
    <Remove label="text colour" onRemove={() => apply(() => ({ updates: [{ id: node.id, remove: ['color'], off: (node.off ?? []).filter(([name]) => name !== 'color') }] }))} />
  </div>;
}

// Text fill: the colour, or one gradient clipped to the glyphs. Any other text background stays CSS rows beside the colour.
function TextFill({ ctx, node }: { ctx: Ctx; node: Node }) {
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [open, setOpen] = useState<DOMRect | null>(null);
  const live = textGradient(node.styles), gradient = live ?? textGradient(node.off ?? []);
  const foreign = !gradient && node.styles.some(([name]) => name.startsWith('background') || name === '-webkit-background-clip');
  const colour = authored(node, 'color');
  const base = colour && colour !== 'transparent' ? colour : ctx.facts.computed?.[node.id]?.color || '#000000';
  const items: MenuItem[] = [
    { label: 'Solid', icon: Square, disabled: !gradient && !!colour, onSelect: () => apply(() => gradient ? solidText(node, gradient.stops[0]?.color ?? '#000000') : write('color', '#000000', [node], ctx.facts)) },
    { label: 'Gradient', icon: Blend, disabled: !!gradient || foreign, onSelect: () => apply(() => writeTextGradient(node, { kind: 'linear', angle: 90, positioned: false, stops: [{ color: base, at: 0 }, { color: '#FFFFFF', at: 100 }] })) },
  ];
  const add = foreign ? undefined : setMenu;
  return <>
    {gradient ? <Section title="Fill" onAdd={add}>
      <div className="ins-rows">
        <div className={`ins-row${live ? '' : ' is-off'}`}>
          <FieldButton className="ins-field ins-row-main" dot={byAgent(ctx, 'background')} lead={<Swatch background={gradientCss(gradient)} />} label={KIND_LABEL[gradient.kind]}
            value={gradient.kind === 'radial' ? undefined : `${gradient.angle}°`} aria-label={`${KIND_LABEL[gradient.kind]} gradient, edit`}
            aria-haspopup="dialog" aria-expanded={!!open} disabled={!live} onClick={event => setOpen(open ? null : event.currentTarget.getBoundingClientRect())} />
          <Eye_ on={!!live} label="fill" onToggle={() => apply(() => toggleFamily(node, [...TEXT_GRADIENT, 'color']))} />
          <Remove label="fill" onRemove={() => { setOpen(null); apply(() => solidText(node, gradient.stops[0]?.color ?? '#000000')); }} />
        </div>
      </div>
    </Section> : <ColourFill {...ctx} onAdd={add} />}
    {menu && <Menu anchor={menu} align="end" label="Add fill" items={items} onClose={() => setMenu(null)} />}
    {open && live && <GradientDetail gradient={live} anchor={open} tokens={ctx.doc.tokens} onClose={() => setOpen(null)} onChange={next => apply(() => writeTextGradient(node, next))} />}
  </>;
}

function ColourFill(ctx: Ctx & { onAdd?: (anchor: DOMRect) => void; extra?: React.ReactNode }) {
  const { nodes, doc, facts } = ctx;
  const text = nodes.every(node => node.type === 'text');
  const id = text ? 'color' : 'fill', property = text ? 'color' : 'background-color';
  const live = nodes.some(node => authored(node, property)), off = !live && nodes.some(node => hidden(node, property));
  const value = field(ctx, id);
  const add = () => apply(() => write(id, text ? '#000000' : '#FFFFFF', nodes, facts));
  // Text always paints, so an inherited colour still shows as its fill; editing it writes the node's own.
  const inherited = text && !live && !off ? value.computed ?? value.value : '';
  if (!live && !off && !inherited && !ctx.extra) return <Section title="Fill" empty onAdd={ctx.onAdd ?? add} />;
  const toggle = () => apply(() => ({ updates: nodes.flatMap(node => toggleDeclaration(node, property).updates ?? []) }));
  // The authored literal when it is a colour, so its format (oklch(), hsl(), P3) reaches the row and the picker.
  const literal = live && !value.mixed ? authored(text && ctx.range ? ctx.range.nodes[0] : nodes[0], property) : '';
  const shown = inherited || (live ? (literal && !TOKEN.test(literal) ? literal : value.value) : nodes[0].off?.find(([name]) => name === property)?.[1] ?? '');
  return <Section title="Fill" onAdd={ctx.onAdd ?? add} addDisabled={!ctx.onAdd && (live || !!inherited)}>
    <div className="ins-rows">
      {(live || off || inherited) && <div className={`ins-row${live || inherited ? '' : ' is-off'}`}>
        <FillColour label="Fill" value={shown} token={live ? value.token : undefined} mixed={value.mixed} dot={value.byAgent} doc={doc} live={live}
          onCommit={css => apply(() => write(id, css, nodes, facts))} bindTo={token => bind(id, token, nodes)} onDetach={() => apply(() => detach(id, nodes, facts))} />
        {inherited ? <span className="ins-row-spacer" /> : <Eye_ on={live} label="fill" onToggle={toggle} />}
      </div>}
      {ctx.extra}
    </div>
  </Section>;
}

// Svg fill: one solid CSS `fill`; removing it writes `fill: none` since an svg left without one paints black.
function SvgFill(ctx: Ctx) {
  const { nodes, doc, facts } = ctx;
  const painted = (node: Node) => { const value = authored(node, 'fill'); return !!value && value !== 'none'; };
  if (!nodes.some(painted)) return <Section title="Fill" empty onAdd={() => apply(() => write('svgFill', '#D9D9D9', nodes, facts))} />;
  const value = field(ctx, 'svgFill'), literal = value.mixed ? '' : authored(nodes[0], 'fill');
  return <Section title="Fill">
    <div className="ins-rows">
      <div className="ins-row">
        <FillColour label="Fill" value={literal && !TOKEN.test(literal) ? literal : value.value} token={value.token} mixed={value.mixed} dot={value.byAgent} doc={doc}
          onCommit={css => apply(() => write('svgFill', css, nodes, facts))} bindTo={token => bind('svgFill', token, nodes)} onDetach={() => apply(() => detach('svgFill', nodes, facts))} />
        <Remove label="fill" onRemove={() => apply(() => write('svgFill', 'none', nodes, facts))} />
      </div>
    </div>
  </Section>;
}

// Text background (agents write buttons as one text node): the frame's fill rows on one node, else one solid background-color.
export function Background(ctx: Ctx) {
  const { nodes, doc, facts } = ctx;
  const rows = ctx.single && readFill(ctx.single);
  if (ctx.single && rows) return <FillRows ctx={ctx} node={ctx.single} rows={rows} title="Background" />;
  const literal = authored(nodes[0], 'background-color');
  if (!literal) return <Section title="Background" empty onAdd={() => apply(() => write('fill', '#D9D9D9', nodes, facts))} />;
  const value = field(ctx, 'fill');
  return <Section title="Background">
    <div className="ins-rows">
      <div className="ins-row">
        <FillColour label="Background" value={!TOKEN.test(literal) ? literal : value.value} token={value.token} mixed={value.mixed} dot={value.byAgent} doc={doc}
          onCommit={css => apply(() => write('fill', css, nodes, facts))} bindTo={token => bind('fill', token, nodes)} onDetach={() => apply(() => detach('fill', nodes, facts))} />
        <Remove label="background" onRemove={() => apply(() => write('fill', '', nodes, facts))} />
      </div>
    </div>
  </Section>;
}

const KIND_LABEL = { linear: 'Linear', radial: 'Radial', conic: 'Conic' } as const;
const SIZES = [['cover', 'Fill'], ['contain', 'Fit'], ['auto', 'Original']] as const;
const REPEATS = [['repeat', 'Tile'], ['no-repeat', 'None'], ['repeat-x', 'Tile X'], ['repeat-y', 'Tile Y'], ['space', 'Space'], ['round', 'Round']] as const;
const ORIGINS = [['padding-box', 'Padding'], ['border-box', 'Border'], ['content-box', 'Content']] as const;

// Where a fill layer sits: size, position, tiling and (when authored) origin. A value outside the menus shows as text.
function PlaceFields({ place, onChange }: { place: Place; onChange: (next: Place) => void }) {
  const size = pickOf(SIZES, place.size) ?? 'Custom', [w = '', h = ''] = size === 'Custom' ? place.size.split(/\s+(?![^(]*\))/) : [];
  const xy = place.position.split(/\s+(?![^(]*\))/);
  const set = (next: Partial<Place>) => onChange({ ...place, ...next });
  return <div className="ins-grid">
    <Select label="Size" value={size} items={() => [...SIZES.map(([css, name]) => choice(name, css === place.size, () => set({ size: css }))),
      choice('Custom', size === 'Custom', () => size !== 'Custom' && set({ size: '100% 100%' }))]} />
    {pickOf(REPEATS, place.repeat) ? <Select label="Tile" value={pickOf(REPEATS, place.repeat)!} items={() => REPEATS.map(([css, name]) => choice(name, css === place.repeat, () => set({ repeat: css })))} />
      : <NumberField label="Tile" value={place.repeat} {...text} onCommit={repeat => set({ repeat })} />}
    {size === 'Custom' && <>
      <NumberField label="Size width" lead="W" value={w} {...text} onCommit={css => set({ size: h && h !== 'auto' ? `${css} ${h}` : css })} />
      <NumberField label="Size height" lead="H" value={h || 'auto'} {...text} onCommit={css => set({ size: `${w || 'auto'} ${css}` })} />
    </>}
    {xy.length <= 2 ? <>
      <NumberField label="Position X" lead="X" value={xy[0]} {...text} onCommit={css => set({ position: `${css} ${xy[1] ?? 'center'}` })} />
      <NumberField label="Position Y" lead="Y" value={xy[1] ?? 'center'} {...text} onCommit={css => set({ position: `${xy[0]} ${css}` })} />
    </> : <NumberField label="Position" value={place.position} className="is-wide" {...text} onCommit={position => set({ position })} />}
    {place.origin && (pickOf(ORIGINS, place.origin) ? <Select label="Origin" value={pickOf(ORIGINS, place.origin)!} items={() => ORIGINS.map(([css, name]) => choice(name, css === place.origin, () => set({ origin: css })))} />
      : <NumberField label="Origin" value={place.origin} {...text} onCommit={origin => set({ origin })} />)}
  </div>;
}

// Picks an image and uploads it to the file's asset folder; `done` gets its `assets/...` path.
export function uploadImage(file: string, done: (url: string) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = IMAGE_ACCEPT;
  input.onchange = async () => {
    const image = input.files?.[0];
    if (!image) return;
    const response = await fetch(`/files/${encodeURIComponent(file)}/assets`, { method: 'POST', headers: { 'content-type': uploadMime(image) }, body: image });
    const result = await response.json() as { url?: string; error?: string };
    if (!result.url) { console.warn(result.error); return; }
    done(result.url);
  };
  input.click();
}
// Adds the image as the top fill row, or puts it in row `index`.
const pickImage = (file: string, node: Node, index?: number) => uploadImage(file, url => {
  const layer: Layer = { type: 'image', url: `url("${url}")` }, place = { size: 'cover', position: 'center', repeat: 'no-repeat' };
  apply(() => index === undefined ? addFill(node, layer, place) : editFill(node, index, layer, place));
});

function FillRows({ ctx, node, rows, title = 'Fill', extra }: { ctx: Ctx; node: Node; rows: FillRow[]; title?: string; extra?: React.ReactNode }) {
  const { file } = useEditor();
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [open, setOpen] = useState<{ index: number; anchor: DOMRect } | null>(null);
  const dot = byAgent(ctx, 'background');
  const items: MenuItem[] = [
    { label: 'Solid', icon: Square, onSelect: () => apply(() => addFill(node, { type: 'solid', color: '#FFFFFF' })) },
    { label: 'Gradient', icon: Blend, onSelect: () => apply(() => addFill(node, { type: 'gradient', gradient: { kind: 'linear', angle: 180, positioned: false, stops: [{ color: '#FFFFFF', at: 0 }, { color: '#000000', at: 100 }] } })) },
    { label: 'Image', icon: ImageIcon, onSelect: () => pickImage(file, node) },
    ...(node.type === 'frame' && !node.shader ? [{ label: 'Shader', icon: Sparkles, onSelect: () => setShader(node, SHADER_DEFAULT) }] : []),
  ];
  const [kind, setKind] = useState<{ index: number; anchor: DOMRect } | null>(null);
  const edit = (index: number, layer: Layer, place?: Place) => apply(() => editFill(node, index, layer, place));
  const move = (from: number, to: number) => apply(() => moveFill(node, from, to));
  const drag = useReorder(rows.length, move);
  const openRow = open && rows[open.index]?.on ? rows[open.index] : null;
  const current = openRow?.layer.type === 'gradient' ? openRow.layer : null;
  const label = (row: FillRow) => row.layer.type === 'image' ? row.layer.url.replace(/^url\(\s*["']?|["']?\s*\)$/g, '').split('/').pop() : row.layer.type === 'gradient' ? KIND_LABEL[row.layer.gradient.kind] : 'Gradient';
  // The row's type switch converts in place; moving up and down is the keyboard path for reordering.
  const kindItems = (i: number): MenuItem[] => { const type = rows[i].layer.type; return [
    choice('Solid', type === 'solid', () => type !== 'solid' && edit(i, convertLayer(rows[i].layer, 'solid')), Square),
    choice('Gradient', type === 'gradient', () => type !== 'gradient' && edit(i, convertLayer(rows[i].layer, 'gradient')), Blend),
    choice('Image', type === 'image', () => pickImage(file, node, i), ImageIcon),
    ...(node.type === 'frame' && !node.shader ? [choice('Shader', false, () => void run({ name: 'batch', args: { operations: [
      { name: 'setStyles', args: removeFill(node, i) }, { name: 'setShader', args: { ids: [node.id], shader: SHADER_DEFAULT } }] } }), Sparkles)] : []),
    'separator',
    { label: 'Move up', icon: ArrowUp, disabled: i === 0, onSelect: () => move(i, i - 1) },
    { label: 'Move down', icon: ArrowDown, disabled: i === rows.length - 1, onSelect: () => move(i, i + 1) },
  ]; };
  const TYPE_ICON = { solid: Square, gradient: Blend, image: ImageIcon, raw: Blend } as const;
  return <>
    {rows.length || node.shader || extra ? <Section title={title} onAdd={setMenu}>
      <div className="ins-rows" ref={drag.list}>
        {node.shader && <ShaderRows node={node} shader={node.shader} />}
        {rows.map((row, i) => { const { layer } = row; const { className = '', ...reorder } = drag.row(i) as { className?: string };
          return <div key={i} className={`ins-row${row.on ? '' : ' is-off'}${className}`} {...reorder}>
          {drag.grip(i)}
          {layer.type === 'solid' ? (() => {
            const token = TOKEN.exec(layer.color)?.[1];
            const literal = token ? ctx.doc.tokens[token] ?? '' : layer.color;
            return <FillColour label="Fill" value={literal} token={token} dot={overRing(ctx.single, 'background') ?? dot} doc={ctx.doc} live={row.on}
              onCommit={css => edit(i, { type: 'solid', color: css })} bindTo={name => editFill(node, i, { type: 'solid', color: `var(${name})` })}
              onDetach={() => literal && edit(i, { type: 'solid', color: literal })} />;
          })() : <FieldButton className="ins-field ins-row-main" dot={!!dot} lead={<Swatch image={layer.type === 'image'} background={layerCss(layer)} />} label={label(row)}
            value={layer.type === 'gradient' && layer.gradient.kind !== 'radial' ? `${layer.gradient.angle}°` : undefined} aria-label={`${label(row)}, edit`}
            aria-haspopup="dialog" aria-expanded={open?.index === i} disabled={!row.on} title={layer.type === 'image' ? layer.url : layer.type === 'raw' ? layer.css : undefined} {...drag.keys(i)}
            onClick={event => { if (drag.clicked()) setOpen(open?.index === i ? null : { index: i, anchor: event.currentTarget.getBoundingClientRect() }); }} />}
          <Tooltip label="Fill type"><IconButton icon={TYPE_ICON[layer.type]} label={`Fill ${i + 1} type`} aria-haspopup="menu" aria-expanded={kind?.index === i}
            onClick={event => setKind(kind?.index === i ? null : { index: i, anchor: event.currentTarget.getBoundingClientRect() })} /></Tooltip>
          <Eye_ on={row.on} label="fill" onToggle={() => apply(() => toggleFill(node, i))} />
          <Remove label="fill" onRemove={() => { setOpen(null); apply(() => removeFill(node, i)); }} />
        </div>; })}
        {extra}
      </div>
    </Section> : <Section title={title} empty onAdd={setMenu} />}
    {menu && <Menu anchor={menu} align="end" label="Add fill" items={items} onClose={() => setMenu(null)} />}
    {kind && rows[kind.index] && <Menu anchor={kind.anchor} align="end" label="Fill type" items={kindItems(kind.index)} onClose={() => setKind(null)} />}
    {current &&<GradientDetail gradient={current.gradient} anchor={open!.anchor} tokens={ctx.doc.tokens} onClose={() => setOpen(null)}
      onChange={gradient => edit(open!.index, { type: 'gradient', gradient })}>
      <PlaceFields place={openRow!.place} onChange={place => edit(open!.index, openRow!.layer, place)} />
    </GradientDetail>}
    {openRow && !current && <Popover anchor={open!.anchor} label={title} onClose={() => setOpen(null)}>
      <div className="ins-pop-head"><h3 className="ins-title">{openRow.layer.type === 'image' ? 'Image' : 'Gradient'}</h3></div>
      {openRow.layer.type === 'raw' && <NumberField label="Layer" value={openRow.layer.css} className="is-wide" {...text} onCommit={css => edit(open!.index, { type: 'raw', css })} />}
      <PlaceFields place={openRow.place} onChange={place => edit(open!.index, openRow.layer, place)} />
    </Popover>}
  </>;
}

const SHADER_KINDS: [Shader['kind'], string][] = [['mesh', 'Mesh'], ['grain', 'Grain'], ['waves', 'Waves'], ['dots', 'Dots']];
const setShader = (node: Node, shader: Shader | null) => void run({ name: 'setShader', args: { ids: [node.id], shader } });
// A bounded decimal field: typed, stepped and scrubbed in `unit` steps, clamped to [lo, hi].
const decimal = ([lo, hi]: readonly [number, number], unit: number) => {
  const fit = (n: number) => String(Math.min(hi, Math.max(lo, Math.round(n / unit) * unit)).toFixed(2).replace(/\.?0+$/, ''));
  return { format: (css: string) => css, parse: (text: string) => Number.isFinite(parseFloat(text)) ? fit(parseFloat(text)) : null, stepBy: (css: string, delta: number) => fit(Number(css) + delta * unit) };
};

// Shader: kind, 2 to 4 colours (written as hex), speed and scale; each change is one setShader.
function ShaderRows({ node, shader }: { node: Node; shader: Shader }) {
  const edit = (next: Partial<Shader>) => setShader(node, { ...shader, ...next });
  const hex = (css: string) => { const colour = readColour(css); return colour && formatCss(colour.rgb, colour.alpha, 'hex', 'srgb'); };
  const { file } = useEditor();
  const [kind, setKind] = useState<DOMRect | null>(null);
  // Leaving the shader puts its colours into a fill row; one batch, one undo step.
  const swap = (layer: Layer, place?: Place) => void run({ name: 'batch', args: { operations: [
    { name: 'setShader', args: { ids: [node.id], shader: null } }, { name: 'setStyles', args: addFill(node, layer, place) }] } });
  const gradient = () => { const g = convertLayer({ type: 'solid', color: shader.colors[0] }, 'gradient') as Extract<Layer, { type: 'gradient' }>;
    return { ...g, gradient: { ...g.gradient, stops: g.gradient.stops.map((stop, i) => ({ ...stop, color: shader.colors[i] })) } }; };
  return <>
    <div className="ins-row">
      <Select label="Shader kind" lead={Sparkles} className="ins-row-main" value={SHADER_KINDS.find(([kind]) => kind === shader.kind)?.[1] ?? 'Mesh'}
        items={() => SHADER_KINDS.map(([kind, name]) => choice(name, kind === shader.kind, () => kind !== shader.kind && edit({ kind })))} />
      <Tooltip label="Fill type"><IconButton icon={Sparkles} label="Shader fill type" aria-haspopup="menu" aria-expanded={!!kind} onClick={event => setKind(kind ? null : event.currentTarget.getBoundingClientRect())} /></Tooltip>
      {kind && <Menu anchor={kind} align="end" label="Fill type" onClose={() => setKind(null)} items={[
        choice('Solid', false, () => swap({ type: 'solid', color: shader.colors[0] }), Square),
        choice('Gradient', false, () => swap(gradient()), Blend),
        choice('Image', false, () => uploadImage(file, url => swap({ type: 'image', url: `url("${url}")` }, { size: 'cover', position: 'center', repeat: 'no-repeat' })), ImageIcon),
        choice('Shader', true, () => {}, Sparkles)]} />}
      <Tooltip label="Add colour"><IconButton icon={Plus} label="Add shader colour" disabled={shader.colors.length >= 4} onClick={() => edit({ colors: [...shader.colors, shader.colors.at(-1)!] })} /></Tooltip>
      <Remove label="shader" onRemove={() => setShader(node, null)} />
    </div>
    {shader.colors.map((color, i) => <div key={i} className="ins-row">
      <ColorField label={`Shader colour ${i + 1}`} value={color} tokens={{}} onBind={() => {}}
        onCommit={css => { const next = hex(css); if (next && next !== color) edit({ colors: shader.colors.map((c, k) => k === i ? next : c) }); }} />
      <Remove label={`shader colour ${i + 1}`} disabled={shader.colors.length <= 2} onRemove={() => edit({ colors: shader.colors.filter((_, k) => k !== i) })} />
    </div>)}
    <div className="ins-grid">
      <NumberField label="Shader speed" lead="S" value={String(shader.speed)} {...decimal(SPEED, 0.1)} onCommit={css => edit({ speed: Number(css) })} />
      <NumberField label="Shader scale" lead="Z" value={String(shader.scale)} {...decimal(SCALE, 0.05)} onCommit={css => edit({ scale: Number(css) })} />
    </div>
  </>;
}

// Gradient popover: type, stop bar (click adds, drag moves, one commit per drag), angle, and the stop list.
function GradientDetail({ gradient, anchor, tokens, onClose, onChange, children }: { gradient: Gradient; anchor: DOMRect; tokens: Record<string, string>; onClose: () => void; onChange: (next: Gradient) => void; children?: React.ReactNode }) {
  const [selected, setSelected] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const stops = gradient.stops.map((stop, i) => i === selected && drag !== null ? { ...stop, at: drag } : stop);
  const at = Math.min(selected, stops.length - 1);
  // Stop edits write positions from then on; the list is kept in order and the selection follows its stop.
  const setStops = (next: Stop[], keep: Stop) => {
    const sorted = [...next].sort((a, b) => a.at - b.at);
    setSelected(sorted.indexOf(keep));
    onChange({ ...gradient, positioned: true, stops: sorted });
  };
  const percent = (clientX: number) => { const box = bar.current!.getBoundingClientRect(); return Math.round(Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * 100); };
  const addAt = (position: number) => {
    const near = stops.reduce((best, stop) => Math.abs(stop.at - position) < Math.abs(best.at - position) ? stop : best);
    const stop = { color: near.color, at: position };
    setStops([...stops, stop], stop);
  };
  const grab = (event: React.PointerEvent<HTMLButtonElement>, i: number) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    setSelected(i);
    const el = event.currentTarget, x = event.clientX;
    el.setPointerCapture(event.pointerId);
    let moved: number | null = null;
    const move = (e: PointerEvent) => { if (moved === null && Math.abs(e.clientX - x) < 2) return; moved = percent(e.clientX); setDrag(moved); };
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      setDrag(null);
      if (moved === null) return;
      const stop = { ...gradient.stops[i], at: moved };
      setStops(gradient.stops.map((item, k) => k === i ? stop : item), stop);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  const editStop = (i: number, next: Partial<Stop>) => { const stop = { ...stops[i], ...next }; setStops(stops.map((item, k) => k === i ? stop : item), stop); };
  const preview = gradientCss({ kind: 'linear', angle: 90, positioned: true, stops });
  return <Popover anchor={anchor} label="Gradient" onClose={onClose} className="ins-gradient">
    <Segmented row className="ins-gradient-kinds" label="Gradient type" value={gradient.kind} options={(['linear', 'radial', 'conic'] as const).map(kind => ({ value: kind, label: KIND_LABEL[kind] }))}
      onChange={kind => kind !== gradient.kind && onChange({ ...gradient, kind, shape: undefined, angle: kind === 'linear' ? 180 : 0 })} />
    <div className="ins-gradient-body">
      <div ref={bar} className="ins-stopbar" style={{ background: preview }} onPointerDown={event => { if (event.button === 0 && event.target === event.currentTarget) addAt(percent(event.clientX)); }}>
        {stops.map((stop, i) => <button key={i} type="button" className={`ins-stop${i === at ? ' is-selected' : ''}`} style={{ left: `${stop.at}%`, background: stop.color }}
          aria-label={`Stop ${i + 1}, ${Math.round(stop.at)}%`} aria-pressed={i === at} onPointerDown={event => grab(event, i)} />)}
      </div>
      {gradient.kind !== 'radial' && <NumberField label="Angle" lead={RotateCw} value={`${gradient.angle}deg`} format={css => `${parseFloat(css)}°`}
        parse={text => Number.isFinite(parseFloat(text)) ? `${parseFloat(text)}deg` : null} onCommit={css => onChange({ ...gradient, angle: parseFloat(css) })} />}
      <div className="ins-stops-head"><span className="ins-pair-label">Stops</span>
        <Tooltip label="Add stop"><IconButton icon={Plus} label="Add stop" onClick={() => addAt(Math.round(((stops[at]?.at ?? 0) + (stops[at + 1]?.at ?? 100)) / 2))} /></Tooltip>
      </div>
      <div className="ins-rows">
        {stops.map((stop, i) => { const token = TOKEN.exec(stop.color)?.[1]; return <div key={i} className={`ins-row ins-stop-row${i === at ? ' is-selected' : ''}`} onPointerDownCapture={() => setSelected(i)}>
          <ColorField label={`Stop ${i + 1}`} value={token ? tokens[token] ?? '' : stop.color} token={token} tokens={tokens}
            onCommit={color => editStop(i, { color })} onBind={name => editStop(i, { color: `var(${name})` })} onDetach={() => token && tokens[token] && editStop(i, { color: tokens[token] })}>
            <StopPosition value={stop.at} label={`Stop ${i + 1} position`} onCommit={value => editStop(i, { at: value })} />
          </ColorField>
          <Remove label={`stop ${i + 1}`} disabled={stops.length <= 2} onRemove={() => { setSelected(0); onChange({ ...gradient, positioned: true, stops: stops.filter((_, k) => k !== i) }); }} />
        </div>; })}
      </div>
      {children}
    </div>
  </Popover>;
}

function StopPosition({ value, label, onCommit }: { value: number; label: string; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => { setDraft(null); const n = parseFloat(text); if (Number.isFinite(n) && n !== value) onCommit(Math.min(100, Math.max(0, n))); };
  return <input className="mono ins-color-alpha" aria-label={label} value={draft ?? `${Math.round(value * 100) / 100}%`} spellCheck={false}
    onChange={event => setDraft(event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.stopPropagation(); setDraft(null); } }}
    onBlur={event => draft !== null && commit(event.currentTarget.value)} />;
}
