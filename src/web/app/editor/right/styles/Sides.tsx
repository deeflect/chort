import { useState, type ReactNode } from 'react';
import { Scan, type LucideIcon } from 'lucide-react';
import { bindSides, boundSides, tokenSides, expand, expandCss, foldCss, LONGHANDS, rawSides, readSidesCss, sideValue, simplest, tokens as parts, writeSides, type Family, type Mode, type Sides } from '../../../../inspect/box.ts';
import { apply, type Ctx } from './context.ts';
import { formatNumber, parseNumber } from './logic.ts';
import { NumberField } from './NumberField.tsx';
import { resolved, useTokenField } from './Tokens.tsx';
import { shortToken } from './ColorField.tsx';
import { tokenPrefix } from '../../logic.ts';

// Corner marks for the radius fields: one arc, turned per corner (TL, TR, BR, BL).
const corner = (turn: number) => function Corner(props: { className?: string }) {
  return <svg width={14} height={14} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" className={props.className}
    style={{ transform: `rotate(${turn}deg)` }} aria-hidden><path d="M3 12V7a4 4 0 0 1 4-4h5" /></svg>;
} as unknown as LucideIcon;
export const CORNERS = [corner(0), corner(90), corner(180), corner(270)];
// Side marks for padding, margin and border widths: a faint box with one edge drawn, turned per side (T, R, B, L).
const side = (turn: number) => function Side(props: { className?: string }) {
  return <svg width={14} height={14} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" className={props.className}
    style={{ transform: `rotate(${turn}deg)` }} aria-hidden><rect x={2.5} y={2.5} width={9} height={9} rx={1.5} strokeOpacity={0.4} /><path d="M2.5 2.5h9" /></svg>;
} as unknown as LucideIcon;
export const SIDES = [side(0), side(90), side(180), side(270)];

// Typed "24", "24, 16" or "1rem auto": 1 to 4 values in CSS order; a bare number is px, a typed unit is kept.
const parseOne = (family: Family) => (text: string) => sideValue(parseNumber(text.trim()), family);
const parseList = (family: Family) => (text: string) => { const list = parts(text.replace(/,/g, ' ')).map(parseOne(family)); return list.length && list.length <= 4 && list.every(Boolean) ? list.join(' ') : null; };

