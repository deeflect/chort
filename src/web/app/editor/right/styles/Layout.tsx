import { useState } from 'react';
import { BoxSelect, AlignCenterHorizontal, AlignEndHorizontal, AlignStartHorizontal, SlidersHorizontal, UnfoldHorizontal, AlignHorizontalJustifyStart, AlignHorizontalSpaceAround, AlignHorizontalDistributeCenter, AlignVerticalJustifyStart, AlignVerticalSpaceAround, AlignVerticalDistributeCenter, AlignHorizontalJustifyCenter, AlignHorizontalSpaceBetween, AlignVerticalJustifyCenter, AlignVerticalSpaceBetween, ArrowDown, ArrowRight, Baseline, WrapText, RotateCw, SquareSquare, StretchHorizontal, UnfoldVertical } from 'lucide-react';
import { LONGHANDS } from '../../../../inspect/box.ts';
import { ALIGN_SELF, authored, bind, detach, isFlex, sections, shownExtras, write } from '../../../../inspect/model.ts';
import { tokenLiteral, useTokenField } from './Tokens.tsx';
import { pxOnly } from './rows.tsx';
import { Checkbox, IconButton, Segmented, ToggleGroup } from '../../../ui/controls.tsx';
import { Popover } from '../../../ui/Popover.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { Section } from './Section.tsx';
import { choice, NumberField, Select } from './NumberField.tsx';
import { apply, field, merge, title, type Ctx } from './context.ts';
import { useSides } from './Sides.tsx';
import { Transform } from './Position.tsx';
import { ExtraRow, LabelRow, MinMax, Num, rotation, Size } from './Size.tsx';

export function Layout(ctx: Ctx) {
  const { single, nodes, facts } = ctx;
  const artboard = !!single && !facts.parent;
  const position = field(ctx, 'position');
  const clip = field(ctx, 'clip');
  // Offsets from the first node's parent box; several nodes that differ read Mixed.
  const offsets = (axis: 'x' | 'y') => nodes.map(node => { const box = facts.boxes?.[node.id], parent = facts.parentBox; return box && parent ? `${Math.round(box[axis] - parent[axis])}px` : ''; });
  const offset = (axis: 'x' | 'y') => offsets(axis)[0];
  const offsetMixed = (axis: 'x' | 'y') => new Set(offsets(axis)).size > 1;
  // The Position section owns offsets and rotation for one absolute node.
  const pinned = sections(nodes, facts).includes('position');
  // Padding lives here off a flex frame (text buttons, plain frames); the Flex section owns it on one.
  const padding = useSides(ctx, 'padding', SquareSquare, 'Padding');
  const showPadding = !(single?.type === 'frame' && isFlex(single))
    && (nodes.every(node => node.type === 'text') || nodes.some(node => node.styles.some(([name]) => name === 'padding' || name.startsWith('padding-'))));
  // Margin shows only while a node authors one.
  const margin = useSides(ctx, 'margin', BoxSelect, 'Margin');
  const showMargin = nodes.some(node => node.styles.some(([name]) => LONGHANDS.margin.all.includes(name)));
  return <Section title="Layout">
    {!pinned && <div className="ins-thirds">
      {ctx.movable
        ? <><Num ctx={ctx} id="x" lead="X" property="left" label="X" /><Num ctx={ctx} id="y" lead="Y" property="top" label="Y" /></>
        : <><NumberField label="X" lead="X" value={offset('x')} mixed={offsetMixed('x')} disabled onCommit={() => {}} /><NumberField label="Y" lead="Y" value={offset('y')} mixed={offsetMixed('y')} disabled onCommit={() => {}} /></>}
      <Num ctx={ctx} id="rotate" lead={RotateCw} property="rotate" label="Rotation" {...rotation} />
    </div>}
    <div className="ins-thirds">
      <Size ctx={ctx} axis="width" />
      <Size ctx={ctx} axis="height" />
      {!pinned && single && <Transform ctx={ctx} />}
    </div>
    {showPadding && padding.main}
    {showPadding && padding.fields && <div className="ins-quad">{padding.fields}</div>}
    {showMargin && margin.main}
    {showMargin && margin.fields && <div className="ins-quad">{margin.fields}</div>}
    <div className="ins-thirds">
      {single && authored(single, 'align-self') && authored(single, 'align-self') !== 'stretch' && <LabelRow label="Align self"><Select label="Align self" lead={AlignCenterHorizontal} value={title(field(ctx, 'alignSelf').value.replace(/^flex-/, ''))}
        items={() => ['', ...ALIGN_SELF].map(value => choice(value ? title(value.replace(/^flex-/, '')) : 'Remove', value === authored(single, 'align-self'), () => apply(() => write('alignSelf', value, nodes, facts))))} /></LabelRow>}
      {single && authored(single, 'z-index') && <LabelRow label="Z index"><Num ctx={ctx} id="zIndex" lead="Z" property="z-index" label="Z index" format={css => css} parse={text => /^-?\d+$/.test(text.trim()) ? text.trim() : text.trim() ? null : ''} /></LabelRow>}
      {single && <MinMax ctx={ctx} />}
      {single && shownExtras(single, 'layout', facts.parent ?? null).map(extra => <ExtraRow key={extra.id} ctx={ctx} extra={extra} />)}
      <div className="ins-grid is-wide">
        {!artboard && <Checkbox label="Absolute" checked={!position.mixed && position.value === 'absolute'} dot={position.byAgent === true}
          onChange={on => apply(() => write('position', on ? 'absolute' : '', nodes, facts))} />}
        {nodes.every(node => node.type === 'frame') && <Checkbox label="Clip content" checked={!clip.mixed && (clip.value === 'hidden' || clip.value === 'clip')} dot={clip.byAgent === true}
          onChange={on => apply(() => write('clip', on ? 'hidden' : '', nodes, facts))} />}
      </div>
    </div>
  </Section>;
}

