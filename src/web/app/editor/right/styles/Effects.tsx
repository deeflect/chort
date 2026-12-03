import { useState } from 'react';
import { Trash2, Type } from 'lucide-react';
import type { Node } from '../../../../../shared/types.ts';
import { addEffect, addFilter, effectProperty, effects, FILTER_NAMES, filterAmount, filterUnit, knownFilter, moveEffect, removeEffect, splitFns, toggleEffect, writeEffect,
  type EffectRow, type FilterGroup, type FilterName, type ShadowValue } from '../../../../inspect/effects.ts';
import { IconButton, Slider, Swatch } from '../../../ui/controls.tsx';
import { Popover } from '../../../ui/Popover.tsx';
import { Menu, type MenuItem } from '../../../ui/Menu.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { ColorField } from './ColorField.tsx';
import { apply, type Ctx } from './context.ts';
import { NumberField } from './NumberField.tsx';
import { Section } from './Section.tsx';
import { byAgent, colourOf, Eye_, Remove, text, useReorder } from './rows.tsx';

type Shadow = Extract<EffectRow, { value: ShadowValue }>;
type Filter = Extract<EffectRow, { type: 'filter' }>;
const RAW_LABEL: Record<string, string> = { 'box-shadow': 'Shadow', 'text-shadow': 'Text shadow', filter: 'Filter', 'backdrop-filter': 'Backdrop filter' };
const SHADOW_LABEL = { 'drop-shadow': 'Shadow', 'inner-shadow': 'Inner shadow', 'text-shadow': 'Text shadow' } as const;

// Shadow (drop layers, text shadow), Inner shadow (inset layers) or Filters. Both shadow sections write the one box-shadow; each keeps the other's layers in place.
export function Effects({ part, ...ctx }: Ctx & { part: 'shadow' | 'inner' | 'filters' }) {
  const rows = effects(ctx.single!);
  return part === 'filters' ? <Filters ctx={ctx} rows={rows} /> : <Shadows ctx={ctx} rows={rows} inner={part === 'inner'} />;
}

function ShadowDetail({ node, row, anchor, onClose, tokens }: { node: Node; row: Shadow; anchor: DOMRect; onClose: () => void; tokens: Record<string, string> }) {
  const label = SHADOW_LABEL[row.type], shadow = row.value;
  const edit = (value: ShadowValue) => apply(() => writeEffect(node, row.key, value));
  return <Popover anchor={anchor} label={label} onClose={onClose}>
    <div className="ins-pop-head"><h3 className="ins-title">{label}</h3>
      <Tooltip label="Remove"><IconButton icon={Trash2} label={`Remove ${label.toLowerCase()}`} onClick={() => { onClose(); apply(() => removeEffect(node, row.key)); }} /></Tooltip>
    </div>
    <ColorField label="Shadow colour" value={shadow.color} tokens={tokens} className="is-wide"
      onCommit={css => edit({ ...shadow, color: css })} onBind={token => edit({ ...shadow, color: `var(${token})` })} />
    <div className="ins-grid">
      {(row.type === 'text-shadow' ? ['x', 'y', 'blur'] as const : ['x', 'y', 'blur', 'spread'] as const).map(key => <NumberField key={key}
        label={key === 'x' ? 'X' : key === 'y' ? 'Y' : key[0].toUpperCase() + key.slice(1)} lead={key[0].toUpperCase()} value={shadow[key]} min={key === 'blur' ? 0 : undefined}
        onCommit={css => edit({ ...shadow, [key]: css })} />)}
    </div>
  </Popover>;
}

const RawRow = ({ ctx, node, row }: { ctx: Ctx; node: Node; row: Extract<EffectRow, { type: 'raw' }> }) => <div className={`ins-row${row.on ? '' : ' is-off'}`}>
  <NumberField label={RAW_LABEL[row.value.property]} value={row.value.css} {...text} disabled={!row.on} dot={byAgent(ctx, row.value.property)}
    onCommit={css => apply(() => writeEffect(node, row.key, { ...row.value, css }))} />
  <span className="ins-row-spacer" />
  <Eye_ on={row.on} label={RAW_LABEL[row.value.property].toLowerCase()} onToggle={() => apply(() => toggleEffect(node, row.key))} />
  <Remove label={RAW_LABEL[row.value.property].toLowerCase()} onRemove={() => apply(() => removeEffect(node, row.key))} />
</div>;

