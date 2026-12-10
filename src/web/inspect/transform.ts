// `transform` as fields: one translate, scale, rotate and skew each, in any order. Writes keep the authored order.
export type Kind = 'offset' | 'scale' | 'rotate' | 'skew';
type Fn = { name: string; kind: Kind; args: string[] };
const KIND: Record<string, Kind> = { translate: 'offset', translatex: 'offset', translatey: 'offset', scale: 'scale', scalex: 'scale', scaley: 'scale', rotate: 'rotate', skew: 'skew', skewx: 'skew', skewy: 'skew' };
const IDENTITY: Record<Kind, string> = { offset: '0px', scale: '1', rotate: '0deg', skew: '0deg' };

// null when any function is not one of these (matrix(), 3D) or a kind repeats.
export function parseTransform(value: string): Fn[] | null {
  const v = value.trim();
  if (!/^(?:[a-zA-Z]+\([^()]*(?:\([^()]*\)[^()]*)*\)\s*)+$/.test(v)) return null;
  const fns = [...v.matchAll(/([a-zA-Z]+)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)].map(([, name, args]) => ({ name, kind: KIND[name.toLowerCase()], args: args.split(',').map(arg => arg.trim()) }));
  return fns.every((fn, i) => fn.kind && fns.findIndex(other => other.kind === fn.kind) === i) ? fns : null;
}

// The pair (x, y) a kind sets; rotate puts its angle in x.
export function readKind(fns: Fn[], kind: Kind): [string, string] | null {
  const fn = fns.find(item => item.kind === kind);
  if (!fn) return null;
  const axis = fn.name.slice(-1).toLowerCase(), [a, b] = fn.args, none = IDENTITY[kind];
  if (axis === 'x') return [a, none];
  if (axis === 'y') return [none, a];
  return [a, b ?? (kind === 'scale' ? a : none)];
}

// Replace one kind in place (appended when new); identity values drop it.
export function writeKind(value: string, kind: Kind, [x, y]: [string, string]): string {
  const fns = parseTransform(value) ?? [];
  if (!fns.length && value.trim() && value.trim() !== 'none') throw new Error('Unsupported transform');
  const none = IDENTITY[kind], zero = (part: string) => kind === 'scale' ? Number(part) === 1 : Number.parseFloat(part) === 0;
  const name = kind === 'offset' ? 'translate' : kind;
  const text = zero(x) && zero(y) ? '' : kind === 'rotate' ? `rotate(${x})` : kind === 'scale' && x === y ? `scale(${x})` : `${name}(${x}, ${y || none})`;
  const at = fns.findIndex(fn => fn.kind === kind);
  const parts = fns.map(fn => `${fn.name}(${fn.args.join(', ')})`);
  if (at >= 0) parts[at] = text; else parts.push(text);
  return parts.filter(Boolean).join(' ');
}
