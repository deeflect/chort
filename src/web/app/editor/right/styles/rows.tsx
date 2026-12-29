import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, GripVertical, Minus } from 'lucide-react';
import type { Node } from '../../../../../shared/types.ts';
import { IconButton } from '../../../ui/controls.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { type Ctx } from './context.ts';
import { formatNumber, parseNumber, step } from './logic.ts';
import { getEditing } from '../../state.ts';

export const hidden = (node: Node, property: string) => (node.off ?? []).some(([name]) => name === property);
export const byAgent = (ctx: Ctx, property: string) => { const touched = ctx.facts.touched?.[ctx.nodes[0].id]; return Array.isArray(touched) && touched.some(name => name === property || name.startsWith(property)); };

// A state's delta has no hidden declarations (the core refuses `off` with `state`), so hiding waits for Default.
export function Eye_({ on, label, onToggle }: { on: boolean; label: string; onToggle: () => void }) {
  const state = !!getEditing();
  return <Tooltip label={state ? 'Hide works on Default only' : on ? 'Hide' : 'Show'}><IconButton icon={on ? Eye : EyeOff} label={`${on ? 'Hide' : 'Show'} ${label}`} disabled={state} onClick={onToggle} /></Tooltip>;
}
export const Remove = ({ label, onRemove, disabled }: { label: string; onRemove: () => void; disabled?: boolean }) => <Tooltip label="Remove"><IconButton icon={Minus} label={`Remove ${label}`} disabled={disabled} onClick={onRemove} /></Tooltip>;
export const TOKEN = /^var\((--[\w-]+)\)$/;
export const text = { format: (css: string) => css, parse: (value: string) => value.trim() || null };
export const pickOf = (list: readonly (readonly [string, string])[], value: string) => list.find(([css]) => css === value)?.[1];
const PX_IN = /^(?:-?\d*\.?\d+px|0)$/;
export const pxOrAuto = (negative: boolean) => ({
  format: (css: string) => !css || css === 'auto' ? 'Auto' : formatNumber(css),
  parse: (text: string) => { if (/^auto$/i.test(text.trim())) return 'auto'; const css = parseNumber(text); return PX_IN.test(css) && (negative || !css.startsWith('-')) ? css : null; },
  stepBy: (css: string, delta: number) => step(!css || css === 'auto' ? '0px' : css, delta, negative ? undefined : 0),
});
export const pxOnly = (text: string) => { const css = parseNumber(text); return PX_IN.test(css) ? css : null; };
// A colour row value: a token shows its chip, `currentcolor` shows the text colour.
export function colourOf(ctx: Ctx, css: string) {
  const token = TOKEN.exec(css)?.[1];
  return { token, value: token ? ctx.doc.tokens[token] ?? '' : /^currentcolor$/i.test(css) ? ctx.facts.computed?.[ctx.nodes[0].id]?.color ?? '' : css };
}
export const spacer = <span className="ins-row-spacer" aria-hidden />;

// Drag to reorder a row list: rows carry `data-layer`, a drop line shows between them, Alt+Arrow moves by one from the keyboard.
export function useReorder(count: number, move: (from: number, to: number) => void) {
  const [drop, setDrop] = useState<{ from: number; gap: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const dragged = useRef(false);
  const cancelDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelDrag.current?.(), []);
  const to = (from: number, next: number) => {
    if (next === from || next < 0 || next >= count) return;
    move(from, next);
    // Focus follows the moved row once it re-renders in its new slot.
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-layer="${next}"] .ins-row-main`)?.focus());
  };
  const startDrag = (event: React.PointerEvent, from: number) => {
    if (cancelDrag.current) return;
    dragged.current = false;
    if (event.button !== 0 || (event.target as HTMLElement).closest('button:not(.ins-row-main), input, [role="slider"]')) return;
    const el = list.current;
    if (!el) return;
    const { clientY: y0, pointerId } = event;
    let gap = -1;
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (list.current !== el) return cancel();
      if (!dragged.current && Math.abs(e.clientY - y0) < 3) return;
      dragged.current = true;
      gap = [...el.querySelectorAll('[data-layer]')].filter(row => { const box = row.getBoundingClientRect(); return box.top + box.height / 2 < e.clientY; }).length;
      setDrop({ from, gap });
    };
    const finish = (e?: PointerEvent) => {
      if (e && e.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', cancel);
      cancelDrag.current = null;
      setDrop(null);
      if (e?.type === 'pointerup' && list.current === el && dragged.current) to(from, gap > from ? gap - 1 : gap);
      else dragged.current = false;
    };
    const cancel = () => finish();
    cancelDrag.current = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', cancel);
  };
  const lineAt = drop && (drop.gap > drop.from ? drop.gap - 1 : drop.gap) !== drop.from ? drop.gap : -1;
  return {
    list,
    // Props for row `at` (-1 when it does not move).
    row: (at: number) => at < 0 || count < 2 ? {} : { 'data-layer': at, onPointerDown: (event: React.PointerEvent) => startDrag(event, at),
      className: ` is-movable${lineAt === at ? ' is-drop-before' : ''}${lineAt === at + 1 && at === count - 1 ? ' is-drop-after' : ''}` },
    grip: (at: number) => at >= 0 && count > 1 && <GripVertical size={14} strokeWidth={1.5} className="ins-grip" aria-hidden />,
    keys: (at: number) => at < 0 || count < 2 ? {} : { 'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
      onKeyDown: (event: React.KeyboardEvent) => { if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) { event.preventDefault(); to(at, at + (event.key === 'ArrowUp' ? -1 : 1)); } } },
    // False right after a drag, so the row's click does not also open it.
    clicked: () => { if (!dragged.current) return true; dragged.current = false; return false; },
  };
}