function Shadows({ ctx, rows, inner }: { ctx: Ctx; rows: EffectRow[]; inner: boolean }) {
  const node = ctx.single!;
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [open, setOpen] = useState<{ key: string; anchor: DOMRect } | null>(null);
  const mine = (row: EffectRow) => inner ? row.type === 'inner-shadow' : row.type === 'drop-shadow' || row.type === 'text-shadow' || row.type === 'raw' && /shadow$/.test(row.value.property);
  const shown = rows.filter(mine);
  // Live layers of this kind reorder among themselves; a move targets the box-shadow index of the row it lands on.
  const live = shown.filter((row): row is Shadow => row.on && row.key.startsWith('shadow:'));
  const drag = useReorder(live.length, (from, to) => apply(() => moveEffect(node, live[from].key, Number(live[to].key.split(':')[1]))));
  const raw = (property: string) => rows.some(row => row.type === 'raw' && row.value.property === property);
  const text = node.type === 'text';
  const add = (anchor: DOMRect) => text && !inner ? setMenu(anchor) : apply(() => addEffect(node, inner ? 'inner-shadow' : 'drop-shadow'));
  const items: MenuItem[] = [
    { label: 'Shadow', disabled: raw('box-shadow'), onSelect: () => apply(() => addEffect(node, 'drop-shadow')) },
    { label: 'Text shadow', icon: Type, disabled: raw('text-shadow'), onSelect: () => apply(() => addEffect(node, 'text-shadow')) },
  ];
  const title = inner ? 'Inner shadow' : 'Shadow';
  const addDisabled = raw('box-shadow') && (inner || !text || raw('text-shadow'));
  const current = open && shown.find((row): row is Shadow => row.key === open.key && row.on && row.type !== 'raw');
  return <>
    {shown.length ? <Section title={title} onAdd={add} addDisabled={addDisabled}>
      <div className="ins-rows" ref={drag.list}>
        {shown.map(row => {
          if (row.type === 'raw') return <RawRow key={row.key} ctx={ctx} node={node} row={row} />;
          const shadow = row as Shadow, label = SHADOW_LABEL[shadow.type], at = live.indexOf(shadow), dot = byAgent(ctx, effectProperty(row));
          const { className = '', ...move } = drag.row(at) as { className?: string };
          return <div key={row.key} className={`ins-row${row.on ? '' : ' is-off'}${className}`} {...move}>
            {drag.grip(at)}
            <button type="button" className={`field field-row ins-field ins-row-main${dot ? ' has-dot' : ''}`} aria-label={`${label}, edit`} aria-haspopup="dialog"
              aria-expanded={open?.key === row.key} disabled={!row.on} {...drag.keys(at)}
              onClick={event => { if (drag.clicked()) setOpen(open?.key === row.key ? null : { key: row.key, anchor: event.currentTarget.getBoundingClientRect() }); }}>
              <Swatch background={colourOf(ctx, shadow.value.color).value || shadow.value.color} />
              <span className="ins-row-name">{label}</span>
              <span className="mono ins-row-value">{[shadow.value.x, shadow.value.y, shadow.value.blur].map(value => value.replace(/px$/, '')).join(' ')}</span>
              {dot && <span className="mark-dot" aria-hidden />}
            </button>
            <span className="ins-row-spacer" />
            <Eye_ on={row.on} label={label.toLowerCase()} onToggle={() => apply(() => toggleEffect(node, row.key))} />
            <Remove label={label.toLowerCase()} onRemove={() => { setOpen(null); apply(() => removeEffect(node, row.key)); }} />
          </div>;
        })}
      </div>
    </Section> : <Section title={title} empty onAdd={add} addDisabled={addDisabled} />}
    {menu && <Menu anchor={menu} align="end" label={`Add ${title.toLowerCase()}`} items={items} onClose={() => setMenu(null)} />}
    {current && <ShadowDetail node={node} row={current} anchor={open!.anchor} tokens={ctx.doc.tokens} onClose={() => setOpen(null)} />}
  </>;
}

const FILTER_LABEL: Record<FilterName, string> = { blur: 'Blur', brightness: 'Brightness', contrast: 'Contrast', grayscale: 'Grayscale', 'hue-rotate': 'Hue rotate', invert: 'Invert', saturate: 'Saturation', sepia: 'Sepia' };
const RANGE: Record<FilterName, [number, number]> = { blur: [0, 100], brightness: [0, 200], contrast: [0, 200], grayscale: [0, 100], 'hue-rotate': [0, 360], invert: [0, 100], saturate: [0, 200], sepia: [0, 100] };
const GROUP_LABEL: Record<FilterGroup, string> = { layer: 'Layer', backdrop: 'Backdrop' };

