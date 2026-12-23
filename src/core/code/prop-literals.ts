import type ts from 'typescript';
import type { CallProp, PropLiteral, PropScalar, PropValue } from '../../shared/code.ts';
import { literalNumber, propertyName, type Fields } from './prop-schema.ts';

type TS = typeof import('typescript');
type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
type Container = ts.JsxAttributes | ts.ObjectLiteralExpression;
type Entry = { prop: CallProp; parent: Container; member?: ts.JsxAttribute | ts.PropertyAssignment; node?: ts.Node };

function scalar(schema: PropScalar, value: unknown): value is PropLiteral {
  if (typeof value === 'number' && !Number.isFinite(value)) return false;
  if (typeof value === 'string' && value.length > 4000) return false;
  return schema.kind === 'enum' ? !!schema.options?.includes(value as string | number) : typeof value === schema.kind;
}

export function validValue(prop: CallProp, value: unknown): value is PropValue {
  if (prop.kind === 'array') return Array.isArray(value) && value.length <= 64 && value.every(v => scalar(prop.item!, v));
  return prop.kind !== 'unsupported' && scalar({ kind: prop.kind, options: prop.options }, value);
}

// JSX attribute strings have entity references, unlike JS string literals. Leave unfamiliar entities read-only.
const entities = new Map([['amp', '&'], ['quot', '"'], ['apos', "'"], ['lt', '<'], ['gt', '>'], ['nbsp', '\u00a0']]);
function jsxText(text: string) {
  let known = true;
  const decoded = text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, entity: string) => {
    const code = entity.startsWith('#') ? Number(entity.slice(1).replace(/^x/i, '0x')) : NaN;
    if (code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
    if (!entities.has(entity)) known = false;
    return entities.get(entity) ?? match;
  });
  return known ? decoded : undefined;
}

function literal(ts: TS, node: ts.Node) {
  if (ts.isStringLiteral(node)) return ts.isJsxAttribute(node.parent) ? jsxText(node.text) : node.text;
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword || ts.isJsxAttribute(node) && !node.initializer) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  return literalNumber(ts, node);
}

export function readEntries(ts: TS, el: Tag, schema: Fields) {
  const entries: Entry[] = [];
  function visit(parent: Container, fields: Fields, prefix: string) {
    const jsx = ts.isJsxAttributes(parent);
    const members = new Map<string, ts.JsxAttribute | ts.PropertyAssignment>(), duplicates = new Set<string>();
    let spread = -1;
    for (const m of parent.properties) {
      if (ts.isJsxSpreadAttribute(m)) { spread = m.pos; continue; }
      const name = propertyName(ts, m.name);
      if (!name || !(ts.isJsxAttribute(m) || ts.isPropertyAssignment(m))) {
        if (!jsx) return false;
        continue;
      }
      if (members.has(name)) duplicates.add(name);
      members.set(name, m);
    }
    if (!jsx && duplicates.size) return false;
    for (const key of new Set([...fields.keys(), ...members.keys()])) {
      if (entries.length >= 64) break;
      if (jsx && ['children', 'ref', 'key', 'dangerouslySetInnerHTML', 'data-chort-call', 'data-chort-src'].includes(key)) continue;
      const member = members.get(key), field = fields.get(key);
      const init = member?.initializer;
      const node = init && ts.isJsxExpression(init) ? init.expression : init ?? member;
      const name = prefix + key;
      const shape = field?.shape ?? { kind: 'unsupported' };
      const prop: CallProp = shape.kind === 'object' ? { name, kind: 'unsupported' } : { name, ...shape };
      if (field?.optional && spread < 0) prop.optional = true;
      if (duplicates.has(key) || spread >= 0 && (!member || spread > member.pos)) prop.blocked = 'ambiguous';
      else if (shape.kind === 'object') {
        if (node && ts.isObjectLiteralExpression(node)) {
          const start = entries.length;
          if (!visit(node, shape.fields, name + '.')) prop.blocked = 'ambiguous';
          else if (entries.length > start) continue;
          else prop.blocked = 'unsupported';
        } else prop.blocked = member ? 'computed' : 'unsupported';
      } else if (prop.kind === 'unsupported') prop.blocked = 'unsupported';
      else if (member) {
        const value = node && (ts.isArrayLiteralExpression(node) ? node.elements.map(n => literal(ts, n)) : literal(ts, node));
        if (validValue(prop, value)) prop.value = value;
        else prop.blocked = 'computed';
      }
      if (prop.blocked && init && prop.blocked !== 'ambiguous') prop.expression = init.getText().slice(0, 240);
      entries.push({ prop, parent, member, node });
    }
    return true;
  }
  visit(el.attributes, schema, '');
  return entries;
}

function js(value: PropValue): string {
  if (Array.isArray(value)) return '[' + value.map(js).join(', ') + ']';
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function initializer(value: PropValue, quote = '"') {
  return typeof value === 'string' && !value.includes(quote) && !/[&<>\\\x00-\x1f\u2028\u2029\ud800-\udfff]/.test(value)
    ? quote + value + quote : '{' + js(value) + '}';
}

// Replace just the selected AST range. A missing optional leaf can only be inserted into an existing literal.
export function changeLiteral(ts: TS, code: string, { prop, parent, member, node }: Entry, value?: PropValue) {
  const patch = (from: number, to: number, text: string) => code.slice(0, from) + text + code.slice(to);
  if (value === undefined) {
    if (!member) return code;
    let from = member.getStart(), to = member.end;
    if (ts.isObjectLiteralExpression(parent)) {
      const comma = code.slice(to, parent.end).match(/^\s*,/);
      if (comma) to += comma[0].length;
    }
    if (!code.slice(member.pos, from).trim()) from = member.pos;
    return patch(from, to, '');
  }
  if (!member) {
    const key = prop.name.split('.').at(-1)!;
    if (ts.isJsxAttributes(parent)) return patch(parent.end, parent.end, ' ' + key + (value === true ? '' : '=' + initializer(value)));
    const list = parent.properties, at = list.end;
    const separator = list.length && !list.hasTrailingComma ? ', ' : list.length ? ' ' : '';
    return patch(at, at, separator + (key.includes('-') ? JSON.stringify(key) : key) + ': ' + js(value));
  }
  if (!node) throw Error('Expected a literal');
  const start = node.getStart();
  if (ts.isJsxAttribute(node)) return patch(node.end, node.end, '=' + initializer(value));
  if (ts.isStringLiteral(node) && ts.isJsxAttribute(node.parent)) return patch(start, node.end, initializer(value, code[start]));
  if (ts.isStringLiteral(node) && typeof value === 'string' && code[start] === "'") {
    return patch(start, node.end, "'" + js(value).slice(1, -1).replace(/'/g, "\\'") + "'");
  }
  if (ts.isArrayLiteralExpression(node) && Array.isArray(value) && node.elements.length === value.length) {
    for (let i = value.length - 1; i >= 0; i--) {
      const element = node.elements[i];
      if (literal(ts, element) !== value[i]) code = patch(element.getStart(), element.end, js(value[i]));
    }
    return code;
  }
  return patch(start, node.end, js(value));
}
