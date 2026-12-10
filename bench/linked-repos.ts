// Linked-repo onboarding benchmark: links realistic Vite/React repos the way Code Mode does and reports what its checks find.
// node --experimental-strip-types bench/linked-repos.ts [--csv] [--repo /path/to/repo ...]
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyzeSystemUsage, linkedScope } from '../src/core/code/graph.ts';
import { lintManifest, lintProjectArchitecture, lintSystemGraph, projectChecks, projectRevision, sortLintIssues, type Issue } from '../src/core/code/check.ts';
import { editStyle, sourceFiles } from '../src/core/code/source.ts';
import { type Manifest } from '../src/core/code/manifest.ts';

export type RepoResult = {
  name: string; ok: boolean; diagnosticsCount: number; lintCount: number; lintByRule: Record<string, number>;
  usedByResolved: number; unregisteredRepeats: number; editStyleMode: 'tailwind' | 'inline' | 'n/a'; durationMs: number; notes: string;
  usedBy: Record<string, string[]>; repeatSources: string[]; lint: Issue[];
};
type Archetype = { name: string; root: string; files: Record<string, string>; hoisted?: boolean; stubs?: Record<string, string>; expect: (r: RepoResult) => string[] };

const chortModules = join(dirname(fileURLToPath(import.meta.url)), '../node_modules');
const slug = (file: string) => (file.split('/').pop() ?? file).replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'item';

// ---------- archetypes ----------
const TAILWIND_TOKENS = `@import "tailwindcss";\n@theme {\n  --color-background: #ffffff;\n  --color-foreground: #111111;\n  --color-primary: #2563eb;\n  --color-primary-foreground: #ffffff;\n  --radius-md: 8px;\n}\n`;
const tsconfig = (include: string[], extra: Record<string, unknown> = {}) => JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', jsx: 'react-jsx', strict: true, noEmit: true, skipLibCheck: true, types: [], ...extra }, include }, null, 2);
const button = (hover = true) => `import type { ReactNode } from 'react';\n\nexport function Button({ children }: { children: ReactNode }) {\n  return (\n    <button type="button" className="rounded-md bg-primary px-4 py-2 text-primary-foreground ${hover ? 'hover:opacity-90 ' : ''}focus-visible:outline-2 disabled:opacity-50">\n      {children}\n    </button>\n  );\n}\n`;
const board = (name: string, imports: string, body: string) => `${imports}\n\nexport default function ${name}() {\n  return (\n    <main className="min-h-dvh bg-background p-8 text-foreground">\n${body}\n    </main>\n  );\n}\n`;
const pkg = (deps: Record<string, string>) => JSON.stringify({ name: 'app', private: true, type: 'module', dependencies: { react: '^19.0.0', ...deps } }, null, 2);

