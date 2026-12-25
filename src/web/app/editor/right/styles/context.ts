import type { Operation } from '../../../../../shared/ops.ts';
import type { Doc, Node } from '../../../../../shared/types.ts';
import type { ReactNode } from 'react';
import { authored, controls, read, type Facts, type Field, type SetStylesArgs } from '../../../../inspect/model.ts';
import { overRing } from '../../Components.tsx';
import { setRange, toggleRange, toHtml, type Mark, type Run } from '../../../../inspect/richtext.ts';
import { client, getUi } from '../../../store.ts';
import { readRuns } from '../../richdom.ts';
import { editLayers } from '../../editLayers.ts';
import { editingIn, getTextEdit, type TextEdit } from '../../state.ts';

// What every section gets: the doc, the selected nodes, their measured facts, and the single parent.
// `range`: while a text range is selected in an edit, one virtual node per run in it (node styles plus the run's) with facts from its element.
export type Ctx = { doc: Doc; nodes: Node[]; ids: string[]; facts: Facts; single: Node | null; movable: boolean; range?: { nodes: Node[]; facts: Facts; count: number } };

// Controls that follow a selected text range; the rest stay on the node.
export const RANGED: Record<string, string> = { fontFamily: 'font-family', fontWeight: 'font-weight', fontSize: 'font-size', letterSpacing: 'letter-spacing', fontStyle: 'font-style', color: 'color' };
const PROPERTIES = new Set(Object.values(RANGED));
type Args = SetStylesArgs & { state?: string };

// The node's own font-weight, font-style and text-decoration, and [authored, computed] per property, for range writes.
function base(id: string, el: HTMLElement) {
  const node = client.documents.get(getUi().active ?? '')?.doc?.nodes[id], style = getComputedStyle(el);
  return { node: (property: string) => [node ? authored(node, property) : '', style.getPropertyValue(property)],
    marks: { 'font-weight': style.fontWeight, 'font-style': style.fontStyle, 'text-decoration': node ? authored(node, 'text-decoration') : '' } };
}

// During an edit every write carries the characters typed so far (a setStyles re-renders the text from the doc), as one undo step.
async function commit(edit: TextEdit, transform: (runs: Run[], el: HTMLElement) => Run[], rest: Args | null, token?: Operation): Promise<boolean> {
  const el = client.mirror.renderer.element(edit.id);
  const ops: Operation[] = [];
  const before = edit.html;
  if (el) {
    const html = toHtml(transform(readRuns(el).runs, el));
    if (html !== edit.html) { ops.push({ name: 'setText', args: { id: edit.id, text: html } }); edit.html = html; }
  }
  if (rest) ops.push({ name: 'setStyles', args: rest });
  if (!ops.length) return false;
  if (token) ops.unshift(token);
  const submitted = edit.html;
  const ok = await editLayers(ops.length > 1 ? { name: 'batch', args: { operations: ops } } : ops[0]);
  if (!ok && edit.html === submitted) edit.html = before;
  requestAnimationFrame(() => { if (getTextEdit()?.id === edit.id) getTextEdit()!.after(); });
  return ok !== null;
}

export function apply(build: () => SetStylesArgs): void {
  void applyStyles(build);
}

// Keep creation and binding in one undo step, including state overrides and rich text selections.
export function createColourToken(name: string, value: string, build: () => SetStylesArgs): Promise<boolean> {
  return applyStyles(build, { name: 'setTokens', args: { createOnly: true, set: { [name]: value }, meta: { [name]: { type: 'color' } } } });
}

// One setStyles per edit. Model builders throw on impossible edits; those are dropped.
// In range mode the range declarations aimed at the edited node go into its text instead.
// While a state is edited (States section), writes to its main's layers go into that state.
async function applyStyles(build: () => SetStylesArgs, token?: Operation): Promise<boolean> {
  let args: Args;
  try { args = build(); } catch (failure) { console.warn(failure); return false; }
  const state = editingIn(args.updates?.map(update => update.id) ?? args.ids ?? []);
  // A state's delta has no hidden declarations, and the core refuses `off` with `state`.
  if (state) args = { ...args, off: undefined, updates: args.updates?.map(({ off, ...update }) => update), state };
  const edit = getTextEdit();
  if (!edit) {
    const styles: Operation = { name: 'setStyles', args };
    return await editLayers(token ? { name: 'batch', args: { operations: [token, styles] } } : styles) !== null;
  }
  if (edit.start === edit.end) return commit(edit, runs => runs, args, token);
  const picked: [string, string][] = [];
  const take = (id: string, set: SetStylesArgs['set'] = [], remove: string[] = []) => {
    if (id !== edit.id) return { set, remove };
    for (const name of remove) if (PROPERTIES.has(name)) picked.push([name, '']);
    for (const [name, value] of set) if (PROPERTIES.has(name)) picked.push([name, value]);
    return { set: set.filter(([name]) => !PROPERTIES.has(name)), remove: remove.filter(name => !PROPERTIES.has(name)) };
  };
  let rest: SetStylesArgs;
  if (args.updates) rest = { updates: args.updates.map(update => update.off ? update : { ...update, ...take(update.id, update.set, update.remove) }) };
  else if (args.off || !args.ids?.includes(edit.id)) rest = args;
  else {
    const others = args.ids.filter(id => id !== edit.id), own = take(edit.id, args.set, args.remove);
    rest = { updates: [...(own.set.length || own.remove.length ? [{ id: edit.id, ...own }] : []), ...others.map(id => ({ id, set: args.set, remove: args.remove }))] };
  }
  const empty = !rest.updates ? false : rest.updates.every(update => !update.set?.length && !update.remove?.length && !update.off);
  return commit(edit, (runs, el) => {
    const { node } = base(edit.id, el);
    // write() removes then sets a property; the last value for each wins.
    const values = new Map(picked);
    for (const [name, value] of values) runs = setRange(runs, edit.start, edit.end, name, value, node(name));
    return runs;
  }, empty ? null : state ? { ...rest, state } : rest, token);
}

// ⌘B / ⌘I / ⌘U / ⇧⌘X and the Text toggles in range mode.
export function toggleText(mark: Mark): void {
  const edit = getTextEdit();
  if (!edit || edit.start === edit.end) return;
  void commit(edit, (runs, el) => toggleRange(runs, edit.start, edit.end, mark, base(edit.id, el).marks), null);
}

// An instance override's reset ring takes the agent dot's slot (board 33), so every field that shows the dot shows the ring.
export function field(ctx: Ctx, id: string): Omit<Field, 'byAgent'> & { byAgent: ReactNode } {
  const value = ctx.range && RANGED[id] ? read(id, ctx.range.nodes, ctx.range.facts) : read(id, ctx.nodes, ctx.facts);
  return { ...value, byAgent: overRing(ctx.single, controls.find(control => control.id === id)!.property) ?? value.byAgent };
}

// Two model writes as one edit (same ids): flex alignment sets justify and items together.
export function merge(a: SetStylesArgs, b: SetStylesArgs): SetStylesArgs {
  return { ids: a.ids, set: [...(a.set ?? []), ...(b.set ?? [])], remove: [...(a.remove ?? []), ...(b.remove ?? [])] };
}

export const title = (value: string) => value.replace(/-/g, ' ').replace(/^\w/, c => c.toUpperCase());
