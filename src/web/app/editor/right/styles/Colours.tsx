import { useMemo, useState } from 'react';
import { MousePointer2 } from 'lucide-react';
import type { Operation } from '../../../../../shared/ops.ts';
import type { Doc } from '../../../../../shared/types.ts';
import { replaceColour, selectionColours, type Swatch } from '../../../../inspect/palette.ts';
import { IconButton } from '../../../ui/controls.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { editLayers } from '../../editLayers.ts';
import { select } from '../../state.ts';
import { ColorField, shortToken } from './ColorField.tsx';
import { apply, type Ctx } from './context.ts';
import { Section } from './Section.tsx';

// A token's colour for its swatch, following var() aliases a few hops.
function resolve(doc: Doc, value: string): string {
  for (let hop = 0; hop < 4; hop++) { const alias = /^var\((--[\w-]+)\)$/.exec(value.trim()); if (!alias) break; value = doc.tokens[alias[1]] ?? ''; }
  return value;
}

export function Colours({ ctx, rev, selectionKey, editingKey }: { ctx: Ctx; rev: number; selectionKey: string; editingKey: string }) {
  const { doc, nodes } = ctx;
  const [open, setOpen] = useState(false);
  // Defer full subtree colour scan until the section is expanded.
  const swatches = useMemo(() => open ? selectionColours(doc, nodes) : [], [open, doc, rev, selectionKey, editingKey]);
  // Colours inside svg markup go as setSvg with the style updates, one undo step.
  const swap = (row: Swatch, next: string) => {
    let out: ReturnType<typeof replaceColour>;
    try { out = replaceColour(doc, nodes, row.key, next); } catch (failure) { console.warn(failure); return; }
    const { updates, svg } = out;
    if (!svg.length) return apply(() => ({ updates }));
    const ops: Operation[] = [...(updates.length ? [{ name: 'setStyles' as const, args: { updates } }] : []), ...svg.map(args => ({ name: 'setSvg' as const, args }))];
    void editLayers(ops.length > 1 ? { name: 'batch', args: { operations: ops } } : ops[0]);
  };
  return <Section title="Selection colors" count={open ? swatches.length : undefined} open={open} onToggle={() => setOpen(!open)}>
    <div className="ins-rows">
      {swatches.map(row => {
        const name = row.token ? shortToken(row.token) : row.key;
        return <div key={row.key} className="ins-row">
          <ColorField label={`Selection color ${name}`} value={row.token ? resolve(doc, row.value) : row.value} token={row.token} tokens={doc.tokens}
            onCommit={css => swap(row, css)} onBind={token => swap(row, `var(${token})`)} onDetach={() => swap(row, resolve(doc, row.value))} />
          <Tooltip label="Select all layers using this color"><IconButton icon={MousePointer2} label={`Select layers using ${name}`} onClick={() => select(row.ids)} /></Tooltip>
          <span className="ins-row-spacer mono ins-colour-count">{row.count}</span>
        </div>;
      })}
    </div>
  </Section>;
}