const ARCHETYPES: Archetype[] = [
  {
    name: 'vite-tailwind-clean', root: '',
    files: {
      'package.json': pkg({ tailwindcss: '^4.0.0' }), 'tsconfig.json': tsconfig(['ui', 'boards']), 'tokens.css': TAILWIND_TOKENS, 'ui/Button.tsx': button(),
      'boards/home.board.tsx': board('Home', "import { Button } from '../ui/Button';", '      <h1 className="text-2xl font-semibold">Welcome back</h1>\n      <Button>Get started</Button>'),
    },
    expect: r => [...r.lintCount ? [`expected a clean repo, got ${r.lintCount} lints`] : [], ...r.editStyleMode !== 'tailwind' ? [`editStyle used ${r.editStyleMode}, expected tailwind`] : []],
  },
  {
    name: 'shadcn-tsconfig-app', root: '',
    files: {
      'package.json': pkg({ tailwindcss: '^4.0.0', zustand: '^5.0.0' }),
      'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }] }, null, 2),
      'tsconfig.app.json': tsconfig(['src'], { paths: { '@/*': ['./src/*'] } }),
      'tokens.css': TAILWIND_TOKENS, 'src/ui/Button.tsx': button(),
      'src/boards/dashboard.board.tsx': board('Dashboard', "import { Button } from '@/ui/Button';", '      <h1 className="text-2xl font-semibold">Dashboard</h1>\n      <Button>New report</Button>'),
      'src/api/client.ts': "export async function getUser() {\n  const res = await fetch('/api/user');\n  return res.json();\n}\n",
      'src/store/app.ts': "import { create } from 'zustand';\n\nexport const useApp = create<{ count: number }>(() => ({ count: 0 }));\n",
    },
    stubs: { zustand: 'export declare function create<T>(init: () => T): () => T;\n' },
    expect: r => [
      ...r.lint.filter(i => i.rule === 'banned-dependency').map(i => `banned-dependency leaked from ${i.file}`),
      ...r.usedBy.button?.includes('dashboard-board') ? [] : ['@/ui/Button not resolved into dashboard usedBy'],
    ],
  },
  {
    name: 'css-modules-bem', root: '',
    files: {
      'package.json': pkg({}), 'tsconfig.json': tsconfig(['src']), 'tokens.css': ':root {\n  --card-bg: #ffffff;\n  --card-fg: #111111;\n}\n',
      'src/boards/card.module.css': '.card {\n  padding: 24px;\n  background: var(--card-bg);\n  color: var(--card-fg);\n}\n',
      'src/boards/card.board.tsx': "import './card.module.css';\n\nexport default function CardBoard() {\n  return (\n    <div className=\"card\">\n      <h1>Quarterly report</h1>\n    </div>\n  );\n}\n",
    },
    expect: r => r.editStyleMode === 'inline' ? [] : [`editStyle used ${r.editStyleMode}, expected inline style`],
  },
  {
    name: 'multi-board-src-shared', root: '',
    files: {
      'package.json': pkg({ tailwindcss: '^4.0.0' }), 'tsconfig.json': tsconfig(['src']), 'tokens.css': TAILWIND_TOKENS,
      'src/components/Card.tsx': "import type { ReactNode } from 'react';\n\nexport function Card({ title, children }: { title: string; children: ReactNode }) {\n  return (\n    <section className=\"rounded-md bg-background p-4\">\n      <h2 className=\"text-xl font-semibold\">{title}</h2>\n      {children}\n    </section>\n  );\n}\n",
      'src/boards/pricing.board.tsx': board('Pricing', "import { Card } from '../components/Card';", '      <Card title="Pro plan"><p>Everything in Free, plus priority support.</p></Card>'),
      'src/boards/team.board.tsx': board('Team', "import { Card } from '../components/Card';", '      <Card title="Our team"><p>Six people across three time zones.</p></Card>'),
    },
    expect: r => [...r.repeatSources.includes('src/components/Card.tsx') ? [] : ['src/components/Card.tsx missing from unregisteredRepeats'], ...r.unregisteredRepeats === 1 ? [] : [`expected 1 unregistered repeat, got ${r.unregisteredRepeats}`]],
  },
  {
    // Tailwind is declared only in the monorepo root, and node_modules is hoisted there too: the linked root is packages/web.
    name: 'monorepo-hoisted', root: 'packages/web', hoisted: true,
    files: {
      'package.json': JSON.stringify({ name: 'mono', private: true, workspaces: ['packages/*'], dependencies: { tailwindcss: '^4.0.0', react: '^19.0.0' } }, null, 2),
      'packages/web/package.json': JSON.stringify({ name: '@mono/web', private: true, type: 'module' }, null, 2),
      'packages/web/tsconfig.json': tsconfig(['src']), 'packages/web/tokens.css': ':root {\n  --color-primary: #2563eb;\n}\n',
      'packages/web/src/index.css': '@import "tailwindcss";\n',
      'packages/web/src/ui/Button.tsx': button(),
      'packages/web/src/boards/home.board.tsx': board('Home', "import { Button } from '../ui/Button';", '      <Button>Hoisted</Button>'),
    },
    expect: () => [], // the edge is reported through editStyleMode and notes, not failed on
  },
];

