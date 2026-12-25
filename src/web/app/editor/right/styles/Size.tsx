import { useState, type ReactNode } from 'react';
import { Check, ChevronDown, Maximize2, Minus, MoveHorizontal, Percent, RotateCw, Ruler, Scan, Shrink, Type } from 'lucide-react';
import { expand, ONE } from '../../../../inspect/box.ts';
import { authored, write, type Extra } from '../../../../inspect/model.ts';
import { parseTransform, readKind, writeKind, type Kind } from '../../../../inspect/transform.ts';
import { percentOf, readSize, sizeLabel, writeSize, type Axis } from '../../../../inspect/size.ts';
import type { Node, Style } from '../../../../../shared/types.ts';
import { resolved, tokenLiteral, tokensOf, useTokenField } from './Tokens.tsx';
import { IconTile, Row } from '../../../ui/controls.tsx';
import { Menu } from '../../../ui/Menu.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { choice, livePreview, NumberField, Select } from './NumberField.tsx';
import { apply, field, RANGED, title, type Ctx } from './context.ts';
import { formatNumber, parseNumber } from './logic.ts';

// A number control bound to one model control id.
export function Num({ ctx, id, lead, property, ...rest }: { ctx: Ctx; id: string; lead: string | typeof Type; property: string } & Partial<React.ComponentProps<typeof NumberField>>) {
  const value = field(ctx, id);
  return <NumberField label={rest.label ?? title(property)} lead={lead} value={value.value} mixed={value.mixed} dot={value.byAgent}
    onCommit={css => apply(() => write(id, css, ctx.nodes, ctx.facts))} onPreview={ctx.range && RANGED[id] ? undefined : livePreview(ctx.ids, [property])} {...rest} />;
}

const MODES = [{ mode: 'fixed', label: 'Fixed', icon: Ruler }, { mode: 'hug', label: 'Hug', icon: Shrink }, { mode: 'fill', label: 'Fill', icon: MoveHorizontal }, { mode: 'relative', label: 'Relative', icon: Percent }] as const;
// Width presets when the document has no --container-* tokens.
const CONTAINERS = [['3xs', 256], ['2xs', 288], ['xs', 320], ['sm', 384], ['md', 448], ['lg', 512], ['xl', 576], ['2xl', 672], ['3xl', 768], ['4xl', 896], ['5xl', 1024], ['6xl', 1152], ['7xl', 1280]] as const;
const CONTAINER = '--container-';

// The parent's content box on one axis: its border box minus borders, and minus padding unless the node is absolute (padding box).
function content(ctx: Ctx, axis: Axis): number {
  const computed = ctx.facts.computed?.[ctx.facts.parent?.id ?? ''];
  if (!computed) return 0;
  const sides = axis === 'width' ? ['left', 'right'] : ['top', 'bottom'];
  const padding = authored(ctx.single!, 'position') === 'absolute' ? [0, 0, 0, 0] : expand(computed.padding ?? '') ?? [0, 0, 0, 0];
  return (Number.parseFloat(computed[axis]) || 0) - sides.reduce((sum, side) => sum + (Number.parseFloat(computed[`border-${side}-width`]) || 0), 0) - (axis === 'width' ? padding[1] + padding[3] : padding[0] + padding[2]);
}

