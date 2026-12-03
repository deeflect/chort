import { AlignHorizontalJustifyCenter, AlignVerticalJustifyCenter, ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, ArrowUpToLine, FlipHorizontal2, FlipVertical2, MoveHorizontal, MoveVertical, RotateCw, type LucideIcon } from 'lucide-react';
import { authored, write } from '../../../../inspect/model.ts';
import { centerOffset, centerValue, place, readPins, readScale, type Pin, type Pins, type Rect } from '../../../../inspect/position.ts';
import { ToggleGroup } from '../../../ui/controls.tsx';
import { Section } from './Section.tsx';
import { choice, livePreview, NumberField, Select } from './NumberField.tsx';
import { apply, field, type Ctx } from './context.ts';
import { rotation } from './Size.tsx';

const OPTIONS: Record<'x' | 'y', [Pin, string, LucideIcon][]> = {
  x: [['start', 'Left', ArrowLeftToLine], ['end', 'Right', ArrowRightToLine], ['both', 'Left and right', MoveHorizontal], ['center', 'Center', AlignHorizontalJustifyCenter]],
  y: [['start', 'Top', ArrowUpToLine], ['end', 'Bottom', ArrowDownToLine], ['both', 'Top and bottom', MoveVertical], ['center', 'Center', AlignVerticalJustifyCenter]],
};
const CELLS: Pin[] = ['start', 'center', 'end'];
const px = (value: string) => Number.parseFloat(value) || 0;

// The node's shown box relative to its containing block's padding edge, and that padding box.
export function frame(ctx: Ctx): { box: Rect; room: { width: number; height: number } } | null {
  const node = ctx.single!, bounds = ctx.facts.boxes?.[node.id], own = ctx.facts.computed?.[node.id], block = ctx.facts.block;
  if (!bounds || !own || !block) return null;
  // The bounding box includes rotation; its centre does not move, so the unrotated box is rebuilt around it.
  const width = px(own.width), height = px(own.height);
  return { box: { x: bounds.x + bounds.width / 2 - width / 2 - block.x, y: bounds.y + bounds.height / 2 - height / 2 - block.y, width, height }, room: block };
}

export function Position(ctx: Ctx) {
  const node = ctx.single!;
  const pins = readPins(node);
  const pin = (next: Pins) => apply(() => { const at = frame(ctx); if (!at) throw new Error('Position needs measured boxes'); return { ids: [node.id], ...place(node, next, at.box, at.room) }; });
  const offset = (axis: 'x' | 'y') => {
    const [start, end] = axis === 'x' ? ['left', 'right'] : ['top', 'bottom'];
    const [startLead, endLead] = axis === 'x' ? ['L', 'R'] : ['T', 'B'];
    const num = (property: string, lead: string, label: string) => <NumberField key={property} label={label} lead={lead} value={authored(node, property) || '0px'}
      dot={field(ctx, property === start ? axis : property).byAgent} onPreview={livePreview(ctx.ids, [property])}
      onCommit={css => apply(() => write(property === start ? axis : property, css, ctx.nodes, ctx.facts))} />;
    if (pins[axis] === 'center') return <NumberField label={`${axis === 'x' ? 'Horizontal' : 'Vertical'} offset`} lead={axis === 'x' ? 'X' : 'Y'} value={`${centerOffset(authored(node, start))}px`}
      onCommit={css => apply(() => write(axis, centerValue(px(css)), ctx.nodes, ctx.facts))} />;
    if (pins[axis] === 'both') return <div className="ins-halves">{num(start, startLead, title(start))}{num(end, endLead, title(end))}</div>;
    return pins[axis] === 'end' ? num(end, endLead, title(end)) : num(start, startLead, title(start));
  };
  return <Section title="Position">
    <div className="ins-grid">
      <div className="ins-stack">
        {(['x', 'y'] as const).map(axis => { const current = OPTIONS[axis].find(([mode]) => mode === pins[axis])!;
          return <Select key={axis} label={axis === 'x' ? 'Horizontal pin' : 'Vertical pin'} lead={current[2]} value={current[1]}
            items={() => OPTIONS[axis].map(([mode, label, icon]) => choice(label, mode === pins[axis], () => pin({ ...pins, [axis]: mode }), icon))} />; })}
      </div>
      <div className="ins-pins" role="grid" aria-label="Pin">
        {CELLS.flatMap(row => CELLS.map(col => {
          const active = pins.x === col && pins.y === row;
          return <button key={`${row}${col}`} type="button" className={`ins-pin${active ? ' is-active' : ''}`} aria-pressed={active}
            aria-label={`Pin ${OPTIONS.y.find(([mode]) => mode === row)![1].toLowerCase()} ${OPTIONS.x.find(([mode]) => mode === col)![1].toLowerCase()}`}
            onClick={() => pin({ x: col, y: row })} />;
        }))}
      </div>
      {offset('x')}
      {offset('y')}
      <NumberField label="Rotation" lead={RotateCw} value={authored(node, 'rotate')} {...rotation} dot={field(ctx, 'rotate').byAgent}
        onPreview={livePreview(ctx.ids, ['rotate'])} onCommit={css => apply(() => write('rotate', css, ctx.nodes, ctx.facts))} />
      <Transform ctx={ctx} />
    </div>
  </Section>;
}

// Rotate 90° and flip through `rotate` and `scale`, which apply to any layer, in flow or not.
export function Transform({ ctx }: { ctx: Ctx }) {
  const node = ctx.single!;
  const rotate = Number.parseFloat(authored(node, 'rotate') || '0');
  const rotatable = !authored(node, 'rotate') || /^-?\d*\.?\d+deg$/.test(authored(node, 'rotate'));
  const scale = readScale(node);
  const flip = (index: 0 | 1) => apply(() => {
    const next = [...scale!]; next[index] *= -1;
    return write('scale', next.every(n => n === 1) ? '' : next.join(' '), ctx.nodes, ctx.facts);
  });
  return <ToggleGroup label="Transform" items={[
    { icon: RotateCw, label: 'Rotate 90°', disabled: !rotatable,
      onClick: () => apply(() => { const next = ((rotate + 90) % 360 + 360) % 360; return write('rotate', next ? `${next}deg` : '', ctx.nodes, ctx.facts); }) },
    ...([[0, FlipHorizontal2, 'Flip horizontal'], [1, FlipVertical2, 'Flip vertical']] as const).map(([index, icon, label]) =>
      ({ icon, label, pressed: scale?.[index] === -1, disabled: !scale, onClick: () => flip(index) })),
  ]} />;
}

const title = (side: string) => side[0].toUpperCase() + side.slice(1);