// ---------- repo plumbing ----------
async function put(dir: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) { await mkdir(dirname(join(dir, name)), { recursive: true }); await writeFile(join(dir, name), text); }
}
// A real node_modules with chort's react + typescript linked in, so tsc runs offline; stubs stand in for packages we do not ship.
async function nodeModules(dir: string, stubs: Record<string, string> = {}) {
  await mkdir(join(dir, 'node_modules'), { recursive: true });
  for (const name of ['react', 'react-dom', '@types', 'typescript']) await symlink(join(chortModules, name), join(dir, 'node_modules', name));
  for (const [name, dts] of Object.entries(stubs)) await put(join(dir, 'node_modules', name), { 'package.json': JSON.stringify({ name, types: 'index.d.ts' }), 'index.d.ts': dts });
}

// Boards are `boards/**.tsx`, system elements are `ui/*.tsx`; everything else is the app's own code.
function discover(files: string[], source: (file: string) => string): Manifest {
  const exported = (file: string) => /export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)/.exec(source(file))?.[1] ?? 'default';
  const unique = (ids: string[]) => ids.map((id, i) => ids.indexOf(id) === i ? id : `${id}-${i}`);
  const boards = files.filter(f => /(?:^|\/)boards\/.+\.[jt]sx$/.test(f)), ui = files.filter(f => /(?:^|\/)ui\/[^/]+\.[jt]sx$/.test(f));
  const boardIds = unique(boards.map(slug)), uiIds = unique(ui.map(slug));
  return {
    version: 1, linkedRoot: 'repo',
    boards: boards.map((module, i) => ({ id: boardIds[i], name: boardIds[i], module, export: exported(module), viewports: [{ width: 1280, height: 800 }] })),
    ...ui.length ? { system: { elements: ui.map((module, i) => ({ id: uiIds[i], name: uiIds[i], module, source: module, export: exported(module) })) } } : {},
  };
}

// What the Code Mode inspector does to the first board element, then undone. Inline `style` means the repo was not seen as Tailwind.
async function probeEditStyle(root: string, board: string): Promise<{ mode: RepoResult['editStyleMode']; note?: string }> {
  const path = join(root, board), before = await readFile(path, 'utf8');
  const open = /<(?:main|div|section|article)\b/.exec(before);
  if (!open) return { mode: 'n/a', note: 'no element to edit in first board' };
  const head = before.slice(0, open.index).split('\n');
  try {
    const done = await editStyle(root, `${board}:${head.length}:${head[head.length - 1].length + 1}`, { prop: 'padding', value: '16px' });
    if (done.conflict) return { mode: 'n/a', note: 'editStyle conflicted' };
    const after = await readFile(path, 'utf8');
    return { mode: after.includes('style={{') && !before.includes('style={{') ? 'inline' : after === before ? 'n/a' : 'tailwind' };
  } finally { await writeFile(path, before); }
}

async function ancestorTailwind(root: string) {
  for (let dir = dirname(root); dir !== dirname(dir); dir = dirname(dir)) {
    if (/"(?:tailwindcss|@tailwindcss\/[\w.-]+)"\s*:/.test(await readFile(join(dir, 'package.json'), 'utf8').catch(() => ''))) return true;
  }
  return false;
}

