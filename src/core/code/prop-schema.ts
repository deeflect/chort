import type ts from 'typescript';
import { readFile } from 'node:fs/promises';
import type { PropScalar } from '../../shared/code.ts';
import { resolveLocalImport } from './graph.ts';
import { localFile } from './manifest.ts';

type TS = typeof import('typescript');
type Shape = PropScalar | { kind: 'array'; item: PropScalar } | { kind: 'object'; fields: Fields } | { kind: 'unsupported' };
type Fields = Map<string, { shape: Shape; optional: boolean }>;
const unsupported = { kind: 'unsupported' } as const;
const object = (fields: Fields): Shape => ({ kind: 'object', fields });
const choices = (options: (string | number)[]): Shape =>
  options.length && options.length <= 24 && options.every(o => typeof o === 'number' ? Number.isFinite(o) : o.length <= 256)
    ? { kind: 'enum', options: [...new Set(options)] } : unsupported;

export function propertyName(ts: TS, name: ts.Node | undefined) {
  return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) && /^[A-Za-z_$][\w$-]{0,59}$/.test(name.text) && name.text !== '__proto__' ? name.text : undefined;
}

export function literalNumber(ts: TS, node: ts.Node) {
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) {
    if (node.operator === ts.SyntaxKind.MinusToken) return -Number(node.operand.text);
    if (node.operator === ts.SyntaxKind.PlusToken) return Number(node.operand.text);
  }
}

