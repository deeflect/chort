// Rich text runs: a text node's inline HTML as characters with their own declarations. A line break is `\n` inside run text.
export type Run = { text: string; style: Record<string, string> };
export type Mark = 'bold' | 'italic' | 'underline' | 'strike';
export const MIXED = '\u0000mixed';

const same = (a: Record<string, string>, b: Record<string, string>) => { const keys = Object.keys(a); return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key]); };
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
const attribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

// Empty runs go, adjacent runs with equal styles join.
export function mergeRuns(runs: Run[]): Run[] {
  const result: Run[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const last = result[result.length - 1];
    if (last && same(last.style, run.style)) last.text += run.text;
    else result.push({ text: run.text, style: { ...run.style } });
  }
  return result;
}

// The serialisation safeInline returns unchanged: `name:value;name:value` and innerHTML's own escaping.
export function toHtml(runs: Run[]): string {
  return mergeRuns(runs).map(run => {
    const body = escape(run.text).replace(/\n/g, '<br>');
    const css = Object.entries(run.style).map(([name, value]) => `${name}:${value}`).join(';');
    return css ? `<span style="${attribute(css)}">${body}</span>` : body;
  }).join('');
}

export const textOf = (runs: Run[]) => runs.map(run => run.text).join('');

// Splits at start and end and maps the style of every run inside.
function mapRange(runs: Run[], start: number, end: number, map: (style: Record<string, string>) => Record<string, string>): Run[] {
  const result: Run[] = [];
  let at = 0;
  for (const run of runs) {
    const from = at, to = at + run.text.length;
    at = to;
    const a = Math.max(start, from) - from, b = Math.min(end, to) - from;
    if (a >= b) { result.push(run); continue; }
    result.push({ text: run.text.slice(0, a), style: run.style }, { text: run.text.slice(a, b), style: map({ ...run.style }) }, { text: run.text.slice(b), style: run.style });
  }
  return mergeRuns(result);
}

export function styleRange(runs: Run[], start: number, end: number, set: Record<string, string> = {}, remove: string[] = []): Run[] {
  return mapRange(runs, start, end, style => { for (const name of remove) delete style[name]; return { ...style, ...set }; });
}

// The runs with at least one character inside [start, end).
export function runsIn(runs: Run[], start: number, end: number): Run[] {
  let at = 0;
  return runs.filter(run => { const from = at; at += run.text.length; return Math.min(end, at) > Math.max(start, from); });
}

export function rangeValue(runs: Run[], start: number, end: number, property: string): string {
  const values = new Set(runsIn(runs, start, end).map(run => run.style[property] ?? ''));
  return values.size > 1 ? MIXED : [...values][0] ?? '';
}

const bold = (weight: string) => weight === 'bold' || weight === 'bolder' || Number(weight) >= 600;
// What "off" is for a property a run must override when the node itself has it on.
const OFF: Record<string, string> = { 'font-weight': '400', 'font-style': 'normal' };
// One declaration on the range; a value the node already gives (`base`: its authored and computed values) is dropped from the runs instead.
export function setRange(runs: Run[], start: number, end: number, property: string, value: string, base: string[] = []): Run[] {
  const own = base.find(Boolean) ?? '';
  if (!value && OFF[property] && (property === 'font-weight' ? bold(own) : own === 'italic' || own === 'oblique')) value = OFF[property];
  return !value || base.includes(value) ? styleRange(runs, start, end, {}, [property]) : styleRange(runs, start, end, { [property]: value });
}

const lines = (value = ''): string[] => value.split(/\s+/).filter(part => part === 'underline' || part === 'line-through');
// Toggle rule: when every run in the range has the mark it comes off, else it goes on the whole range.
// `base` holds the node's own font-weight, font-style and text-decoration; a node-level line cannot be cleared from a run (CSS paints it through).
export function toggleRange(runs: Run[], start: number, end: number, mark: Mark, base: Record<string, string> = {}): Run[] {
  const parts = runsIn(runs, start, end);
  if (!parts.length) return runs;
  if (mark === 'bold' || mark === 'italic') {
    const property = mark === 'bold' ? 'font-weight' : 'font-style', on = mark === 'bold' ? '700' : 'italic';
    const has = (style: Record<string, string>) => { const value = style[property] ?? base[property] ?? ''; return mark === 'bold' ? bold(value) : value === 'italic' || value === 'oblique'; };
    const nodeOn = has({});
    const all = parts.every(run => has(run.style));
    return all ? (nodeOn ? styleRange(runs, start, end, { [property]: OFF[property] }) : styleRange(runs, start, end, {}, [property]))
      : (nodeOn ? styleRange(runs, start, end, {}, [property]) : styleRange(runs, start, end, { [property]: on }));
  }
  const keyword = mark === 'underline' ? 'underline' : 'line-through', nodeLines = lines(base['text-decoration']);
  const all = parts.every(run => lines(run.style['text-decoration-line']).includes(keyword) || nodeLines.includes(keyword));
  return mapRange(runs, start, end, style => {
    const next = lines(style['text-decoration-line']).filter(part => part !== keyword);
    if (!all && !nodeLines.includes(keyword)) next.push(keyword);
    const sorted = ['underline', 'line-through'].filter(part => next.includes(part));
    if (sorted.length) style['text-decoration-line'] = sorted.join(' '); else delete style['text-decoration-line'];
    return style;
  });
}

// Whether every run in the range shows the mark (node styles included).
export function hasMark(runs: Run[], start: number, end: number, mark: Mark, base: Record<string, string> = {}): boolean {
  const parts = runsIn(runs, start, end);
  return parts.length > 0 && parts.every(run => mark === 'bold' ? bold(run.style['font-weight'] ?? base['font-weight'] ?? '')
    : mark === 'italic' ? (run.style['font-style'] ?? base['font-style']) === 'italic'
    : [...lines(run.style['text-decoration-line']), ...lines(base['text-decoration'])].includes(mark === 'underline' ? 'underline' : 'line-through'));
}