async function measure(name: string, root: string, expect: Archetype['expect'] | undefined): Promise<RepoResult> {
  const t0 = performance.now(), notes: string[] = [];
  const blank: RepoResult = { name, ok: false, diagnosticsCount: 0, lintCount: 0, lintByRule: {}, usedByResolved: 0, unregisteredRepeats: 0, editStyleMode: 'n/a', durationMs: 0, notes: '', usedBy: {}, repeatSources: [], lint: [] };
  let result = blank;
  try {
    const rev = await projectRevision(root);
    const { diagnostics, lint: rawLint, sources: allSources } = await projectChecks()(root, rev);
    const manifest = discover(await sourceFiles(root), file => allSources.get(file) ?? '');
    const scope = await linkedScope(root, manifest);
    const sources = new Map([...allSources].filter(([file]) => scope.has(file)));
    const usage = await analyzeSystemUsage(root, manifest);
    const lint = sortLintIssues([...rawLint.filter(i => scope.has(i.file)), ...lintManifest(manifest), ...lintSystemGraph(usage), ...lintProjectArchitecture(sources, manifest, new Set())]);
    const lintByRule: Record<string, number> = {};
    for (const i of lint) lintByRule[i.rule] = (lintByRule[i.rule] ?? 0) + 1;
    const edit = manifest.boards.length ? await probeEditStyle(root, manifest.boards[0].module) : { mode: 'n/a' as const };
    if (edit.note) notes.push(edit.note);
    if (edit.mode === 'inline' && await ancestorTailwind(root)) notes.push('tailwind declared only in a parent package.json (hoisted); editStyle wrote inline style');
    const diagnosticsCount = diagnostics.split('\n').filter(line => /error TS\d+/.test(line)).length;
    if (diagnosticsCount) notes.push(`tsc: ${diagnostics.split('\n').find(line => /error TS\d+/.test(line))!.slice(0, 120)}`);
    const usedBy = Object.fromEntries(Object.values(usage.items).map(item => [item.id, item.usedBy]));
    result = { ...blank, diagnosticsCount, lintCount: lint.length, lintByRule, usedByResolved: Object.values(usedBy).reduce((n, ids) => n + ids.length, 0), unregisteredRepeats: usage.unregisteredRepeats.length, editStyleMode: edit.mode, usedBy, repeatSources: usage.unregisteredRepeats.map(r => r.source), lint };
    const failures = [...expect?.(result) ?? [], ...manifest.boards.length ? [] : ['no boards']];
    notes.push(...failures);
    result.ok = !diagnosticsCount && !failures.length;
  } catch (error) { notes.push(`crashed: ${(error as Error).message}`); }
  return { ...result, durationMs: Math.round(performance.now() - t0), notes: notes.join('; ') };
}

export async function runLinkedRepoBenchmark(options: { repos?: string[]; builtIn?: boolean } = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'chort-linked-')));
  const results: RepoResult[] = [];
  try {
    if (options.builtIn !== false) for (const a of ARCHETYPES) {
      const repo = join(dir, a.name);
      await put(repo, a.files);
      await nodeModules(a.hoisted ? repo : join(repo, a.root), a.stubs);
      results.push(await measure(a.name, join(repo, a.root), a.expect));
    }
    for (const path of options.repos ?? []) results.push(await measure(path.split('/').filter(Boolean).pop() ?? path, await realpath(resolve(path)), undefined));
  } finally { await rm(dir, { recursive: true, force: true }); }
  const passed = results.filter(r => r.ok).length;
  return { results, passed, total: results.length, gate: `Gate: ${passed}/${results.length} repos pass (target >= ${Math.ceil(results.length * 0.8)}/${results.length})` };
}

// ---------- CLI ----------
export const markdown = (rows: RepoResult[]) => {
  const head = ['repo', 'ok', 'tsc', 'lint', 'lint by rule', 'usedBy', 'repeats', 'editStyle', 'ms', 'notes'];
  const cell = (r: RepoResult) => [r.name, r.ok ? 'yes' : 'NO', String(r.diagnosticsCount), String(r.lintCount), Object.entries(r.lintByRule).map(([k, n]) => `${k}:${n}`).join(' ') || '-', String(r.usedByResolved), String(r.unregisteredRepeats), r.editStyleMode, String(r.durationMs), r.notes.replace(/\|/g, '/') || '-'];
  return [head, head.map(() => '---'), ...rows.map(cell)].map(c => `| ${c.join(' | ')} |`).join('\n');
};
export const csv = (rows: RepoResult[]) => {
  const q = (v: unknown) => `"${String(v).replace(/"/g, '""')}"`;
  const head = ['name', 'ok', 'diagnosticsCount', 'lintCount', 'lintByRule', 'usedByResolved', 'unregisteredRepeats', 'editStyleMode', 'durationMs', 'notes'];
  return [head.join(','), ...rows.map(r => [r.name, r.ok, r.diagnosticsCount, r.lintCount, q(JSON.stringify(r.lintByRule)), r.usedByResolved, r.unregisteredRepeats, r.editStyleMode, r.durationMs, q(r.notes)].join(','))].join('\n');
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const repos = argv.flatMap((arg, i) => arg === '--repo' && argv[i + 1] ? [argv[i + 1]] : []);
  const { results, gate } = await runLinkedRepoBenchmark({ repos });
  console.log(argv.includes('--csv') ? csv(results) : markdown(results));
  console.log(`\n${gate}`);
  process.exit(0);
}
