import type ts from 'typescript';
import { readFile } from 'node:fs/promises';
import type { CallProps, Manifest, PropRefusal, PropValue } from '../../shared/code.ts';
import { componentSource } from './component-source.ts';
import { localFile } from './manifest.ts';
import { propSchema } from './prop-schema.ts';
import { changeLiteral, readEntries, validValue } from './prop-literals.ts';
import { digest, jsx, parseAnchor, replaceFile, walk } from './source.ts';

type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const refuse = (reason: PropRefusal) => ({ conflict: true as const, reason });

function tagAt(file: string, code: string, line: number, column: number) {
  const { ts, ast } = jsx(file, code), targets: Tag[] = [];
  walk(ast, node => {
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
    const pos = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    if (pos.line + 1 === line && pos.character + 1 === column) targets.push(node);
  });
  if (targets.length !== 1 || (ast as ts.SourceFile & { parseDiagnostics: unknown[] }).parseDiagnostics.length) return;
  return { ts, ast, el: targets[0] };
}

// The tag the preview rendered, or nothing once the file has moved on from that render.
async function locate(root: string, source: string, hash: string) {
  const { file, line, column } = parseAnchor(source);
  const path = await localFile(root, file), code = await readFile(path, 'utf8');
  const at = digest(code) === hash ? tagAt(file, code, line, column) : undefined;
  return at && { ...at, file, path, code, line, column };
}

async function callSite(root: string, manifest: Manifest, source: string, hash: string) {
  const at = await locate(root, source, hash);
  if (!at) return refuse('stale');
  const { ts, ast, el } = at, tag = ts.isIdentifier(el.tagName) ? el.tagName.text : '';
  let target: { spec: string; name: string } | undefined;
  for (const s of ast.statements) {
    if (!tag || !ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || !s.importClause || s.importClause.isTypeOnly) continue;
    const { name, namedBindings } = s.importClause;
    const hit = namedBindings && ts.isNamedImports(namedBindings) ? namedBindings.elements.find(e => !e.isTypeOnly && e.name.text === tag) : undefined;
    if (name?.text === tag) target = { spec: s.moduleSpecifier.text, name: 'default' };
    else if (hit) target = { spec: s.moduleSpecifier.text, name: (hit.propertyName ?? hit.name).text };
  }
  const resolved = target && await componentSource(root, at.file, target.spec, target.name);
  if (!resolved) return refuse('unregistered');
  const { module } = resolved;
  const items = [
    ...(manifest.system?.components ?? []).map(item => ({ item, kind: 'component' as const })),
    ...(manifest.system?.elements ?? []).map(item => ({ item, kind: 'element' as const })),
  ];
  const matches = items.filter(({ item }) => (item.source ?? (item.module.startsWith('system/') ? undefined : item.module)) === module);
  const exact = matches.filter(({ item }) => item.export === resolved.name);
  const owner = exact.length === 1 ? exact[0] : matches.length === 1 && matches[0].item.source ? matches[0] : undefined;
  if (!owner && (!manifest.linkedRoot || matches.length)) return refuse('unregistered');
  const schema = await propSchema(ts, root, module, resolved.name);
  // A call inside a callback or loop renders once per item, so its literal is shared by rows nobody picked.
  let functions = 0, loop = false;
  for (let p: ts.Node = el.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p)) {
      functions++;
      if (ts.isCallExpression(p.parent) && !/(?:^|\.)(?:memo|forwardRef)$/.test(p.parent.expression.getText(ast))) loop = true;
    }
    if (ts.isIterationStatement(p, false)) loop = true;
  }
  return {
    ...at, repeated: functions > 1 || loop,
    component: owner ? { id: owner.item.id, name: owner.item.name, kind: owner.kind }
      : { id: module + '#' + resolved.name, name: tag, kind: 'component' as const, registered: false as const },
    schema, props: readEntries(ts, el, schema),
  };
}

export async function readCallProps(root: string, manifest: Manifest, source: string, hash: string): Promise<CallProps> {
  const site = await callSite(root, manifest, source, hash);
  if ('reason' in site) return site;
  return {
    conflict: false, hash, component: site.component, repeated: site.repeated,
    props: site.props.map(entry => entry.prop),
  };
}

// History lives in the editor session. A matching hash alone must never authorize caller-supplied JSX.
const undoKeys = new Set<string>();
const undoKey = (path: string, source: string, hash: string, tag: string) => digest(JSON.stringify([path, source, hash, tag]));
const same = (a?: PropValue, b?: PropValue) => JSON.stringify(a) === JSON.stringify(b);

export async function editProp(root: string, manifest: Manifest, source: string, o: {
  hash: string; name?: string; value?: PropValue; reset?: boolean; instances?: number; revert?: string;
}) {
  const site = o.revert === undefined ? await callSite(root, manifest, source, o.hash) : undefined;
  if (site && 'reason' in site) return site;
  const at = site ?? await locate(root, source, o.hash);
  if (!at) return refuse('stale');
  const { ts, ast, el, code, file } = at, start = el.getStart(ast), previous = code.slice(start, el.end);
  let updated: string;
  if (site) {
    if (site.repeated || o.instances !== 1) return refuse('repeated');
    const entry = site.props.find(p => p.prop.name === o.name);
    if (!entry) {
      const parent = site.props.find(p => o.name?.startsWith(p.prop.name + '.'))?.prop;
      if (parent?.blocked === 'computed' || parent?.blocked === 'ambiguous') return refuse(parent.blocked);
      throw Error('Unsupported prop value');
    }
    const { prop } = entry;
    if (prop.blocked === 'unsupported') throw Error('Unsupported prop value');
    if (prop.blocked) return refuse(prop.blocked);
    if (o.reset ? !prop.optional || o.value !== undefined : !validValue(prop, o.value)) throw Error('Unsupported prop value');
    if (same(prop.value, o.value)) return { conflict: false as const, hash: o.hash };
    updated = changeLiteral(ts, code, entry, o.value);
  } else {
    if (!undoKeys.has(undoKey(at.path, source, o.hash, o.revert!))) return refuse('stale');
    updated = code.slice(0, start) + o.revert + code.slice(el.end);
  }
  const after = tagAt(file, updated, at.line, at.column);
  if (!after) return refuse('ambiguous');
  if (previous.length > 4000 || after.el.getWidth() > 4000) throw Error('This tag is too long to edit here');
  if (site) {
    const check = readEntries(ts, after.el, site.schema).find(p => p.prop.name === o.name);
    if (!check || check.prop.blocked || !same(check.prop.value, o.value) || o.reset && check.member) return refuse('ambiguous');
  }
  if (!await replaceFile(at.path, updated, code)) return refuse('stale');
  const hash = digest(updated);
  undoKeys.add(undoKey(at.path, source, hash, previous));
  if (undoKeys.size > 1024) undoKeys.delete(undoKeys.values().next().value!);
  return { conflict: false as const, hash, revert: previous };
}