const ALIGNS = ['flex-start', 'center', 'flex-end'];
// -1 (no cell pressed) for values the grid cannot show, such as space-between; unset reads as start.
const at = (value: string) => ALIGNS.indexOf(!value || value === 'normal' || value === 'start' ? 'flex-start' : value === 'end' ? 'flex-end' : value);

export const FLEX = ['display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap', 'row-gap', 'column-gap'];

// "More options": cross-axis align with baseline, wrap mode, row and column gap, reverse order.
function FlexMore({ ctx, anchor, onClose }: { ctx: Ctx; anchor: DOMRect; onClose: () => void }) {
  const direction = field(ctx, 'direction').value || 'row';
  const reverse = direction.endsWith('-reverse');
  const items = field(ctx, 'items').value, justify = field(ctx, 'justify').value;
  const wrap = field(ctx, 'wrap').value || 'nowrap';
  const [row = '0', column = row] = (field(ctx, 'gap').computed ?? field(ctx, 'gap').value).trim().split(/\s+/).map(part => part === 'normal' ? '0' : part);
  const gap = (next: { row?: string; column?: string }) => apply(() => {
    const r = next.row ?? row, c = next.column ?? column;
    return { ids: ctx.ids, set: r === c ? [['gap', r]] : [['row-gap', r], ['column-gap', c]], remove: ['gap', 'row-gap', 'column-gap'] };
  });
  const spread = direction.startsWith('column') ? [AlignVerticalJustifyStart, AlignVerticalSpaceBetween, AlignVerticalSpaceAround, AlignVerticalDistributeCenter] : [AlignHorizontalJustifyStart, AlignHorizontalSpaceBetween, AlignHorizontalSpaceAround, AlignHorizontalDistributeCenter];
  const cross = (value: string) => value === 'start' ? 'flex-start' : value === 'end' ? 'flex-end' : value;
  return <Popover anchor={anchor} label="Flex options" onClose={onClose} className="ins-flex-more">
    <div className="ins-more-row">
      <span className="ins-more-label">Align</span>
      <Segmented row label="Align items" value={cross(items)} onChange={value => apply(() => write('items', value, ctx.nodes, ctx.facts))}
        options={[{ value: 'flex-start', icon: AlignStartHorizontal, label: 'Start' }, { value: 'center', icon: AlignCenterHorizontal, label: 'Centre' }, { value: 'flex-end', icon: AlignEndHorizontal, label: 'End' }, { value: 'stretch', icon: StretchHorizontal, label: 'Stretch' }, { value: 'baseline', icon: Baseline, label: 'Baseline' }]} />
    </div>
    <div className="ins-more-row">
      <span className="ins-more-label">Spread</span>
      <Segmented row label="Distribute" value={justify.startsWith('space-') ? justify : ''} onChange={value => apply(() => write('justify', value || 'flex-start', ctx.nodes, ctx.facts))}
        options={[{ value: '', icon: spread[0], label: 'Packed' }, { value: 'space-between', icon: spread[1], label: 'Space between' }, { value: 'space-around', icon: spread[2], label: 'Space around' }, { value: 'space-evenly', icon: spread[3], label: 'Space evenly' }]} />
    </div>
    <div className="ins-more-row">
      <span className="ins-more-label">Wrap</span>
      <Segmented row label="Wrap" value={wrap} onChange={value => apply(() => write('wrap', value === 'nowrap' ? '' : value, ctx.nodes, ctx.facts))}
        options={[{ value: 'nowrap', label: 'None' }, { value: 'wrap', label: 'Wrap' }, { value: 'wrap-reverse', label: 'Reverse' }]} />
    </div>
    <div className="ins-more-row">
      <span className="ins-more-label">Gap</span>
      <NumberField label="Row gap" lead={UnfoldVertical} value={row} min={0} onCommit={css => gap({ row: css })} />
      <NumberField label="Column gap" lead={UnfoldHorizontal} value={column} min={0} onCommit={css => gap({ column: css })} />
    </div>
    <div className="ins-more-divider" role="separator" />
    <Checkbox label="Reverse order" checked={reverse} onChange={on => apply(() => write('direction', `${direction.replace(/-reverse$/, '')}${on ? '-reverse' : ''}`, ctx.nodes, ctx.facts))} />
  </Popover>;
}