function FilterRow({ ctx, node, row }: { ctx: Ctx; node: Node; row: Filter }) {
  const dot = byAgent(ctx, effectProperty(row));
  const name = knownFilter(row.value) ? FILTER_LABEL[row.value.name] : row.value.name;
  const label = row.group === 'backdrop' ? `Backdrop ${name.toLowerCase()}` : name;
  const edit = (arg: string) => apply(() => writeEffect(node, row.key, { name: row.value.name, arg }));
  const tail = <>
    <Eye_ on={row.on} label={label.toLowerCase()} onToggle={() => apply(() => toggleEffect(node, row.key))} />
    <Remove label={label.toLowerCase()} onRemove={() => apply(() => removeEffect(node, row.key))} />
  </>;
  if (!knownFilter(row.value)) return <div className={`ins-row${row.on ? '' : ' is-off'}`}>
    <NumberField label={label} value={`${row.value.name}(${row.value.arg})`} {...text} disabled={!row.on} dot={dot}
      onCommit={css => { const fn = splitFns(css); if (fn?.length === 1) { const at = fn[0].indexOf('('); apply(() => writeEffect(node, row.key, { name: fn[0].slice(0, at), arg: fn[0].slice(at + 1, -1) })); } }} />
    {tail}
  </div>;
  const filter = row.value.name, unit = filterUnit(filter), amount = filterAmount(row.value), [lo, hi] = RANGE[filter];
  const shown = (n: number) => `${n}${unit}`;
  return <div className={`ins-filter${row.on ? '' : ' is-off'}`}>
    <div className="ins-row">
      <span className="ins-row-name ins-filter-name">{label}</span>
      <NumberField label={label} value={shown(amount)} className="ins-filter-value" disabled={!row.on} dot={dot} min={filter === 'hue-rotate' ? undefined : 0}
        format={css => `${parseFloat(css)}${unit === 'deg' ? '°' : unit}`}
        parse={value => { const n = parseFloat(value); return Number.isFinite(n) && (filter === 'hue-rotate' || n >= 0) ? shown(n) : null; }}
        stepBy={(css, delta) => { const n = Math.round((parseFloat(css) + delta) * 100) / 100; return shown(filter === 'hue-rotate' ? n : Math.max(0, n)); }}
        onCommit={css => edit(css)} />
      {tail}
    </div>
    <Slider label={label} value={amount} min={lo} max={hi} disabled={!row.on} onCommit={n => edit(shown(n))} />
  </div>;
}

function Filters({ ctx, rows }: { ctx: Ctx; rows: EffectRow[] }) {
  const node = ctx.single!;
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const shown = rows.filter(row => row.type === 'filter' || row.type === 'raw' && /filter$/.test(row.value.property))
    .sort((a, b) => Number(a.type === 'filter' && a.group === 'backdrop' || a.type === 'raw' && a.value.property === 'backdrop-filter') - Number(b.type === 'filter' && b.group === 'backdrop' || b.type === 'raw' && b.value.property === 'backdrop-filter'));
  // A filter written as anything but a list of functions (none, var()) is one raw row, and its group cannot add rows.
  const raw = (group: FilterGroup) => rows.some(row => row.type === 'raw' && row.value.property === (group === 'layer' ? 'filter' : 'backdrop-filter'));
  const items: MenuItem[] = (['layer', 'backdrop'] as const).map(group => ({ label: GROUP_LABEL[group], disabled: raw(group),
    submenu: FILTER_NAMES.map(name => ({ label: FILTER_LABEL[name], onSelect: () => apply(() => addFilter(node, group, name)) })) }));
  return <>
    {shown.length ? <Section title="Filters" onAdd={setMenu}>
      <div className="ins-rows">
        {shown.map(row => row.type === 'raw' ? <RawRow key={row.key} ctx={ctx} node={node} row={row} /> : <FilterRow key={row.key} ctx={ctx} node={node} row={row as Filter} />)}
      </div>
    </Section> : <Section title="Filters" empty onAdd={setMenu} />}
    {menu && <Menu anchor={menu} align="end" label="Add filter" items={items} onClose={() => setMenu(null)} />}
  </>;
}