// Follow only declarations referenced by the component signature. No compiler host, package imports or project execution.
export async function propSchema(ts: TS, root: string, file: string, exportName: string): Promise<Fields> {
  const files = new Map<string, ts.SourceFile>(), imports = new Map<string, string | null>();
  let budget = 512;
  async function load(path: string) {
    if (!files.has(path) && files.size < 16) {
      const code = await localFile(root, path).then(p => readFile(p, 'utf8')).catch(() => undefined);
      if (!code || code.length > 1_000_000) return;
      const ast = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
      if ((ast as ts.SourceFile & { parseDiagnostics: unknown[] }).parseDiagnostics.length) return;
      files.set(path, ast);
    }
    return files.get(path);
  }
  async function declaration(ast: ts.SourceFile, name: string, exported = false, depth = 0): Promise<ts.Node | undefined> {
    if (depth > 10 || --budget < 0) return;
    async function imported(spec: ts.Expression, id: string) {
      if (!ts.isStringLiteral(spec)) return;
      const key = ast.fileName + '\0' + spec.text;
      if (!imports.has(key) && imports.size < 16) imports.set(key, await resolveLocalImport(root, ast.fileName, spec.text));
      const path = imports.get(key), remote = path && await load(path);
      if (remote) return declaration(remote, id, true, depth + 1);
    }
    for (const s of ast.statements) {
      if (exported && ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause)) {
        const hit = s.exportClause.elements.find(e => e.name.text === name);
        if (hit) {
          const id = (hit.propertyName ?? hit.name).text;
          return s.moduleSpecifier ? imported(s.moduleSpecifier, id) : declaration(ast, id, false, depth + 1);
        }
      }
      if (exported && name === 'default' && ts.isExportAssignment(s)) {
        return ts.isIdentifier(s.expression) ? declaration(ast, s.expression.text, false, depth + 1) : s.expression;
      }
      if (!exported && ts.isImportDeclaration(s) && s.importClause) {
        const { namedBindings, name: alias } = s.importClause;
        if (alias?.text === name) return imported(s.moduleSpecifier, 'default');
        const hit = namedBindings && ts.isNamedImports(namedBindings) && namedBindings.elements.find(e => e.name.text === name);
        if (hit) return imported(s.moduleSpecifier, (hit.propertyName ?? hit.name).text);
      }
      if (exported && !(ts.canHaveModifiers(s) && ts.getModifiers(s)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))) continue;
      if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isFunctionDeclaration(s)) {
        const isDefault = exported && s.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword);
        if ((isDefault ? 'default' : s.name?.text) === name) return s;
      }
      if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) return d;
    }
  }
  const last = (n: ts.Node) => n.getText().split('.').pop()!;
  async function propsType(node: ts.Node | undefined, depth = 0): Promise<ts.TypeNode | undefined> {
    if (!node || depth > 5) return;
    if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node.parameters[0]?.type;
    if (ts.isVariableDeclaration(node)) {
      const fc = node.type && ts.isTypeReferenceNode(node.type) && /^(?:FC|FunctionComponent)$/.test(last(node.type.typeName)) ? node.type.typeArguments?.[0] : undefined;
      return fc ?? propsType(node.initializer, depth + 1);
    }
    if (ts.isIdentifier(node)) return propsType(await declaration(node.getSourceFile(), node.text), depth + 1);
    if (ts.isCallExpression(node) && /^(?:forwardRef|memo)$/.test(last(node.expression))) {
      return node.typeArguments?.[last(node.expression) === 'forwardRef' ? 1 : 0] ?? propsType(node.arguments[0], depth + 1);
    }
  }
  function variants(decl: ts.Node | undefined): Shape {
    const config = decl && ts.isVariableDeclaration(decl) && decl.initializer && ts.isCallExpression(decl.initializer) ? decl.initializer.arguments[1] : undefined;
    const table = config && ts.isObjectLiteralExpression(config) ? config.properties.find(p => propertyName(ts, p.name) === 'variants') : undefined;
    if (!table || !ts.isPropertyAssignment(table) || !ts.isObjectLiteralExpression(table.initializer)) return unsupported;
    const fields: Fields = new Map();
    for (const p of table.initializer.properties) {
      const name = propertyName(ts, p.name);
      if (!name || !ts.isPropertyAssignment(p) || !ts.isObjectLiteralExpression(p.initializer)) continue;
      const keys = p.initializer.properties.map(o => o.name && (ts.isIdentifier(o.name) || ts.isStringLiteral(o.name)) ? o.name.text : undefined);
      if (!keys.length || !keys.every(k => k !== undefined)) continue;
      fields.set(name, { optional: true, shape: keys.every(k => k === 'true' || k === 'false') ? { kind: 'boolean' } : choices(keys) });
    }
    return object(fields);
  }
  function merge(fields: Fields, other: Shape) {
    if (other.kind !== 'object') return;
    for (const [name, field] of other.fields) {
      const prev = fields.get(name);
      if (!prev) fields.set(name, field);
      else if (prev.shape.kind === 'object' && field.shape.kind === 'object') {
        const nested = new Map(prev.shape.fields);
        merge(nested, field.shape);
        fields.set(name, { shape: object(nested), optional: prev.optional && field.optional });
      } else fields.set(name, { shape: JSON.stringify(prev.shape) === JSON.stringify(field.shape) ? prev.shape : unsupported, optional: prev.optional && field.optional });
    }
  }
  async function shape(t: ts.TypeNode | ts.InterfaceDeclaration | undefined, depth = 0): Promise<Shape> {
    if (!t || depth > 16 || --budget < 0) return unsupported;
    const next = (node: ts.TypeNode | ts.InterfaceDeclaration) => shape(node, depth + 1);
    if (ts.isParenthesizedTypeNode(t) || ts.isTypeOperatorNode(t) && t.operator === ts.SyntaxKind.ReadonlyKeyword) return next(t.type);
    if (t.kind === ts.SyntaxKind.BooleanKeyword) return { kind: 'boolean' };
    if (t.kind === ts.SyntaxKind.StringKeyword) return { kind: 'string' };
    if (t.kind === ts.SyntaxKind.NumberKeyword) return { kind: 'number' };
    if (ts.isLiteralTypeNode(t)) {
      const value = ts.isStringLiteral(t.literal) ? t.literal.text : literalNumber(ts, t.literal);
      return value === undefined ? unsupported : choices([value]);
    }
    if (ts.isUnionTypeNode(t)) {
      const parts = t.types.filter(p => p.kind !== ts.SyntaxKind.UndefinedKeyword && !(ts.isLiteralTypeNode(p) && p.literal.kind === ts.SyntaxKind.NullKeyword));
      if (parts.length === 1) return next(parts[0]);
      const values: (string | number)[] = [];
      for (const p of parts) {
        const result = await next(p);
        if (result.kind !== 'enum') return unsupported;
        values.push(...result.options!);
      }
      return values.every(v => typeof v === typeof values[0]) ? choices(values) : unsupported;
    }
    const fields: Fields = new Map();
    if (ts.isIntersectionTypeNode(t)) {
      for (const part of t.types) merge(fields, await next(part));
      return object(fields);
    }
    if (ts.isTypeLiteralNode(t) || ts.isInterfaceDeclaration(t)) {
      for (const m of t.members) {
        const name = propertyName(ts, m.name);
        if (!name) continue;
        const value = ts.isPropertySignature(m) && m.type && !fields.has(name) ? await next(m.type) : unsupported;
        fields.set(name, { optional: !!m.questionToken, shape: value });
      }
      if (ts.isInterfaceDeclaration(t)) for (const clause of t.heritageClauses ?? []) for (const base of clause.types) merge(fields, await next(base));
      return object(fields);
    }
    const ref = ts.isTypeReferenceNode(t) ? t.typeName : ts.isExpressionWithTypeArguments(t) ? t.expression : undefined;
    const name = ref?.getText(), args = ts.isTypeReferenceNode(t) || ts.isExpressionWithTypeArguments(t) ? t.typeArguments : undefined;
    const item = ts.isArrayTypeNode(t) ? t.elementType : name === 'Array' || name === 'ReadonlyArray' ? args?.[0] : undefined;
    if (item) {
      const element = await next(item);
      return element.kind === 'object' || element.kind === 'array' || element.kind === 'unsupported' ? unsupported : { kind: 'array', item: element };
    }
    if (!ref || !name) return unsupported;
    if (args && ['Pick', 'Omit', 'Partial', 'Readonly', 'Required'].includes(name)) {
      const base = await next(args[0]);
      if (base.kind !== 'object') return unsupported;
      const keys = name === 'Pick' || name === 'Omit' ? await next(args[1]) : undefined;
      if (keys && keys.kind !== 'enum') return unsupported;
      for (const [key, field] of base.fields) {
        if (keys && keys.options!.includes(key) !== (name === 'Pick')) continue;
        fields.set(key, { shape: field.shape, optional: name === 'Partial' || name !== 'Required' && field.optional });
      }
      return object(fields);
    }
    if (last(ref) === 'VariantProps' && args?.[0] && ts.isTypeQueryNode(args[0])) return variants(await declaration(t.getSourceFile(), args[0].exprName.getText()));
    if (last(ref) === 'ButtonHTMLAttributes' || /^ComponentProps(?:WithoutRef|WithRef)?$/.test(last(ref)) && args?.[0] && ts.isLiteralTypeNode(args[0]) && ts.isStringLiteral(args[0].literal) && args[0].literal.text === 'button') {
      fields.set('disabled', { optional: true, shape: { kind: 'boolean' } });
      return object(fields);
    }
    const decl = await declaration(t.getSourceFile(), name);
    if (decl && ts.isInterfaceDeclaration(decl)) return next(decl);
    if (decl && ts.isTypeAliasDeclaration(decl)) return next(decl.type);
    return unsupported;
  }
  const ast = await load(file);
  const result = ast && await shape(await propsType(await declaration(ast, exportName, true)));
  return result?.kind === 'object' ? result.fields : new Map();
}

export type { Fields };