// Width only: the container tokens (or presets) under the size modes; a scrolling list of name and px.
function Containers({ ctx, close }: { ctx: Ctx; close: () => void }) {
  const node = ctx.single!, parent = ctx.facts.parent;
  const tokens = tokensOf(ctx.doc, CONTAINER);
  const current = authored(node, 'width');
  const rows = tokens.length
    ? tokens.map(([name, value]) => ({ key: name, label: name.slice(CONTAINER.length), value: resolved(ctx.doc, value), checked: current === `var(${name})`,
      pick: () => ({ ...writeSize(node, parent, 'width', 'fixed', 0), set: [['width', `var(${name})`]] as Style[] }) }))
    : CONTAINERS.map(([label, px]) => ({ key: label, label, value: String(px), checked: current === `${px}px`, pick: () => writeSize(node, parent, 'width', 'fixed', px) }));
  const keys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    buttons[Math.max(0, Math.min(buttons.length - 1, buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  };
  return <div className="ins-containers">
    <div className="ins-containers-head">Container</div>
    <div className="ins-containers-list" onKeyDown={keys}>
      {rows.map(row => <Row key={row.key} size="small" label={row.label} aria-pressed={row.checked} onClick={() => { close(); apply(row.pick); }}
        trailing={<><span className="mono">{row.value}</span><span className="menu-check">{row.checked && <Check size={12} strokeWidth={1.5} aria-hidden />}</span></>} />)}
    </div>
  </div>;
}

// W and H show the outer size. On a content-box layer the CSS size excludes borders and padding, so they come off a typed px.
function innerSize(ctx: Ctx, node: Node, axis: Axis, css: string): string {
  const computed = ctx.facts.computed?.[node.id], px = /^(\d*\.?\d+)px$/.exec(css);
  if (!px || computed?.['box-sizing'] !== 'content-box') return css;
  const sides = axis === 'width' ? ['left', 'right'] : ['top', 'bottom'], padding = expand(computed.padding ?? '') ?? [0, 0, 0, 0];
  const edges = sides.reduce((sum, side) => sum + (Number.parseFloat(computed[`border-${side}-width`]) || 0), axis === 'width' ? padding[1] + padding[3] : padding[0] + padding[2]);
  return `${Math.max(0, Number(px[1]) - edges)}px`;
}

function SizeMode({ ctx, axis }: { ctx: Ctx; axis: Axis }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const node = ctx.single!, parent = ctx.facts.parent;
  const current = readSize(node, parent, axis);
  const pixels = Math.round(ctx.facts.boxes?.[node.id]?.[axis] ?? 0);
  const amount = (mode: string) => mode === 'relative' ? percentOf(Number.parseFloat(ctx.facts.computed?.[node.id]?.[axis] ?? '') || pixels, content(ctx, axis)) : pixels;
  const close = () => setAnchor(null);
  return <>
    <IconTile icon={ChevronDown} className="ins-chevron-button" label={`${title(axis)} sizing`} aria-haspopup="menu" aria-expanded={!!anchor}
      onClick={event => setAnchor(anchor ? null : (event.currentTarget.closest('.ins-field') as HTMLElement).getBoundingClientRect())} />
    {anchor && <Menu anchor={anchor} label={`${title(axis)} sizing`} onClose={close} className={axis === 'width' ? 'ins-size-menu' : ''}
      items={[...MODES.filter(item => item.mode !== 'fill' && item.mode !== 'relative' || parent).map(item => {
        const row = choice(item.label, current === item.mode, () => apply(() => writeSize(node, parent, axis, item.mode, amount(item.mode))), item.icon);
        return item.mode === 'relative' && row !== 'separator' && !('content' in row) ? { ...row, trailing: <><span className="mono menu-hint">%</span>{row.trailing}</> } : row;
      }), 'separator',
        ...(['min', 'max'] as const).map(bound => choice(`${title(bound)} ${axis}`, !!authored(node, `${bound}-${axis}`),
          () => apply(() => write(`${bound}-${axis}`, `${pixels}px`, ctx.nodes, ctx.facts)), bound === 'min' ? Scan : Maximize2)),
        ...(axis === 'width' ? ['separator' as const, { label: 'Container', content: <Containers ctx={ctx} close={close} /> }] : [])]} />}
  </>;
}

// W / H: a relative size shows and edits its percent; a width bound to a --container-* token shows the chip.
export function Size({ ctx, axis }: { ctx: Ctx; axis: Axis }) {
  const { single } = ctx;
  const value = field(ctx, axis);
  const mode = single ? readSize(single, ctx.facts.parent, axis) : 'fixed';
  const relative = mode === 'relative';
  const node = single ?? ctx.nodes[0], preview = livePreview(ctx.ids, [axis]);
  // Fill / Fit read as the mode; a scrubbed, stepped or typed number makes the size fixed.
  const label = !value.mixed && !value.token ? sizeLabel(mode) : null;
  const token = axis === 'width' && value.token?.startsWith(CONTAINER) ? value.token : undefined, own = token ? tokenLiteral(ctx.doc, token) : '';
  const bound = useTokenField(ctx.doc, CONTAINER, { label: title(axis), token, literal: own || value.value,
    onBind: name => apply(() => ({ ...writeSize(node, ctx.facts.parent, 'width', 'fixed', 0), set: [['width', `var(${name})`]] as Style[] })),
    onDetach: () => apply(() => write('width', own || value.value, ctx.nodes, ctx.facts)),
    parse: text => { const css = parseNumber(text); return /^\d*\.?\d+px$/.test(css) ? css : null; }, onUse: css => apply(() => write(axis, css, ctx.nodes, ctx.facts)) });
  return <>{bound.popup}<Num ctx={ctx} id={axis} lead={axis === 'width' ? 'W' : 'H'} property={axis} label={title(axis)} min={0}
    {...(single && { onCommit: (css: string) => apply(() => write(axis, innerSize(ctx, single, axis, css), ctx.nodes, ctx.facts)), onPreview: (css: string | null) => preview(css && innerSize(ctx, single, axis, css)) })}
    trailing={single && <SizeMode ctx={ctx} axis={axis} />} className={single ? 'has-chevron' : ''}
    {...(bound.token ? { token: bound.token, onToken: bound.onToken, tokenValue: bound.tokenValue } : {})}
    {...(label ? { format: (css: string) => css === value.value ? label : formatNumber(css), parse: (text: string) => /^(fill|fit)$/i.test(text.trim()) ? null : parseNumber(text) } : {})}
    {...(relative ? { value: authored(single!, axis), parse: (text: string) => { const n = Number(text.replace('%', '').trim()); return text.trim() && Number.isFinite(n) && n >= 0 ? `${n}%` : null; } } : {})} /></>;
}

// Rotation in degrees; shared by Layout and Position.
export const rotation = { format: (css: string) => `${formatNumber(css.replace(/deg$/, '') || '0')}°`,
  parse: (text: string) => { const n = Number(text.replace(/°|deg/g, '').trim()); return Number.isFinite(n) ? (n ? `${n}deg` : '') : null; },
  stepBy: (css: string, delta: number) => { const n = Math.round((Number.parseFloat(css || '0') + delta) * 100) / 100; return n ? `${n}deg` : ''; } };

// Min and Max rows (W and H each): a row shows once either of its two is set; "-" is unset; its remove clears both. Single node only.
export function MinMax({ ctx }: { ctx: Ctx }) {
  const bound = (property: string, lead: string, remove?: ReactNode) => <Num {...(remove ? { trailing: remove, className: 'has-split' } : {})} ctx={ctx} id={property} lead={lead} property={property} label={title(property)} min={0}
    format={css => css ? formatNumber(css) : '-'} parse={text => text.trim() === '-' ? '' : /^\d*\.?\d+$/.test(text.trim()) ? `${Number(text)}px` : ONE.test(text.trim()) && text.trim() !== 'auto' ? text.trim() : null} />;
  return <>{(['min', 'max'] as const).map(edge => {
    const pair = [`${edge}-width`, `${edge}-height`];
    if (!pair.some(property => authored(ctx.single!, property))) return null;
    return <div key={edge} className="ins-extra is-wide"><span className="ins-extra-label">{title(edge)}</span>{bound(pair[0], 'W')}
      {bound(pair[1], 'H', <RemoveTile label={`Remove ${edge} size`} onRemove={() => apply(() => ({ ids: ctx.ids, remove: pair }))} />)}</div>;
  })}</>;
}

// The remove in a control's trailing slot (extra rows): a tile on the trailing-icon line.
export const RemoveTile = ({ label, onRemove }: { label: string; onRemove: () => void }) => <Tooltip label="Remove">
  <IconTile icon={Minus} className="ins-remove" label={label} onClick={onRemove} />
</Tooltip>;
// A labelled row on the thirds: label in column 1, one control across columns 2 and 3, the remove (if any) inside its trailing slot.
export const LabelRow = ({ label, remove, children }: { label: string; remove?: ReactNode; children: ReactNode }) => <div className="ins-extra is-wide">
  <span className="ins-extra-label">{label}</span>
  <div className="ins-extra-control">{children}{remove}</div>
</div>;

// Lengths where a bare number means px; other extras keep what is typed.
const LENGTH_EXTRAS = ['layoutGap', 'flexBasis', 'textIndent'];
// One authored-only property as a labelled row: a select over its values, else free CSS text. The minus removes it.
export function ExtraRow({ ctx, extra }: { ctx: Ctx; extra: Extra }) {
  const value = authored(ctx.single!, extra.property);
  const set = (next: string) => apply(() => write(extra.id, next, ctx.nodes, ctx.facts));
  if (extra.id === 'transform' && parseTransform(value)) return <TransformRows ctx={ctx} value={value} />;
  return <LabelRow label={extra.label} remove={<RemoveTile label={`Remove ${extra.label.toLowerCase()}`} onRemove={() => set('')} />}>
    {extra.values
      ? <Select label={extra.label} value={title(value)} items={() => extra.values!.map(next => choice(title(next), next === value, () => set(next)))} />
      : <NumberField label={extra.label} value={value} format={LENGTH_EXTRAS.includes(extra.id) ? formatNumber : css => css} onPreview={livePreview(ctx.ids, [extra.property])} onCommit={set}
        parse={text => { const t = text.trim(); return LENGTH_EXTRAS.includes(extra.id) && /^-?\d*\.?\d+$/.test(t) ? `${Number(t)}px` : t || null; }} />}
  </LabelRow>;
}

const KIND_LABEL: Record<Kind, string> = { offset: 'Offset', scale: 'Scale', rotate: 'Rotate', skew: 'Skew' };
// A bare number is px for an offset, unitless for scale, degrees for rotate and skew.
const kindParse = (kind: Kind) => (text: string) => { const t = text.trim(); if (!t) return null; return /^-?\d*\.?\d+$/.test(t) ? (kind === 'offset' ? `${Number(t)}px` : kind === 'scale' ? String(Number(t)) : `${Number(t)}deg`) : t; };
// `transform` read as one row per function, in the authored order; each edit rewrites that function in place.
function TransformRows({ ctx, value }: { ctx: Ctx; value: string }) {
  const fns = parseTransform(value)!;
  const set = (kind: Kind, pair: [string, string]) => apply(() => write('transform', writeKind(value, kind, pair), ctx.nodes, ctx.facts));
  const none = (kind: Kind): [string, string] => kind === 'scale' ? ['1', '1'] : kind === 'offset' ? ['0px', '0px'] : ['0deg', '0deg'];
  return <>{fns.map(fn => {
    const kind = fn.kind, [x, y] = readKind(fns, kind)!, label = KIND_LABEL[kind];
    const remove = <RemoveTile label={`Remove ${label.toLowerCase()}`} onRemove={() => set(kind, none(kind))} />;
    const part = (axis: 'X' | 'Y', current: string) => <NumberField label={`${label} ${axis}`} lead={axis} value={current} format={css => css} parse={kindParse(kind)}
      onCommit={css => set(kind, axis === 'X' ? [css, y] : [x, css])} {...(axis === 'Y' ? { trailing: remove, className: 'has-split' } : {})} />;
    if (kind === 'rotate') return <LabelRow key={kind} label={label} remove={remove}>
      <NumberField label={label} lead={RotateCw} value={x} format={css => css} parse={kindParse(kind)} onCommit={css => set(kind, [css, css])} />
    </LabelRow>;
    return <div key={kind} className="ins-extra is-wide"><span className="ins-extra-label">{label}</span>{part('X', x)}{part('Y', y)}</div>;
  })}</>;
}