// Padding, margin or radius: a summary field with the corner toggle, and the per axis or per side fields the caller places under it.
// live: a value being dragged elsewhere (the radius slider), shown in the one-value summary until the caller clears it.
export function useSides(ctx: Ctx, family: Family, lead: LucideIcon, label: string, live?: string | null): { main: ReactNode; fields: ReactNode[] | null } {
  const names = LONGHANDS[family].all, negative = family === 'margin', min = negative ? undefined : 0;
  // Nothing authored reads as 0; authored but not representable reads as null (field empty, declarations stay CSS rows).
  // A token-bound shorthand reads its measured px, so the per-side fields still edit (and write px).
  const tokens = ctx.nodes.map(node => boundSides(node, family));
  const read = ctx.nodes.map((node, index) => readSidesCss(node, family) ?? (tokens[index] ? expand(ctx.facts.computed?.[node.id]?.[names[0]] ?? '', negative)?.map(n => `${n}px`) as Sides | undefined ?? null
    : node.styles.some(([name]) => names.includes(name)) ? null : ['0', '0', '0', '0'] as Sides));
  const values = read[0];
  const mixedNodes = read.some(item => !item || item.join() !== values?.join());
  const radius = family === 'radius';
  const [mode, setMode] = useState<Mode | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // Token-bound values show their short names as a chip, the values on hover; clicking the chip opens the CSS to edit.
  // A quarter field (any id but main/raw) shows the name less its type prefix, or the resolved number when that would not fit 56px.
  const chipFor = (id: string, css: string) => { const vars = editing === id ? [] : [...css.matchAll(/var\((--[\w-]+)\)/g)].map(match => match[1]);
    const quad = id !== 'main' && id !== 'raw', short = vars.map(name => name.slice(tokenPrefix(ctx.doc, name).length)).join(' ');
    return vars.length ? { token: !quad ? vars.map(shortToken).join(' ') : short.length <= 4 ? short : vars.map(name => resolved(ctx.doc, ctx.doc.tokens[name] ?? '')).join(' '), tokenValue: vars.map(name => `${name}: ${resolved(ctx.doc, ctx.doc.tokens[name] ?? '')}`).join(', '), onToken: () => setEditing(id) }
      : editing === id ? { autoFocus: true, onLeave: () => setEditing(null) } : {}; };
  // Sides that differ open per side; there is no per-axis step.
  const current = mode ?? (values && !mixedNodes && simplest(values, !radius) !== 'one' ? 'side' : 'one');
  const commit = (next: Sides) => apply(() => writeSides(ctx.nodes, family, next));
  const folded = values && !mixedNodes ? parts(foldCss(values)) : null;
  const read1 = folded && folded.length <= (radius ? 1 : 2) ? folded.join(' ') : '';
  const summary = live && read1 && !read1.includes(' ') ? live : read1;
  const cycle = () => setMode(current === 'one' ? 'side' : 'one');
  const toggle = <button type="button" className={`ins-split interactive${current !== 'one' ? ' is-pressed' : ''}`} aria-label={`${label} per ${radius ? 'corner' : 'side'}`}
    aria-pressed={current !== 'one'} onClick={cycle}><Scan size={14} strokeWidth={1.5} aria-hidden /></button>;
  // One side or corner on every node, each keeping its own other sides.
  const edit = (key: number[], n: string) => apply(() => ({ updates: ctx.nodes.map((node, index) => {
    const own = writeSides([node], family, (read[index] ?? [n, n, n, n]).map((v, i) => key.includes(i) ? n : v) as Sides);
    return { id: node.id, set: own.set, remove: own.remove };
  }) }));
  const field = (name: string, key: number[], mark: string | LucideIcon) => <NumberField key={name} label={`${label} ${name}`} lead={mark}
    value={values && !mixedNodes ? values[key[0]] : ''} mixed={!values || mixedNodes || key.some(k => values[k] !== values[key[0]])} min={min}
    parse={parseOne(family)} onCommit={css => { setEditing(null); edit(key, css); }} {...chipFor(name, values && !mixedNodes ? values[key[0]] : '')} />;
  const fields = current === 'one' ? null
    : radius ? [field('top left', [0], CORNERS[0]), field('top right', [1], CORNERS[1]), field('bottom right', [2], CORNERS[2]), field('bottom left', [3], CORNERS[3])]
    : [field('top', [0], SIDES[0]), field('right', [1], SIDES[1]), field('bottom', [2], SIDES[2]), field('left', [3], SIDES[3])];
  const token = tokens.every(item => item && item === tokens[0]) ? tokens[0]! : undefined;
  // Detach writes the token's own value; the measured px only when the token is not a sides value.
  const detached = (token && tokenSides(ctx.doc.tokens, token, family)) || values;
  const bound = useTokenField(ctx.doc, radius ? 'radius' : 'spacing', { label, token, literal: detached ? foldCss(detached) : '',
    onBind: name => apply(() => bindSides(ctx.nodes, family, name)), onDetach: () => { if (detached) commit(detached); },
    parse: parseList(family), onUse: css => { const next = expandCss(css, family); if (next) commit(next); } });
  const raw = ctx.nodes.length === 1 ? rawSides(ctx.nodes[0], family) : null;
  if (raw) return { main: <NumberField label={label} lead={lead} value={raw} className="has-split" format={css => css} parse={text => text.trim() || null}
    {...chipFor('raw', raw)} onCommit={css => { setEditing(null); apply(() => ({ ids: ctx.ids, set: [[LONGHANDS[family].property, css]], remove: names })); }} />, fields: null };
  const main = <>{bound.popup}<NumberField label={label} lead={lead} value={summary} token={bound.token} onToken={bound.onToken} tokenValue={bound.tokenValue} mixed={!summary && (!!values || ctx.nodes.length > 1)} min={min} trailing={toggle} className="has-split"
    format={css => parts(css).map(formatNumber).join(', ')} parse={parseList(family)}
    {...(bound.token ? {} : chipFor('main', summary))} onCommit={css => { setEditing(null); const next = expandCss(css, family); if (next) commit(next); }} /></>;
  return { main, fields };
}
