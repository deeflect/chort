import { readFile } from 'node:fs/promises';
import { resolveLocalImport } from './graph.ts';
import { localFile } from './manifest.ts';
import { jsx } from './source.ts';

// Follow explicit re-exports only. A wildcard can have multiple owners.
export async function componentSource(root: string, from: string, spec: string, name: string) {
  const seen = new Set<string>();
  for (let i = 0; i < 10; i++) {
    const module = await resolveLocalImport(root, from, spec);
    if (!module || seen.has(module) || module.split('/').includes('node_modules')) return;
    seen.add(module);
    const { ast, ts } = jsx(module, await readFile(await localFile(root, module), 'utf8'));
    const exports = ast.statements.flatMap(node => {
      if (!ts.isExportDeclaration(node) || node.isTypeOnly || !node.exportClause || !ts.isNamedExports(node.exportClause)) return [];
      return node.exportClause.elements.filter(el => !el.isTypeOnly && el.name.text === name)
        .map(el => ({ spec: node.moduleSpecifier, name: (el.propertyName ?? el.name).text }));
    });
    if (exports.length > 1) return;
    const next = exports[0];
    if (!next?.spec) {
      // Also follow two-statement local barrels: `import { X } from './Y'; export { X };`
      if (next) {
        const localName = next.name;
        const imported = ast.statements.flatMap(s => {
          if (!ts.isImportDeclaration(s) || s.importClause?.isTypeOnly || !ts.isStringLiteral(s.moduleSpecifier)) return [];
          const clause = s.importClause;
          if (!clause) return [];
          const specText = s.moduleSpecifier.text;
          if (clause.name?.text === localName) return [{ spec: specText, name: 'default' }];
          if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
            return clause.namedBindings.elements
              .filter(el => !el.isTypeOnly && el.name.text === localName)
              .map(el => ({ spec: specText, name: (el.propertyName ?? el.name).text }));
          }
          return [];
        });
        if (imported.length === 1) { from = module; name = imported[0].name; spec = imported[0].spec; continue; }
      }
      const declared = ast.statements.some(s => {
        if (name === 'default' && ts.isExportAssignment(s)) return true;
        if (!ts.isFunctionDeclaration(s) && !ts.isVariableStatement(s)) return false;
        if (!s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) return false;
        if (s.modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) return name === 'default';
        return ts.isFunctionDeclaration(s) ? s.name?.text === name
          : s.declarationList.declarations.some(d => ts.isIdentifier(d.name) && d.name.text === name);
      });
      return declared || next ? { module, name, ast } : undefined;
    }
    if (!ts.isStringLiteral(next.spec)) return;
    from = module;
    name = next.name;
    spec = next.spec.text;
  }
}
