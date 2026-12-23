import { useState } from 'react';
import { placeNextBoard } from '../../../../shared/layout.ts';
import type { Doc } from '../../../../shared/types.ts';
import { PRESETS, type Preset } from '../../../inspect/presets.ts';
import { client } from '../../store.ts';
import { Disclosure, Row } from '../../ui/controls.tsx';
import { boardRects, getPrefs, pageOf, reveal, run, select, setTool } from '../state.ts';

// A preset artboard beside the page's artboards: the frame tool's insertNodes, then selected, select tool, panned into view.
export async function create(doc: Doc, page: string, preset: Preset) {
  const rects = boardRects(doc, page);
  const { x, y } = placeNextBoard(rects, { width: preset.width, height: preset.height });
  const ids = await run({ name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: preset.name,
    styles: [['left', `${x}px`], ['top', `${y}px`], ['width', `${preset.width}px`], ['height', `${preset.height}px`], ['background-color', getPrefs().boardColor]] }] } });
  const file = client.current;
  if (!ids?.length || !file || client.documents.get(file)?.doc !== doc || pageOf(file) !== page) return;
  setTool('select');
  select(ids);
  if (!rects.length) requestAnimationFrame(() => window.dispatchEvent(new Event('chort:fit-page')));
  else reveal(ids[0]);
}

// Frame tool, nothing selected: preset sizes by group. Arrows move between every visible button.
export function Presets({ doc, page }: { doc: Doc; page: string }) {
  const [open, setOpen] = useState(() => new Set(PRESETS.filter(group => group.open).map(group => group.group)));
  const toggle = (group: string) => setOpen(prev => { const next = new Set(prev); if (!next.delete(group)) next.add(group); return next; });
  const keys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    buttons[Math.max(0, Math.min(buttons.length - 1, buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  };
  return <div className="ins-presets" role="group" aria-label="Frame presets" onKeyDown={keys}>
    {PRESETS.map(({ group, presets }) => <section key={group} className="ins-preset-group" aria-label={group}>
      <Disclosure open={open.has(group)} onToggle={() => toggle(group)} label={group} />
      {open.has(group) && presets.map(preset => <Row key={preset.name} size="small" indent={1.5} label={preset.name} trailing={<span className="mono">{preset.width}×{preset.height}</span>}
        aria-label={`${preset.name}, ${preset.width} by ${preset.height}`} onClick={() => void create(doc, page, preset)} />)}
    </section>)}
  </div>;
}