export function Flex(ctx: Ctx) {
  const flex = ctx.nodes.every(isFlex);
  const direction = field(ctx, 'direction').value;
  const column = direction.startsWith('column');
  const justifyValue = field(ctx, 'justify').value;
  const between = justifyValue === 'space-between';
  const justify = at(justifyValue), items = at(field(ctx, 'items').value);
  const wrap = field(ctx, 'wrap');
  const padding = useSides(ctx, 'padding', SquareSquare, 'Padding');
  const gap = field(ctx, 'gap');
  const gapOwn = gap.token ? tokenLiteral(ctx.doc, gap.token) : '';
  const gapToken = useTokenField(ctx.doc, 'spacing', { label: 'Gap', token: gap.token, literal: gapOwn || gap.value,
    onBind: name => apply(() => bind('gap', name, ctx.nodes)), onDetach: () => apply(() => gapOwn ? write('gap', gapOwn, ctx.nodes, ctx.facts) : detach('gap', ctx.nodes, ctx.facts)),
    parse: pxOnly, onUse: css => apply(() => write('gap', css, ctx.nodes, ctx.facts)) });
  const [more, setMore] = useState<DOMRect | null>(null);
  if (!flex) return <Section title="Flex" empty addLabel="Add flex" onAdd={() => apply(() => ({ ids: ctx.ids, set: [['display', 'flex']], remove: ['display'] }))} />;
  const set = (j: number, i: number) => apply(() => merge(write('justify', ALIGNS[j], ctx.nodes, ctx.facts), write('items', ALIGNS[i], ctx.nodes, ctx.facts)));
  const [Packed, Between] = column ? [AlignVerticalJustifyCenter, AlignVerticalSpaceBetween] : [AlignHorizontalJustifyCenter, AlignHorizontalSpaceBetween];
  const reverse = direction.endsWith('-reverse') ? '-reverse' : '';
  const actions = <Tooltip label="More options">
    <IconButton icon={SlidersHorizontal} label="More flex options" pressed={!!more} aria-expanded={!!more} onClick={event => setMore(more ? null : event.currentTarget.getBoundingClientRect())} />
  </Tooltip>;
  return <Section title="Flex" onRemove={() => apply(() => ({ ids: ctx.ids, remove: FLEX }))} removeLabel="Remove flex" actions={actions}>
    {more && <FlexMore ctx={ctx} anchor={more} onClose={() => setMore(null)} />}
    <div className="ins-flex">
      <div className="ins-pair">
        <Segmented row label="Direction" value={column ? 'column' : 'row'} onChange={value => apply(() => write('direction', `${value}${reverse}`, ctx.nodes, ctx.facts))}
          options={[{ value: 'column', icon: ArrowDown, label: 'Vertical' }, { value: 'row', icon: ArrowRight, label: 'Horizontal' }]} />
        <Tooltip label="Wrap"><div className="ins-wrap"><ToggleGroup label="Wrap" items={[{ icon: WrapText, label: 'Wrap', pressed: wrap.mixed ? 'mixed' : wrap.value.startsWith('wrap'),
          onClick: () => apply(() => write('wrap', wrap.value.startsWith('wrap') ? '' : 'wrap', ctx.nodes, ctx.facts)) }]} /></div></Tooltip>
      </div>
      <div className={`ins-align ${column ? 'is-column' : 'is-row'}${between ? ' is-between' : ''}`} role="grid" aria-label="Alignment">
        {between
          // Space between: one line of three cells on the cross axis; the pressed one draws the three spread bars.
          ? [0, 1, 2].map(i => <button key={i} type="button" className={`ins-align-cell${i === items ? ' is-active' : ''}`} aria-pressed={i === items}
              aria-label={`Space between ${title(ALIGNS[i])}`} onClick={() => apply(() => write('items', ALIGNS[i], ctx.nodes, ctx.facts))}>
              {i === items ? [0, 1, 2].map(bar => <span key={bar} className="ins-align-bar" />) : <span className="ins-align-dot" />}
            </button>)
          : [0, 1, 2].flatMap(row => [0, 1, 2].map(col => {
            const j = column ? row : col, i = column ? col : row;
            // Board 03: the whole cross-axis line at `items` draws bars; the pressed cell is the exact pair.
            const active = j === justify && i === items;
            return <button key={`${row}${col}`} type="button" className={`ins-align-cell${i === items ? ' is-active' : ''}`} aria-pressed={active}
              aria-label={`${title(ALIGNS[j])} ${title(ALIGNS[i])}`} onClick={() => set(j, i)} />;
          }))}
      </div>
      {between
        ? <NumberField label="Gap" lead={UnfoldVertical} value="Auto" format={css => css} disabled onCommit={() => {}} />
        : <>{gapToken.popup}<Num ctx={ctx} id="gap" lead={UnfoldVertical} property="gap" label="Gap" min={0} token={gapToken.token} onToken={gapToken.onToken} tokenValue={gapToken.tokenValue} /></>}
      <Segmented row label="Distribution" value={between ? 'between' : 'packed'} onChange={value => apply(() => write('justify', value === 'between' ? 'space-between' : 'flex-start', ctx.nodes, ctx.facts))}
        options={[{ value: 'packed', icon: Packed, label: 'Packed' }, { value: 'between', icon: Between, label: 'Space between' }]} />
    </div>
    {padding.main}
    {padding.fields && <div className="ins-quad">{padding.fields}</div>}
  </Section>;
}
