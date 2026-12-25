import type { LayoutGrid as Grid } from '../../../../../shared/types.ts';
import { editLayers } from '../../editLayers.ts';
import type { Ctx } from './context.ts';
import { choice, NumberField, Select } from './NumberField.tsx';
import { Section } from './Section.tsx';
import { Remove } from './rows.tsx';

const KINDS = { columns: 'Columns', rows: 'Rows', grid: 'Grid' } as const;
const START: Record<Grid['kind'], Grid> = { columns: { kind: 'columns', count: 12, gutter: 24, margin: 24 }, rows: { kind: 'rows', count: 4, gutter: 24, margin: 24 }, grid: { kind: 'grid', size: 8 } };
// Whole numbers in the bounds the core accepts; anything else reverts the field.
const whole = (min: number) => (text: string) => { const n = Number(text.trim().replace(/px$/, '')); return Number.isInteger(n) && n >= min && n <= 10_000 ? String(n) : null; };

// An artboard's layout grids: drawn on the canvas, edges are snap targets, never part of the design's HTML.
export function LayoutGrid(ctx: Ctx) {
  const node = ctx.single!, grids = node.grids ?? [];
  const save = (next: Grid[]) => void editLayers({ name: 'setGrids', args: { id: node.id, grids: next } });
  const edit = (i: number, next: Grid) => save(grids.map((grid, j) => j === i ? next : grid));
  const add = () => save([...grids, START.columns]);
  if (!grids.length) return <Section title="Layout grid" empty onAdd={add} />;
  const num = (label: string, lead: string, value: number, min: number, commit: (n: number) => void) =>
    <NumberField label={label} lead={lead} value={String(value)} format={css => css} parse={whole(min)} min={min} onCommit={css => commit(Number(css))} />;
  return <Section title="Layout grid" onAdd={add} addDisabled={grids.length >= 20}>
    <div className="ins-rows">
      {grids.map((grid, i) => <div key={i} className="ins-rows">
        <div className="ins-row">
          <Select label="Layout grid type" value={KINDS[grid.kind]} className="ins-row-main"
            items={() => (Object.keys(KINDS) as Grid['kind'][]).map(kind => choice(KINDS[kind], kind === grid.kind, () => kind !== grid.kind && edit(i, START[kind])))} />
          <Remove label="layout grid" onRemove={() => save(grids.filter((_, j) => j !== i))} />
        </div>
        <div className="ins-grid">
          {grid.kind === 'grid' ? num('Grid size', 'S', grid.size, 1, size => edit(i, { ...grid, size }))
            : <>
              {num('Count', 'N', grid.count, 1, count => edit(i, { ...grid, count: Math.min(count, 1000) }))}
              {num('Gutter', 'G', grid.gutter, 0, gutter => edit(i, { ...grid, gutter }))}
              {num('Margin', 'M', grid.margin, 0, margin => edit(i, { ...grid, margin }))}
            </>}
        </div>
      </div>)}
    </div>
  </Section>;
}
