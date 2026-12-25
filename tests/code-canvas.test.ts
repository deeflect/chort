import { afterEach, beforeEach, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { createApplication } from '../src/core/main.ts';
import { attributeSource, digest, editStyle, editText, editToken, parseTokens, readTokens } from '../src/core/code/source.ts';
import { lintManifest, lintProjectArchitecture, lintSource, lintSystemGraph, projectRevision, sortLintIssues } from '../src/core/code/check.ts';
import { analyzeSystemUsage } from '../src/core/code/graph.ts';
import { promoteToCode } from '../src/core/code/promote.ts';
import { frameTarget } from '../src/core/code/frame.ts';
import { boardBridge } from '../src/core/code/bridge.ts';
import { identity, readManifest } from '../src/core/code/manifest.ts';
import { guard } from '../src/core/http.ts';

export async function freeCodePort() {
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0,'127.0.0.1',r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}
let app: Awaited<ReturnType<typeof createApplication>>, root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(),'chort-code-test-')));
  app = await createApplication({ workspace: root, dev: false, port: await freeCodePort() });
});
afterEach(async () => { await app.close(); await rm(root,{ recursive: true, force: true }); });
const call = async (action: string, args: Record<string,unknown>) => (await app.api('code/'+action,args)).body;
const create = async () => (await call('create',{name:'Draft'}) as {file:string}).file;

it('discovers and moves code bundles without loading Classic, inheriting duplicated trust, or executing project dependencies', async () => {
  const file = await create();
  expect(await app.files.list()).toMatchObject([{ file, kind:'code', artboards:1 }]);
  await expect(app.open.get(file)).rejects.toThrow('code_project');
  expect(await call('open',{file})).toMatchObject({trusted:false});
  for (const action of ['capture','check','start','comments','link','token','tokens']) await expect(call(action,{file})).rejects.toThrow('Trust');
  await call('trust',{file});
  const renamed = await app.files.rename(file,'Renamed');
  expect(renamed.file).toBe('Renamed.chort-code');
  expect(await call('open',{file:renamed.file})).toMatchObject({trusted:true});
  const copy = await app.files.duplicate(renamed.file);
  expect(await call('open',{file:copy.file})).toMatchObject({trusted:false});
  expect((await app.files.archive(copy.file,true)).kind).toBe('code');
  const invalid = join(root,renamed.file,'chort.json');
  const board = { id:'a',name:'A',module:'../no.tsx',export:'App',viewports:[{width:400,height:400}] };
  await writeFile(invalid,JSON.stringify({version:1,boards:[board]}));
  await expect(readManifest(invalid)).rejects.toThrow();
  expect((await identity(join(root,renamed.file))).split(':')[2]).toMatch(/^\d{10}$/);
});

it('binds only a trusted checkout locally and persists anchored comment replies, resolution and deletion', async () => {
  const file = await create(), repo = join(root,'repo');
  await mkdir(join(repo,'boards'),{recursive:true}); await writeFile(join(repo,'boards/welcome.board.tsx'),''); // linking drops a starter board the checkout lacks
  await call('trust',{file}); await call('link',{file,root:repo});
  expect(await readFile(join(root,file,'chort.json'),'utf8')).not.toContain(repo);
  const thread = await call('comment',{file,boardId:'welcome',source:'boards/welcome.board.tsx:8:4',instanceHint:2,text:'Change title',edit:{prop:'color',from:'ink',to:'muted'}}) as {id:string};
  const ref = {file,id:thread.id};
  await call('reply',{...ref,text:'Reviewed'}); await call('resolve',{...ref,note:'  Darkened the title  '});
  expect(await call('comments',{file})).toMatchObject([{status:'resolved',messages:[{text:'Change title'},{text:'Reviewed'},{text:'Darkened the title'}]}]);
  await call('delete-comment',ref);
  expect(await call('comments',{file})).toEqual([]);
  await call('trust',{file,trusted:false});
  await expect(call('comments',{file})).rejects.toThrow('Trust');
});

it('attributes intrinsic JSX at one-based source positions and refuses stale, dynamic or ambiguous edits', async () => {
  const code = 'const title = "Live";\nconst app = <div><p>Ready</p><p>{title}</p><Card /></div>;';
  const file = 'app.tsx', path = join(root,file);
  await writeFile(path,code);
  const transformed = attributeSource(file,code);
  expect(transformed.code).toContain('<p data-chort-src={"app.tsx:2:18"} data-chort-literal="'+digest(code)+'">Ready');
  expect(transformed.code).toContain('<Card />');
  expect(await editText(root,'app.tsx:2:18','stale','x')).toEqual({conflict:true});
  expect(await editText(root,'app.tsx:2:30',digest(code),'x')).toEqual({conflict:true});
  expect(await editText(root,'app.tsx:2:18',digest(code),'<{new}>')).toMatchObject({conflict:false});
  expect(await readFile(path,'utf8')).toContain('&#60;&#123;new&#125;&#62;');
  const literal = await readFile(path,'utf8');
  const empty = await editText(root,'app.tsx:2:18',digest(literal),'');
  expect(empty.conflict).toBe(false);
  expect(await editText(root,'app.tsx:2:18',empty.hash!,'Ready')).toMatchObject({conflict:false});
  expect(await readFile(path,'utf8')).toBe(code);
  await writeFile(join(root,'tokens.css'),'@theme { --ink: black; }\na { color: var(--ink); }');
  expect(await editToken(root,'--ink','white')).toMatchObject({uses:1,conflict:false});
  await expect(editToken(root,'--ink','red; display: none')).rejects.toThrow();
  await writeFile(join(root,'tokens.css'),':root { --ink: black } @theme { --ink: red }');
  expect(await editToken(root,'--ink','green')).toEqual({conflict:true});
});

it('reads editable theme declarations, their revision, and exact uses across source files', async () => {
  const file = await create(), dir = join(root,file);
  await call('trust',{file});
  const css = ':root { --brand: #abc; } @theme inline { --radius-md: 8px; } .local { --private: 3; color: var(--brand); }';
  await writeFile(join(dir,'tokens.css'),css);
  await writeFile(join(dir,'card.tsx'),"const style = {color:'var( --brand, red)',borderRadius:'var(--radius-md)',fill:'var(--brand-secondary)'}");
  const before = { hash:digest(css), tokens:[{name:'--brand',group:'Colors',value:'#abc',uses:2},{name:'--radius-md',group:'Radius',value:'8px',uses:1}] };
  expect(await call('tokens',{file})).toEqual(before);
  expect(await call('token',{file,name:'--brand',value:'#fed',hash:before.hash})).toMatchObject({conflict:false,uses:2});
  expect(await call('token',{file,name:'--brand',value:'#123',hash:before.hash})).toEqual({conflict:true});
});

it('counts Tailwind v4 theme utilities, edits TSX styles with exact undo, and reflects thumb updates in modifiedAt', async () => {
  const file = await create(), dir = join(root,file);
  await call('trust',{file});
  await writeFile(join(dir,'tokens.css'),'@import "tailwindcss";\n@theme { --color-card: #faf7f1; --color-foreground: #2b221d; --radius-sm: 3px; --font-display: Georgia, serif; }\n');
  const tsx = [
    'const extra = "ring-1";',
    'export function Demo({ cls }: { cls: string }) {',
    '  return (',
    '    <div className="p-4 sm:px-10 text-foreground text-sm hover:bg-card rounded-sm font-display">',
    '      <button className={`relative rounded-sm ${extra}`}>Go</button>',
    '      <section className={cls}>Body</section>',
    '    </div>',
    '  );',
    '}',
  ].join('\n');
  await writeFile(join(dir,'demo.tsx'),tsx);
  const tokens = await call('tokens',{file}) as { tokens: { name: string; uses: number }[] };
  expect(Object.fromEntries(tokens.tokens.map(t => [t.name, t.uses]))).toMatchObject({
    '--color-card': 1, '--color-foreground': 1, '--radius-sm': 2, '--font-display': 1,
  });

  // Static className: replaces conflicting unprefixed utility while preserving sm:/hover: and color classes.
  const pad = await editStyle(dir,'demo.tsx:4:5',{ prop:'padding', value:'24px' });
  expect(pad.conflict).toBe(false);
  let code = await readFile(join(dir,'demo.tsx'),'utf8');
  expect(code).toContain('className="sm:px-10 text-foreground text-sm hover:bg-card rounded-sm font-display p-6"');

  const size = await editStyle(dir,'demo.tsx:4:5',{ prop:'font-size', value:'18px' });
  expect(size.conflict).toBe(false);
  code = await readFile(join(dir,'demo.tsx'),'utf8');
  expect(code).toContain('text-foreground');
  expect(code).toContain('text-lg');
  expect(code).not.toContain('text-sm');

  // Exact undo restores previous opening tag.
  const undone = await editStyle(dir,'demo.tsx:4:5',{ hash:size.hash, revert:size.revert });
  expect(undone.conflict).toBe(false);
  expect(await readFile(join(dir,'demo.tsx'),'utf8')).toContain('text-sm');

  // Template literal className edits head safely.
  const tpl = await editStyle(dir,'demo.tsx:5:7',{ prop:'background-color', value:'var(--color-card)' });
  expect(tpl.conflict).toBe(false);
  expect(await readFile(join(dir,'demo.tsx'),'utf8')).toContain('className={`relative rounded-sm bg-card ${extra}`}');

  // Dynamic className falls back to inline style object.
  const dyn = await editStyle(dir,'demo.tsx:6:7',{ prop:'gap', value:'12px' });
  expect(dyn.conflict).toBe(false);
  expect(await readFile(join(dir,'demo.tsx'),'utf8')).toContain('<section className={cls} style={{ gap: "12px" }}>');

  // Template literal whose head ends mid-token falls back to inline style instead of corrupting the prefix.
  await writeFile(join(dir,'prefix.tsx'),'export const Btn = ({ v }: { v: string }) => <button className={`px-2 btn-${v}`}>Go</button>;\n');
  const pref = await editStyle(dir,'prefix.tsx:1:46',{ prop:'padding', value:'16px' });
  expect(pref.conflict).toBe(false);
  expect(await readFile(join(dir,'prefix.tsx'),'utf8')).toContain('<button className={`px-2 btn-${v}`} style={{ padding: "16px" }}>');

  // Rejects unsafe values.
  await expect(editStyle(dir,'demo.tsx:4:5',{ prop:'padding', value:'12px; color: red' })).rejects.toThrow();

  // Writing a newer thumbnail advances FileInfo.modifiedAt so Home busts image cache.
  const beforeInfo = await app.files.info(file);
  expect(beforeInfo.thumb).toBeNull();
  await new Promise(r => setTimeout(r, 20));
  await mkdir(join(dir,'.cache'),{ recursive:true });
  await writeFile(join(dir,'.cache','thumb.webp'),'fake-webp');
  const afterInfo = await app.files.info(file);
  expect(afterInfo.thumb).toBe(`/api/thumb?file=${encodeURIComponent(file)}`);
  expect(new Date(afterInfo.modifiedAt).getTime()).toBeGreaterThanOrEqual(new Date(beforeInfo.modifiedAt).getTime());
});

it('revisions include source changes and deterministic design checks report each rule', async () => {
  const file = join(root,'x.tsx');
  await writeFile(file,'a');
  const before = await projectRevision(root);
  await writeFile(file,'b');
  expect(await projectRevision(root)).not.toBe(before);
  expect(lintSource('ui/App.tsx',[
    "import { create } from 'zustand';",
    "import { x } from 'chort';",
    "import { useForm } from 'react-hook-form';",
    'className="bg-[#123456]"',
    'color: oklch(0.5 0.1 20);',
    'transition: width .2s;',
    'className="transition-all outline-none"',
    'className="hover:font-semibold focus:border-2"',
    'setInterval(() => {}, 16);',
    'animation-duration: .01ms !important;',
    '<p>Lorem ipsum dolor</p>',
    '<section className="min-h-screen" style={{ willChange: "transform" }} />',
    'transition: backdrop-filter 200ms;',
    '<div onClick={() => open()}>Row</div>',
    '<button onClick={() => close()}><X /></button>',
    ...'x'.repeat(182).split(''),
  ].join('\n')).map(f=>f.rule)).toEqual([
    'file-length',
    'banned-dependency',
    'banned-dependency',
    'banned-dependency',
    'raw-color',
    'raw-color',
    'layout-transition',
    'layout-transition',
    'outline-none',
    'hover-layout-class',
    'timer-animation',
    'reduced-motion-kill',
    'placeholder-copy',
    'viewport-height',
    'expensive-animation',
    'expensive-animation',
    'clickable-non-button',
    'unlabeled-icon-button',
  ]);
  expect(lintSource('ok.tsx', [
    'className="outline-none focus-visible:ring-2 min-h-dvh hover:bg-card hover:scale-105"',
    '<div role="button" onClick={() => open()}>Row</div>',
    '<button aria-label="Close" onClick={() => close()}><X /></button>',
    '<button onClick={() => close()}><X /> Close</button>',
  ].join('\n'))).toEqual([]);
  for (const rel of ['tokens.css', 'motion.ts', 'fixtures.ts', 'boards/welcome.board.tsx']) {
    expect(lintSource(rel, await readFile(join(process.cwd(), 'templates/code', rel), 'utf8')), rel).toEqual([]);
  }
  expect(lintManifest({
    version: 1,
    boards: [],
    system: {
      elements: [
        { id: 'button', name: 'Button', group: 'Controls', module: 'system/elements.tsx', export: 'ButtonElement', source: 'ui/Button.tsx' },
        { id: 'row', name: 'Row', module: 'system/elements.tsx', export: 'RowElement', source: 'ui/RowList.tsx' },
        { id: 'row-list', name: 'Row list', module: 'system/elements.tsx', export: 'RowListElement', source: 'ui/RowList.tsx' },
        { id: 'app-shelf', name: 'App shelf', module: 'system/elements.tsx', export: 'AppShelfElement', source: 'sections/AppShelf.tsx' },
      ],
      components: [
        { id: 'site-footer', name: 'Site footer', group: 'Navigation', module: 'system/components.tsx', export: 'SiteFooterComponent', source: 'components/SiteFooter.tsx', widths: [1280, 390] },
        { id: 'home-shell', name: 'Home shell', module: 'boards/home.board.tsx', export: 'Home', source: 'boards/home.board.tsx' },
      ],
    },
  }).map(i => i.rule)).toEqual(['system-element-wrapper', 'system-element-section', 'system-element-wrapper', 'system-component-board']);
});

it('lints Code Mode copy without color false positives and catches palette, hover, icon-button and ui shell issues', () => {
  const rules = (file: string, ...lines: string[]) => lintSource(file, lines.join('\n')).map(i => i.rule);
  expect(rules('boards/a.board.tsx', '<p>Order #1042 &#169; 2026 &#x2014; Issue #2801</p>', "export const orders = [{ id: '#4821', total: 12 }];")).toEqual([]);
  expect(rules('boards/a.board.tsx', '<p className="text-[#123456]">x</p>', 'const s = { color: "#111" };', '<path fill="#000" />', 'background: lab(50% 40 59);', 'color: hwb(12 50% 0%);', 'const c = "#abc";'))
    .toEqual(Array(6).fill('raw-color'));
  expect(rules('styles.css', '.a { --x: #1042; }')).toEqual(['raw-color']);
  // motion.ts is where hand-written frame loops belong; flagging them there made agents delete the animation.
  for (const file of ['motion.ts', 'src/motion.ts']) expect(rules(file, 'this.frame = requestAnimationFrame(tick);'), file).toEqual([]);
  expect(lintSource('boards/a.board.tsx', 'requestAnimationFrame(tick);')).toMatchObject([{ rule: 'timer-animation', message: expect.stringMatching(/motion\.ts.*never delete/) }]);
  for (const file of ['tokens.css', 'src/tokens.css', 'styles/tokens.css']) expect(rules(file, ':root { --brand: #abc; --ink: oklch(0.2 0 0); }', '.x { @apply bg-gray-500; }'), file).toEqual([]);
  expect(rules('boards/a.board.tsx', '<p className="text-gray-500 hover:bg-red-50">x</p>', '<p className="text-primary bg-muted/50 to-transparent">x</p>')).toEqual(['tailwind-palette-color']);
  expect(rules('boards/a.board.tsx', 'className="hover:border"', 'className="hover:w-12"', 'className="focus:h-[2px]"', 'className="hover:tracking-wide"', 'className="hover:border-primary hover:bg-card"'))
    .toEqual(Array(4).fill('hover-layout-class'));
  expect(rules('ui/Field.tsx', '<input', '  className={cn(', '    "outline-none",', '    "focus-visible:ring-2",', '  )}', '/>', '', '', '', '<div className="outline-none" />')).toEqual(['outline-none']);
  expect(rules('ui/Bar.tsx', '<Button variant="ghost" onClick={close}>', '  <X className="size-4" />', '</Button>', '<Button aria-label="Close"><X /></Button>', '<Button><svg viewBox="0 0 1 1"><path d="M0 0" /></svg></Button>', '<Button>Save</Button>'))
    .toEqual(['unlabeled-icon-button', 'unlabeled-icon-button']);
  expect(rules('ui/Card.tsx', '<div className="min-h-dvh">x</div>')).toEqual(['ui-viewport-shell']);
  expect(rules('boards/a.board.tsx', '<div className="min-h-dvh">x</div>')).toEqual([]);
  const long = Array<string>(300).fill('x');
  expect(rules('boards/long.board.tsx', ...long)).toEqual([]);
  expect(rules('fixtures.ts', ...Array<string>(900).fill('x'))).toEqual([]);
  expect(rules('ui/Long.tsx', ...long)).toEqual(['file-length']);
  expect(lintSource('ui/Card.tsx', '<div className="min-h-dvh" />')).toEqual([{ file: 'ui/Card.tsx', line: 1, rule: 'ui-viewport-shell', message: expect.stringContaining('ui/') }]);
  expect(lintManifest({ version: 1, boards: [], system: { components: [{ id: 'home', name: 'Home', module: 'boards/home.board.tsx', export: 'Home' }] } })[0].message).toMatch(/components\//);
});

it('keeps Tailwind v4 size/leading classes on color edits and replaces them on font-size edits', async () => {
  const sizes = 'text-2xl/tight text-sm/6 text-[15px]/relaxed text-[length:var(--fs)]';
  await writeFile(join(root,'tokens.css'),'@import "tailwindcss";\n');
  await writeFile(join(root,'t.tsx'),`export const T = () => <p className="${sizes} text-muted">x</p>;\n`);
  expect((await editStyle(root,'t.tsx:1:24',{ prop:'color', value:'var(--color-primary)' })).conflict).toBe(false);
  expect(await readFile(join(root,'t.tsx'),'utf8')).toContain(`className="${sizes} text-primary"`);
  expect((await editStyle(root,'t.tsx:1:24',{ prop:'font-size', value:'18px' })).conflict).toBe(false);
  expect(await readFile(join(root,'t.tsx'),'utf8')).toContain('className="text-primary text-lg"');
});

it('emits Code edits for chort wait, finds workspace-wide Code comments, compacts list_boards and explains bad ids', async () => {
  const file = await create(), dir = join(root, file);
  await call('trust', { file });
  const since = new Date(Date.now() - 1000).toISOString();
  const thread = await call('comment', { file, boardId: 'welcome', source: 'boards/welcome.board.tsx:8:4', text: 'Tighter gap' }) as { id: string };
  expect((await app.api('wait', { since, timeoutMs: 50 })).body).toMatchObject({ timedOut: false, event: 'comment', file, threadId: thread.id });
  const later = new Date(Date.now() - 7 * 3600_000).toISOString().replace('Z', '-08:00');
  expect((await app.api('wait', { file, since: later, timeoutMs: 25 })).body).toEqual({ timedOut: true });
  await expect(app.api('wait', { file, since: '2026-01-01', timeoutMs: 25 })).rejects.toThrow('ISO 8601');
  const waiting = app.api('wait', { file, anyEdit: true, timeoutMs: 3000 });
  await new Promise(r => setTimeout(r, 50));
  app.events.emit('codeEdit', { file, kind: 'style', at: '2026-12-09T00:00:00.000Z' });
  expect((await waiting).body).toEqual({ timedOut: false, event: 'edit', file, kind: 'style', at: '2026-12-09T00:00:00.000Z' });

  await expect(call('capture', { file, boardId: 'nope' })).rejects.toThrow('Unknown board "nope". Available: welcome');
  const full = await call('boards', { file }) as Record<string, unknown> & { boards: Record<string, unknown>[] };
  expect(full).toHaveProperty('boardThumbs');
  expect(full.boards[0]).toHaveProperty('columns');
  const compact = await call('boards', { file, compact: true }) as Record<string, unknown> & { boards: Record<string, unknown>[] };
  expect(compact).not.toHaveProperty('boardThumbs');
  expect(compact).not.toHaveProperty('boardThumbSizes');
  expect(compact.boards[0]).not.toHaveProperty('columns');
  expect(compact.boards[0]).toMatchObject({ id: 'welcome', row: 0 });

  // A deleted picked file drops the stale pick instead of leaking its absolute path.
  await writeFile(join(dir, 'boards/gone.tsx'), 'export const Gone = () => <p>x</p>;\n');
  await call('selection', { file, boardId: 'welcome', source: 'boards/gone.tsx:1:28' });
  await rm(join(dir, 'boards/gone.tsx'));
  expect(await call('selection', { file })).toBeNull();

  const { createCode } = await import('../src/core/code/service.ts');
  const edits: unknown[] = [];
  const service = createCode({
    files: app.files, state: app.state, template: join(process.cwd(), 'templates/code'), parents: [], emitEdit: e => edits.push(e),
    runtime: { start: async () => ({ origin: 'http://127.0.0.1:49999', bundle: 'b' }), status: () => ({ running: true, revision: 1 }), stop: async () => {}, forget: async () => {}, close: async () => {} } as never,
    reviewBoard: async () => ({ errors: [], findings: [], bytes: Buffer.from('x'), thumbnail: undefined, boardThumbnail: undefined }),
  });
  try {
    await expect(service.call('capture', { file, boardId: 'welcome', state: 'nope' })).rejects.toThrow('Unknown board state "nope". Available: hover');
    await expect(service.call('capture', { file, boardId: 'welcome', maxLongEdge: 10 })).rejects.toThrow();
    const source = 'boards/welcome.board.tsx:10:5';
    await service.call('style', { file, source, hash: digest(await readFile(join(dir, 'boards/welcome.board.tsx'))), prop: 'color', value: 'var(--color-primary)' });
    expect(edits).toEqual([{ file, kind: 'style', at: expect.any(String) }]);
  } finally { await service.close(); }
});

it('tracks system usage, composition, unregistered repeats, unused items, and component mounts/capture/check', async () => {
  const file = await create(), dir = join(root, file);
  await mkdir(join(dir, 'ui'), { recursive: true });
  await mkdir(join(dir, 'components'), { recursive: true });
  await mkdir(join(dir, 'sections'), { recursive: true });
  await mkdir(join(dir, 'system'), { recursive: true });
  await writeFile(join(dir, 'ui/Button.tsx'), 'export function Button() { return <button>Go</button>; }\n');
  await writeFile(join(dir, 'ui/LegacyPill.tsx'), 'export function LegacyPill() { return <span>Old</span>; }\n');
  await writeFile(join(dir, 'components/TopNav.tsx'), "import { Button } from '../ui/Button';\nexport function TopNav() { return <nav><Button /></nav>; }\n");
  await writeFile(join(dir, 'sections/MetricStrip.tsx'), 'export function MetricStrip() { return <section>Metrics</section>; }\n');
  await writeFile(join(dir, 'boards/home.board.tsx'), "import { TopNav } from '../components/TopNav';\nimport { MetricStrip } from '../sections/MetricStrip';\nexport function Home() { return <div><TopNav /><MetricStrip /></div>; }\n");
  await writeFile(join(dir, 'boards/detail.board.tsx'), "import { TopNav } from '../components/TopNav';\nimport { MetricStrip } from '../sections/MetricStrip';\nexport function Detail() { return <div><TopNav /><MetricStrip /></div>; }\n");
  await writeFile(join(dir, 'system/elements.tsx'), "import { Button } from '../ui/Button';\nimport { LegacyPill } from '../ui/LegacyPill';\nexport const ButtonEl = () => <Button />;\nexport const LegacyEl = () => <LegacyPill />;\n");
  await writeFile(join(dir, 'system/components.tsx'), "import { TopNav } from '../components/TopNav';\nexport const TopNavCmp = () => <TopNav />;\n");

  const manifest = {
    version: 1 as const,
    boards: [
      { id: 'home', name: 'Home', module: 'boards/home.board.tsx', export: 'Home', viewports: [{ width: 1280, height: 800 }] },
      { id: 'detail', name: 'Detail', module: 'boards/detail.board.tsx', export: 'Detail', viewports: [{ width: 1280, height: 800 }] },
    ],
    system: {
      elements: [
        { id: 'button', name: 'Button', group: 'Controls', module: 'system/elements.tsx', export: 'ButtonEl', source: 'ui/Button.tsx' },
        { id: 'legacy-pill', name: 'Legacy pill', group: 'Controls', module: 'system/elements.tsx', export: 'LegacyEl', source: 'ui/LegacyPill.tsx' },
      ],
      components: [
        {
          id: 'top-nav', name: 'Top nav', group: 'Navigation',
          module: 'system/components.tsx', export: 'TopNavCmp', source: 'components/TopNav.tsx',
          widths: [1280, 390], height: 120, states: { active: [{ click: 'button' }] },
        },
      ],
    },
  };
  await writeFile(join(dir, 'chort.json'), JSON.stringify(manifest, null, 2));

  // Duplicate ID across elements and components is rejected.
  const badPath = join(dir, 'bad.json');
  await writeFile(badPath, JSON.stringify({
    ...manifest,
    system: {
      elements: manifest.system.elements,
      components: [{ ...manifest.system.components[0], id: 'button' }],
    },
  }));
  await expect(readManifest(badPath)).rejects.toThrow('Duplicate system ID');

  // Direct usage graph analysis (also works with Next.js-style @/* aliases + **/*.ts include).
  await writeFile(join(dir, 'tsconfig.json'), '// Next.js style config\n{\n  "compilerOptions": { "paths": { "@/*": ["./*"] } },\n  "include": ["**/*.ts", "**/*.tsx"]\n}\n');
  await writeFile(join(dir, 'components/TopNav.tsx'), "import { Button } from '@/ui/Button';\nexport function TopNav() { return <nav><Button /></nav>; }\n");
  await writeFile(join(dir, 'boards/home.board.tsx'), "import { TopNav } from '@/components/TopNav';\nimport { MetricStrip } from '../sections/MetricStrip';\nexport function Home() { return <div><TopNav /><MetricStrip /></div>; }\n");
  const usage = await analyzeSystemUsage(dir, manifest);
  expect(usage.items['button']).toMatchObject({ kind: 'element', source: 'ui/Button.tsx', usedBy: ['home', 'detail'], composes: [] });
  expect(usage.items['top-nav']).toMatchObject({ kind: 'component', source: 'components/TopNav.tsx', usedBy: ['home', 'detail'], composes: ['button'] });
  expect(usage.items['legacy-pill']).toMatchObject({ kind: 'element', usedBy: [] });
  expect(usage.unusedItems).toEqual(['legacy-pill']);
  expect(usage.unregisteredRepeats).toEqual([
    { source: 'sections/MetricStrip.tsx', usedBy: ['home', 'detail'], suggestedKind: 'component' },
  ]);

  // boards/layout returns systemUsage; frameTarget accepts /__component/:id.
  const layout = await call('boards', { file }) as { systemUsage: typeof usage };
  expect(layout.systemUsage.items['top-nav'].usedBy).toEqual(['home', 'detail']);
  expect(frameTarget(new URL('http://127.0.0.1:4117/code-frame?url=http%3A%2F%2F127.0.0.1%3A9999%2F__component%2Ftop-nav'), ['http://127.0.0.1:9999'])?.pathname).toBe('/__component/top-nav');

  // Comments can anchor on system component IDs.
  await call('trust', { file });
  const thread = await call('comment', { file, boardId: 'top-nav', source: 'components/TopNav.tsx:2:40', text: 'Tighten padding' }) as { id: string; boardId: string };
  expect(thread.boardId).toBe('top-nav');
  expect(await call('comments', { file, boardId: 'top-nav' })).toHaveLength(1);

  // Start, capture, and multi-width responsive check work on system elements & components.
  const { createCode } = await import('../src/core/code/service.ts');
  const reviewed: { pathname: string; width: number; steps: unknown[] }[] = [];
  let failing = '';
  const fakeRuntime = {
    start: async () => ({ origin: 'http://127.0.0.1:49999', bundle: 'test-bundle' }),
    status: () => ({ running: true, origin: 'http://127.0.0.1:49999', error: null, revision: 1 }),
    stop: async () => {},
    forget: async () => {},
    close: async () => {},
  };
  const service = createCode({
    files: app.files,
    state: app.state,
    template: join(process.cwd(), 'templates/code'),
    parents: ['http://127.0.0.1:4117'],
    runtime: fakeRuntime as never,
    reviewBoard: async (url, view, steps, format) => {
      reviewed.push({ pathname: url.pathname, width: view.width, steps });
      return {
        errors: url.pathname === failing ? ['Broken'] : [],
        findings: [],
        bytes: format ? Buffer.from('fake-png') : undefined,
        thumbnail: undefined,
        boardThumbnail: undefined,
      };
    },
  });
  try {
    const started = await service.call('start', { file }) as { boards: { id: string }[]; elements: { id: string }[]; components: { id: string; url: string }[] };
    expect(started.elements.map(e => e.id)).toEqual(['button', 'legacy-pill']);
    expect(started.components.map(c => c.id)).toEqual(['top-nav']);
    expect(started.components[0].url).toContain('/__component/top-nav');

    const shot = await service.call('capture', { file, boardId: 'top-nav', state: 'active', width: 390 }) as { boardId: string; viewport: { width: number }; steps: unknown[] };
    expect(shot).toMatchObject({ boardId: 'top-nav', viewport: { width: 390 }, steps: [{ click: 'button' }] });

    reviewed.length = 0;
    const report = await service.call('check', { file, boardId: 'top-nav' }) as {
      ok: boolean;
      components: { componentId: string; errors: string[] }[];
      coverage: { unregisteredRepeats: { source: string }[]; unusedItems: string[] };
    };
    expect(report.components).toMatchObject([{ componentId: 'top-nav', errors: [], findings: [], runs: [{ width: 1280 }, { width: 390 }], skippedStates: ['active'] }]);
    expect(reviewed.map(r => [r.pathname, r.width])).toEqual([
      ['/__component/top-nav', 1280],
      ['/__component/top-nav', 390],
    ]);
    expect(report.coverage.unregisteredRepeats.map(r => r.source)).toEqual(['sections/MetricStrip.tsx']);
    expect(report.coverage.unusedItems).toEqual(['legacy-pill']);
    // Agents get clean targets as ids and full entries only for the ones to fix.
    const compact = await service.call('check', { file, compact: true });
    expect(compact).toMatchObject({ boards: [], checked: 5, clean: ['home', 'detail', 'button', 'legacy-pill', 'top-nav'] });
    expect(compact).not.toHaveProperty('components');
    failing = '/__component/top-nav';
    expect(await service.call('check', { file, compact: true })).toMatchObject({ components: [{ componentId: 'top-nav', errors: [expect.stringContaining('Broken'), expect.stringContaining('Broken')] }], clean: ['home', 'detail', 'button', 'legacy-pill'] });
  } finally {
    await service.close();
  }
});

it('advertises six static Code tools within 3 KB on the actual MCP wire and keeps previews outside daemon origins', async () => {
  const base = 'http://127.0.0.1:'+app.port;
  const rpc = async (method: string, params: unknown) => {
    const res = await fetch(base+'/mcp/codex?profile=code',{method:'POST',headers:{accept:'application/json, text/event-stream','content-type':'application/json','MCP-Protocol-Version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    const raw = await res.text();
    return JSON.parse(raw.startsWith('event:') ? raw.split('\n').find(l=>l.startsWith('data:'))!.slice(5) : raw).result;
  };
  const { tools } = await rpc('tools/list',{});
  const { instructions } = await rpc('initialize',{ protocolVersion:'2025-11-25', capabilities:{}, clientInfo:{name:'test',version:'1'} });
  expect(tools.map((t:{name:string})=>t.name).sort()).toEqual(['check_board','get_screenshot','get_selection','list_boards','list_comments','resolve_comment']);
  expect(Buffer.byteLength(JSON.stringify({tools,instructions}))).toBeLessThanOrEqual(3072);
  expect(guard({headers:{host:'127.0.0.1:'+app.port,origin:'http://127.0.0.1:65535'}},app.port)).toBe(false);
  const info = (await app.api('info.get',{profile:'code'})).body;
  expect(JSON.stringify(info)).toContain('/mcp/codex?profile=code');
});

it('shares one typecheck for the same revision across concurrent board requests', async () => {
  const { projectChecks } = await import('../src/core/code/check.ts');
  const bin = join(root,'node_modules/typescript/bin');
  await mkdir(bin,{recursive:true});
  await writeFile(join(bin,'tsc'), "require('node:fs').appendFileSync('calls','1')");
  const check = projectChecks();
  await Promise.all([check(root,'a'),check(root,'a')]);
  await check(root,'b');
  expect(await readFile(join(root,'calls'),'utf8')).toBe('11');

  // Symlinked pnpm-style tsc outside the project falls back to bundled tsc instead of rejecting.
  const external = join(root,'external-tsc');
  await writeFile(external,'');
  const sub = join(root,'sub');
  await mkdir(join(sub,'node_modules/typescript/bin'),{ recursive:true });
  await symlink(external,join(sub,'node_modules/typescript/bin/tsc'));
  await writeFile(join(sub,'tsconfig.json'),JSON.stringify({ compilerOptions:{ noEmit:true } }));
  await writeFile(join(sub,'ok.ts'),'export const n: number = 1;\n');
  expect((await check(sub,'sym')).diagnostics).toBe('');

  // A rejected check for rev 'r' is evicted from cache so retrying succeeds once fixed.
  const broken = join(root,'missing-sub');
  await expect(check(broken,'r')).rejects.toThrow();
  await mkdir(broken);
  await writeFile(join(broken,'tsconfig.json'),JSON.stringify({ compilerOptions:{ noEmit:true } }));
  await writeFile(join(broken,'ok.ts'),'export const n: number = 1;\n');
  expect((await check(broken,'r')).diagnostics).toBe('');
});

it('attributes early console and runtime errors and DOM findings to the captured board', async () => {
  const { createServer } = await import('node:http');
  const { reviewBoard, withReviewBrowser } = await import('../src/core/worker/code-board.ts');
  const server = createServer((_req,res) => {
    res.writeHead(200,{'content-type':'text/html'});
    res.end('<html data-chort-ready="true"><body><div id="root" style="width:1200px"><button></button></div><script>console.error("during load"); throw Error("board startup")</script></body></html>');
  });
  await new Promise<void>(r => server.listen(0,'127.0.0.1',r));
  try {
    const url = new URL('http://127.0.0.1:'+(server.address() as AddressInfo).port);
    const [result, second] = await withReviewBrowser(async browser => [
      await reviewBoard(url,{width:390,height:400},[],undefined,browser),
      await reviewBoard(url,{width:390,height:400},[],undefined,browser),
    ]);
    expect(result.errors.join(' ')).toMatch(/during load.*board startup/);
    expect(result.findings.map(f=>f.rule)).toEqual(expect.arrayContaining(['horizontal-overflow','accessible-name']));
    expect(second.findings.map(f=>f.rule)).toEqual(expect.arrayContaining(['horizontal-overflow','accessible-name']));
  } finally { await new Promise<void>(r=>server.close(()=>r())); }
},30000);

it('installs Code profile files under chort-code and preserves a Classic registration', async () => {
  const { runConnect } = await import('../src/core/connect.ts');
  const skill = join(root,'source/chort-code');
  await mkdir(skill,{recursive:true});
  await writeFile(join(skill,'SKILL.md'),'Code Canvas');
  await writeFile(join(skill,'motion.md'),'Animation guide');
  const classic = join(root,'.codex/skills/chort');
  await mkdir(classic,{recursive:true});
  await writeFile(join(classic,'SKILL.md'),'Classic canvas');
  const args = ['mcp','add','chort-code','--url','http://127.0.0.1:4117/mcp/codex?profile=code'];
  const result = await runConnect({bin:'codex',args},{home:root,env:{PATH:'/bin'},exists:()=>true,skillSource:join(skill,'SKILL.md'),
    exec: async (_bin,args) => {
      if (args[1] === 'get') { expect(args[2]).toBe('chort-code'); throw Error("No MCP server named 'chort-code' found"); }
      return {stdout:'',stderr:''};
    }});
  expect(result.outcome).toBe('connected');
  expect(await readFile(join(classic,'SKILL.md'),'utf8')).toBe('Classic canvas');
  expect(await readFile(join(root,'.codex/skills/chort-code/motion.md'),'utf8')).toBe('Animation guide');
});

it('rejects /@fs/ requests that traverse a symlink outside the trusted root', async () => {
  const file = await create(), dir = join(root,file), outside = join(root,'outside-secret.txt');
  await writeFile(outside,'secret');
  await symlink(outside,join(dir,'escape.txt'));
  const viteDir = join(dir,'node_modules/vite');
  await mkdir(join(viteDir,'dist/client'),{ recursive:true });
  await writeFile(join(viteDir,'package.json'),JSON.stringify({ name:'vite', version:'8.0.0', type:'module', main:'./index.js' }));
  await writeFile(join(viteDir,'index.js'),[
    "import { createServer as http } from 'node:http';",
    "export const version = '8.0.0';",
    "export const createLogger = () => ({ error() {} });",
    "export async function createServer({ plugins }) {",
    "  const fns = [];",
    "  const httpServer = http((req, res) => {",
    "    let i = 0;",
    "    const next = () => { const fn = fns[i++]; if (fn) fn(req, res, next); else { res.statusCode = 200; res.end('ok'); } };",
    "    next();",
    "  });",
    "  const server = { httpServer, middlewares: { use(fn) { fns.push(fn); } }, watcher: { on() {} }, ws: { on() {} }, transformIndexHtml: async (_u, h) => h, listen: () => new Promise(r => httpServer.listen(0, '127.0.0.1', r)), close: () => new Promise(r => httpServer.close(() => r())) };",
    "  for (const p of plugins) p.configureServer?.(server);",
    "  return server;",
    "}",
  ].join('\n'));
  await call('trust',{ file });
  const { origin } = await call('start',{ file }) as { origin: string };
  expect((await fetch(`${origin}/@fs${join(dir,'escape.txt')}`)).status).toBe(403);
  expect((await fetch(`${origin}/@fs/${join(dir,'escape.txt')}`)).status).toBe(403);
  expect((await fetch(`${origin}/@fs${join(dir,'chort.json')}`)).status).toBe(200);
});

it('promotes Canvas boards, elements and port pins to Code, merges tokens safely, and manages origin lifecycle', async () => {
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  const canvas = (await app.files.create('Concepts')).file;
  const entry = await app.open.get(canvas);
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 15, 4, 0, 9, 251, 3, 253, 167, 163, 187, 137, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
  const ingested = await app.assets.ingestBytes(png, app.files.path(canvas), 'image/png');
  await entry.store.commit(human, 't1', {
    name: 'batch',
    args: {
      operations: [
        { name: 'setTokens', args: { set: { '--brand': '#194ea6', '--surface': '#fafaf9' }, meta: { '--brand': { type: 'color' }, '--surface': { type: 'color' } } } },
        {
          name: 'insertNodes',
          args: {
            parent: 'p1',
            nodes: [
              {
                type: 'frame',
                name: 'Hero Landing',
                styles: [['width', '1280px'], ['height', '720px'], ['background-color', 'var(--surface)']],
                children: [
                  { type: 'text', name: 'Title', styles: [['color', 'var(--brand)']], text: 'Ship faster' },
                  { type: 'image', name: 'Banner', styles: [['width', '400px'], ['height', '200px']], src: ingested.url },
                ],
              },
              {
                type: 'frame',
                name: 'Primary Button',
                styles: [['width', '160px'], ['height', '44px'], ['background-color', 'var(--brand)']],
                children: [{ type: 'text', name: 'Label', styles: [], text: 'Start now' }],
              },
            ],
          },
        },
      ],
    },
  });
  const doc = entry.store.snapshot();
  const hero = Object.values(doc.nodes).find(n => n.name === 'Hero Landing')!;
  const btn = Object.values(doc.nodes).find(n => n.name === 'Primary Button')!;

  // 1. Graduate to a brand-new Code project (auto-trusted, replaces starter welcome board).
  const promoted = await call('promote', { sourceFile: canvas, nodeIds: [hero.id], name: 'Hero App' }) as {
    file: string; created: boolean; items: { id: string; kind: string; module: string; portId: string }[]; tokensAdded: number; assetsCopied: number;
  };
  expect(promoted.created).toBe(true);
  expect(promoted.file).toBe('Hero App.chort-code');
  expect(promoted.tokensAdded).toBe(2);
  expect(promoted.assetsCopied).toBe(1);
  expect(promoted.items).toHaveLength(1);
  const heroItem = promoted.items[0];
  expect(heroItem.module).toBe('boards/hero-landing.board.tsx');

  const dir = join(root, promoted.file);
  const opened = await call('open', { file: promoted.file }) as { trusted: boolean; manifest: { boards: { id: string; origin?: { file: string; nodeId: string; seeded?: boolean; portId?: string } }[] } };
  expect(opened.trusted).toBe(true);
  expect(opened.manifest.boards.map(b => b.id)).toEqual([heroItem.id]);
  expect(opened.manifest.boards[0].origin).toMatchObject({ file: canvas, nodeId: hero.id, seeded: true, portId: heroItem.portId });

  const seedTsx = await readFile(join(dir, heroItem.module), 'utf8');
  expect(seedTsx).toContain('export function HeroLanding()');
  expect(seedTsx).toContain(`/${ingested.url}`);
  const copiedAsset = await readFile(join(dir, 'public', ingested.url));
  expect(copiedAsset.byteLength).toBe(png.byteLength);
  const tokensCss = await readFile(join(dir, 'tokens.css'), 'utf8');
  expect(tokensCss).toContain('--color-brand: #194ea6');
  const portMd = await readFile(join(dir, '.chort-port', heroItem.portId, 'PORT.md'), 'utf8');
  expect(portMd).toContain('# Port: Hero Landing');

  // 2. Send a smaller component into the existing project as a System Element (merges only new tokens).
  await entry.store.commit(human, 't2', { name: 'setTokens', args: { set: { '--brand': '#000000', '--accent': '#ff4400' }, meta: { '--accent': { type: 'color' } } } });
  const elem = await call('promote', { sourceFile: canvas, nodeIds: [btn.id], target: { file: promoted.file, mode: 'element' } }) as {
    created: boolean; tokensAdded: number; items: { id: string; kind: string; module: string }[];
  };
  expect(elem.created).toBe(false);
  expect(elem.tokensAdded).toBe(1);
  expect(elem.items[0]).toMatchObject({ kind: 'element', module: 'ui/primary-button.tsx' });
  const mergedTokens = await readFile(join(dir, 'tokens.css'), 'utf8');
  expect(mergedTokens).toContain('--color-brand: #194ea6'); // existing token preserved
  expect(mergedTokens).toContain('--color-accent: #ff4400'); // missing token appended

  // 3. Attach as non-destructive Port Pin on the existing board.
  const beforeBoardTsx = await readFile(join(dir, heroItem.module), 'utf8');
  const pin = await call('promote', { sourceFile: canvas, nodeIds: [btn.id], target: { file: promoted.file, mode: 'pin', targetBoardId: heroItem.id } }) as {
    items: { kind: string; portId: string; threadId?: string }[];
  };
  expect(pin.items[0].kind).toBe('pin');
  expect(pin.items[0].threadId).toBeTruthy();
  expect(await readFile(join(dir, heroItem.module), 'utf8')).toBe(beforeBoardTsx);
  const threads = await call('comments', { file: promoted.file, boardId: heroItem.id }) as { id: string; messages: { text: string }[] }[];
  expect(threads.some(t => t.id === pin.items[0].threadId && t.messages[0].text.includes(`.chort-port/${pin.items[0].portId}/PORT.md`))).toBe(true);

  // 4. Refuse promotion into an untrusted existing Code project.
  const untrusted = await create();
  await expect(call('promote', { sourceFile: canvas, nodeIds: [hero.id], target: { file: untrusted } })).rejects.toThrow('Trust');

  // 5. Origin lifecycle: refresh updates rev without touching TSX; clear-seeded clears seeded; unlink removes origin.
  const refreshed = await call('origin', { file: promoted.file, id: heroItem.id, action: 'refresh' }) as { ok: true; origin: { rev: number; seeded?: boolean } };
  expect(refreshed.origin.rev).toBe(entry.store.rev);
  expect(await readFile(join(dir, heroItem.module), 'utf8')).toBe(beforeBoardTsx);
  const cleared = await call('origin', { file: promoted.file, id: heroItem.id, action: 'clear-seeded' }) as { ok: true; origin: { seeded?: boolean } };
  expect(cleared.origin.seeded).toBeUndefined();
  const unlinked = await call('origin', { file: promoted.file, id: heroItem.id, action: 'unlink' }) as { ok: true; origin?: unknown };
  expect(unlinked.origin).toBeUndefined();

  // 6. Serve /api/port-ref safely when screenshot exists.
  await writeFile(join(dir, '.chort-port', heroItem.portId, 'screenshot.png'), png);
  const refRes = await fetch(`http://127.0.0.1:${app.port}/api/port-ref?file=${encodeURIComponent(promoted.file)}&id=${encodeURIComponent(heroItem.portId)}`);
  expect(refRes.status).toBe(200);
  expect(refRes.headers.get('content-type')).toBe('image/png');
  const badRef = await fetch(`http://127.0.0.1:${app.port}/api/port-ref?file=${encodeURIComponent(promoted.file)}&id=../chort.json`);
  expect(badRef.status).toBe(404);

  // 7. Regression guards: main.tsx points to first promoted board, existing files on disk are never overwritten,
  // newline injection & >200-char names are sanitized, and two pins with the same name get distinct portIds.
  const mainTsx = await readFile(join(dir, 'main.tsx'), 'utf8');
  expect(mainTsx).toContain('import { HeroLanding } from "./boards/hero-landing.board";');
  expect(mainTsx).not.toContain('welcome.board');

  await writeFile(join(dir, 'ui', 'preexisting.tsx'), '// keep me\n');
  await entry.store.commit(human, 't3', {
    name: 'insertNodes',
    args: {
      parent: 'p1',
      nodes: [
        { type: 'frame', name: 'Preexisting', styles: [['width', '120px'], ['height', '40px']] },
        { type: 'frame', name: 'Evil\nfetch("https://evil.example")' + 'x'.repeat(240), styles: [['width', '120px'], ['height', '40px']] },
      ],
    },
  });
  const doc2 = entry.store.snapshot();
  const preNode = Object.values(doc2.nodes).find(n => n.name === 'Preexisting')!;
  const evilNode = Object.values(doc2.nodes).find(n => n.name.startsWith('Evil'))!;

  const noClobber = await call('promote', { sourceFile: canvas, nodeIds: [preNode.id], target: { file: promoted.file, mode: 'element' } }) as {
    items: { id: string; module: string }[];
  };
  expect(noClobber.items[0].module).toBe('ui/preexisting-2.tsx');
  expect(await readFile(join(dir, 'ui', 'preexisting.tsx'), 'utf8')).toBe('// keep me\n');

  const safeProm = await call('promote', { sourceFile: canvas, nodeIds: [evilNode.id], target: { file: promoted.file, mode: 'element' } }) as {
    items: { id: string; module: string }[];
  };
  const safeTsx = await readFile(join(dir, safeProm.items[0].module), 'utf8');
  expect(safeTsx.split('\n')[0]).toMatch(/^\/\/ Seeded from /);
  expect(safeTsx.split('\n')[1]).toMatch(/^export function /);
  const reOpened = await call('open', { file: promoted.file }) as { manifest: { system?: { elements?: { id: string; origin?: { nodeName?: string } }[] } } };
  const evilEntry = reOpened.manifest.system?.elements?.find(e => e.id === safeProm.items[0].id);
  expect(evilEntry?.origin?.nodeName?.length).toBeLessThanOrEqual(200);

  const pin2 = await call('promote', { sourceFile: canvas, nodeIds: [btn.id], target: { file: promoted.file, mode: 'pin', targetBoardId: heroItem.id } }) as {
    items: { portId: string }[];
  };
  expect(pin2.items[0].portId).not.toBe(pin.items[0].portId);
});

it('uses WCAG 0.0722 blue luminance coefficient so white on #2563eb passes contrast', async () => {
  const { createServer } = await import('node:http');
  const { reviewBoard, withReviewBrowser } = await import('../src/core/worker/code-board.ts');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html data-chort-ready="true"><body style="margin:0;background:#ffffff"><div id="root"><button style="background:#2563eb;color:#ffffff;padding:10px 16px;font-size:14px;border:0">Continue</button><input type="checkbox" style="width:1px;height:1px" aria-label="Agree" /></div></body></html>');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  try {
    const url = new URL('http://127.0.0.1:' + (server.address() as AddressInfo).port);
    const res = await withReviewBrowser(browser => reviewBoard(url, { width: 480, height: 240 }, [], undefined, browser));
    expect(res.findings.filter(f => f.rule === 'text-contrast')).toEqual([]);
    expect(res.findings.filter(f => f.rule === 'cramped-target')).toEqual([]);
  } finally { await new Promise<void>(r => server.close(() => r())); }
}, 30000);

it('enforces 3-tier DAG, coverage gating, UI states, arbitrary utilities, raw board controls, duplicate markup, and bottom-up sort', async () => {
  // 1. Source lints: arbitrary-css-utility & missing-ui-states
  expect(lintSource('boards/a.board.tsx', '<div className="[padding:14px]" style={{ fontSize: "15px" }}>Hi</div>').map(i => i.rule))
    .toEqual(['arbitrary-css-utility']);
  expect(lintSource('boards/a.board.tsx', '<div className="w-[320px]" style={{ color: "var(--color-ink)" }}>Hi</div>'))
    .toEqual([]);
  expect(lintSource('ui/Btn.tsx', 'export const Btn = () => <button className="bg-action text-paper px-3">Go</button>;').map(i => i.rule))
    .toEqual(['missing-ui-states']);
  expect(lintSource('ui/Btn.tsx', 'export const Btn = () => <button className="bg-action hover:bg-hover focus-visible:outline-2 disabled:opacity-50">Go</button>;'))
    .toEqual([]);

  // 2. Manifest lint: component-single-width
  expect(lintManifest({
    version: 1,
    boards: [],
    system: {
      components: [{ id: 'nav', name: 'Nav', module: 'components/Nav.tsx', export: 'Nav', widths: [1280] }],
    },
  }).map(i => i.rule)).toEqual(['component-single-width']);

  // 3. Project architecture: raw-control-in-board & duplicate-board-markup (with seeded exemption)
  const dupNav = '<header><nav><div><a href="#a">A</a><a href="#b">B</a><a href="#c">C</a></div><div><button>Login</button></div></nav></header>';
  const archIssues = lintProjectArchitecture(
    new Map([
      ['ui/Button.tsx', 'export const Button = () => <button className="hover:opacity-90 focus-visible:outline-2 disabled:opacity-50">Ok</button>;'],
      ['boards/a.board.tsx', `export function A() { return <main>${dupNav}<button className="px-4 py-2">Raw</button></main>; }`],
      ['boards/b.board.tsx', `export function B() { return <main>${dupNav}</main>; }`],
    ]),
    {
      version: 1,
      boards: [
        { id: 'a', name: 'A', module: 'boards/a.board.tsx', export: 'A', viewports: [{ width: 1280, height: 800 }] },
        { id: 'b', name: 'B', module: 'boards/b.board.tsx', export: 'B', viewports: [{ width: 1280, height: 800 }] },
      ],
    },
    new Set(),
  );
  expect(archIssues.map(i => i.rule)).toEqual(expect.arrayContaining(['raw-control-in-board', 'duplicate-board-markup']));

  // 4. Graph DAG violations + orphan modules + hard ok:false gating in check
  const file = await create(), dir = join(root, file);
  await mkdir(join(dir, 'ui'), { recursive: true });
  await mkdir(join(dir, 'components'), { recursive: true });
  await mkdir(join(dir, 'boards'), { recursive: true });
  await writeFile(join(dir, 'ui/BadUi.tsx'), "import { Nav } from '../components/Nav';\nexport const BadUi = () => <div><Nav /></div>;\n");
  await writeFile(join(dir, 'components/Nav.tsx'), 'export const Nav = () => <nav>Nav</nav>;\n');
  await writeFile(join(dir, 'components/Orphan.tsx'), 'export const Orphan = () => <div>Dead</div>;\n');
  await writeFile(join(dir, 'boards/a.board.tsx'), "import { BadUi } from '../ui/BadUi';\nexport function A() { return <div><BadUi /></div>; }\n");
  await writeFile(join(dir, 'boards/b.board.tsx'), "import { A } from './a.board';\nexport function B() { return <div><A /></div>; }\n");
  const manifest = {
    version: 1 as const,
    boards: [
      { id: 'a', name: 'A', module: 'boards/a.board.tsx', export: 'A', viewports: [{ width: 1280, height: 800 }] },
      { id: 'b', name: 'B', module: 'boards/b.board.tsx', export: 'B', viewports: [{ width: 1280, height: 800 }] },
    ],
  };
  const usage = await analyzeSystemUsage(dir, manifest);
  expect(usage.layerViolations).toEqual(expect.arrayContaining([
    { file: 'ui/BadUi.tsx', target: 'components/Nav.tsx', rule: 'layer-violation' },
    { file: 'boards/b.board.tsx', target: 'boards/a.board.tsx', rule: 'cross-board-import' },
  ]));
  expect(usage.orphanModules).toEqual(['components/Orphan.tsx']);

  const graphIssues = sortLintIssues(lintSystemGraph(usage, ['seed-hero']));
  expect(graphIssues.map(i => [i.file, i.rule])).toEqual([
    ['chort.json', 'unported-seed'],
    ['ui/BadUi.tsx', 'layer-violation'],
    ['ui/BadUi.tsx', 'unregistered-repeat'],
    ['components/Nav.tsx', 'unregistered-repeat'],
    ['components/Orphan.tsx', 'orphan-module'],
    ['boards/b.board.tsx', 'cross-board-import'],
  ]);
});

const exists = (p: string) => access(p).then(() => true, () => false);
const fakeRuntime = { start: async () => ({ origin: 'http://127.0.0.1:49999', bundle: 'b' }), status: () => ({ running: true, revision: 1 }), stop: async () => {}, forget: async () => {}, close: async () => {} } as never;
const cleanReview = async () => ({ errors: [], findings: [], bytes: undefined, thumbnail: undefined, boardThumbnail: undefined });
async function canvasWithHero() {
  const canvas = (await app.files.create('Linked source')).file;
  const entry = await app.open.get(canvas);
  await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'seed', { name: 'batch', args: { operations: [
    { name: 'setTokens', args: { set: { '--brand': '#194ea6' }, meta: { '--brand': { type: 'color' } } } },
    { name: 'insertNodes', args: { parent: 'p1', nodes: [{ type: 'frame', name: 'Hero', styles: [['width', '640px'], ['height', '400px'], ['background-color', 'var(--brand)']] }] } },
  ] } });
  return { canvas, hero: Object.values(entry.store.snapshot().nodes).find(n => n.name === 'Hero')! };
}

it('scopes linked-repo checks to board-reachable files, follows tsconfig extends/references, and finds src/ repeats', async () => {
  const repo = join(root, 'repo');
  for (const d of ['src/ui', 'src/components', 'src/sections', 'src/boards']) await mkdir(join(repo, d), { recursive: true });
  await writeFile(join(repo, 'tsconfig.json'), JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }] }));
  await writeFile(join(repo, 'tsconfig.base.json'), JSON.stringify({ compilerOptions: { baseUrl: '.', strict: true, noEmit: true, lib: ['ES2022', 'DOM'] } }));
  await writeFile(join(repo, 'tsconfig.app.json'), '// app project\n' + JSON.stringify({ extends: './tsconfig.base', compilerOptions: { paths: { '@/*': ['./src/*'] } }, include: ['src/**/*.ts'] }));
  await writeFile(join(repo, 'src/api.ts'), "export const load = () => fetch('/api/items');\n");
  await writeFile(join(repo, 'src/sections/Feed.tsx'), 'export const Feed = () => <section>Feed</section>;\n');
  await writeFile(join(repo, 'src/components/AppShell.tsx'), "import { Feed } from '../sections/Feed';\nexport const AppShell = () => <div><Feed /></div>;\n");
  await writeFile(join(repo, 'src/ui/Button.tsx'), 'export function Button() { return <button>Go</button>; }\n');
  await writeFile(join(repo, 'src/ui/Badge.tsx'), 'export function Badge() { return <span>New</span>; }\n');
  for (const [id, name] of [['home', 'Home'], ['detail', 'Detail']]) {
    await writeFile(join(repo, `src/boards/${id}.board.tsx`), `import { Button } from '@/ui/Button';\nimport { Badge } from '@/ui/Badge';\nexport function ${name}() { return <div><Button /><Badge /></div>; }\n`);
  }
  const board = (id: string, name: string) => ({ id, name, module: `src/boards/${id}.board.tsx`, export: name, viewports: [{ width: 1280, height: 800 }] });
  const button = { id: 'button', name: 'Button', module: 'src/boards/home.board.tsx', export: 'Home', source: 'src/ui/Button.tsx' };

  // @/* lives only in tsconfig.app.json (baseUrl via extends); repeats under src/ui are found; out-of-scope layer imports are ignored.
  const usage = await analyzeSystemUsage(repo, { version: 1, linkedRoot: 'repo', boards: [board('home', 'Home'), board('detail', 'Detail')], system: { elements: [button] } });
  expect(usage.items['button'].usedBy).toEqual(['home', 'detail']);
  expect(usage.unregisteredRepeats).toEqual([{ source: 'src/ui/Badge.tsx', usedBy: ['home', 'detail'], suggestedKind: 'element' }]);
  expect(usage.layerViolations).toBeUndefined();

  // check on the linked repo ignores src/api.ts fetch and AppShell's layer import, and typechecks referenced projects.
  const file = await create();
  await writeFile(join(root, file, 'chort.json'), JSON.stringify({ version: 1, linkedRoot: 'repo', boards: [board('home', 'Home')], system: { elements: [button] } }));
  await call('trust', { file }); await call('link', { file, root: repo });
  const { createCode } = await import('../src/core/code/service.ts');
  const service = createCode({ files: app.files, state: app.state, template: join(process.cwd(), 'templates/code'), parents: [], runtime: fakeRuntime, reviewBoard: cleanReview });
  try {
    const report = await service.call('check', { file }) as { ok: boolean; diagnostics: string; lint: { file: string; rule: string }[] };
    expect(report.lint).toEqual([]);
    expect(report).toMatchObject({ ok: true, diagnostics: '' });
    const buttonPath = join(repo, 'src/ui/Button.tsx');
    await writeFile(buttonPath, 'export function Button() { return <button style={{color:"#333"}}>Go</button>; }');
    expect(await service.call('check', { file })).toMatchObject({
      ok: true, lint: [], conventions: expect.arrayContaining([expect.objectContaining({ rule: 'raw-color' })]),
    });
    await writeFile(buttonPath, 'export function Button() { return <div onClick={()=>{}}>Go</div>; }');
    expect(await service.call('check', { file })).toMatchObject({
      ok: false, lint: [expect.objectContaining({ rule: 'clickable-non-button' })],
    });
    await writeFile(join(repo, 'src/bad.ts'), "export const n: number = 'x';\n");
    expect((await service.call('check', { file }) as { diagnostics: string }).diagnostics).toContain('TS2322');
  } finally { await service.close(); }
}, 60000);

it('promotes into a linked repo beside its src/ boards without touching repo tokens.css', async () => {
  const repo = join(root, 'repo');
  await mkdir(join(repo, 'src/boards'), { recursive: true });
  await writeFile(join(repo, 'src/boards/home.board.tsx'), 'export function Home() { return <main>Home</main>; }\n');
  const file = await create();
  await writeFile(join(root, file, 'chort.json'), JSON.stringify({ version: 1, linkedRoot: 'repo', boards: [{ id: 'home', name: 'Home', module: 'src/boards/home.board.tsx', export: 'Home', viewports: [{ width: 1280, height: 800 }] }] }));
  await call('trust', { file }); await call('link', { file, root: repo });
  const { canvas, hero } = await canvasWithHero();
  const promoted = await call('promote', { sourceFile: canvas, nodeIds: [hero.id], target: { file, mode: 'board' } }) as { tokensAdded: number; items: { module: string; portId: string }[] };
  expect(promoted.items[0].module).toBe('src/boards/hero.board.tsx');
  expect(await readFile(join(repo, 'src/boards/hero.board.tsx'), 'utf8')).toContain('export function Hero()');
  expect(promoted.tokensAdded).toBe(0);
  expect(await exists(join(repo, 'tokens.css'))).toBe(false);
  expect(await readFile(join(root, file, '.chort-port', promoted.items[0].portId, 'tokens.incoming.css'), 'utf8')).toContain('--color-brand: #194ea6');
});

it('rolls back the written module, port packet and tokens.css when the manifest swap fails', async () => {
  const file = await create(), dir = join(root, file), manifestPath = join(dir, 'chort.json');
  await call('trust', { file });
  const { canvas, hero } = await canvasWithHero();
  const tokensBefore = await readFile(join(dir, 'tokens.css'), 'utf8');
  const exporter = { render: async () => {
    await writeFile(manifestPath, (await readFile(manifestPath, 'utf8')) + '\n'); // concurrent edit lands mid-promote
    return { bytes: new Uint8Array(), mime: 'image/png' };
  } };
  await expect(promoteToCode({ files: app.files, open: app.open, state: app.state, assets: app.assets, template: join(process.cwd(), 'templates/code'), exporter },
    { sourceFile: canvas, nodeIds: [hero.id], target: { file, mode: 'board' } })).rejects.toThrow('Manifest changed while promoting');
  expect(await exists(join(dir, 'boards/hero.board.tsx'))).toBe(false);
  expect(await exists(join(dir, '.chort-port/hero'))).toBe(false);
  expect(await readFile(join(dir, 'tokens.css'), 'utf8')).toBe(tokensBefore);
});

it('edits non-Tailwind className elements through inline style', async () => {
  await writeFile(join(root, 'c.tsx'), 'export const C = () => <div className="card">x</div>;\n');
  expect((await editStyle(root, 'c.tsx:1:24', { prop: 'padding', value: '16px' })).conflict).toBe(false);
  expect(await readFile(join(root, 'c.tsx'), 'utf8')).toContain('<div className="card" style={{ padding: "16px" }}>');
});

it('keeps a pick bound to the rendered source and never styles a replacement at the same coordinates', async () => {
  const file = await create(), source = 'Panel.tsx:1:15', path = join(root, file, 'Panel.tsx');
  const before = 'const panel = <button>Save</button>', after = before.replace('Save', 'Delete');
  await writeFile(path, before);
  await call('trust', { file });
  const rect = { x: 1, y: 2, width: 50, height: 28 };
  await call('selection', { file, boardId: 'welcome', source, rect, hash: digest(before) });
  expect(await call('selection', { file })).toMatchObject({ rect, hash: digest(before) });
  await writeFile(path, after);
  expect(await call('selection', { file })).toBeNull();
  const change = { file, source, prop: 'width', value: '50px' };
  expect(await call('style', { ...change, hash: digest(before) })).toEqual({ conflict: true });
  expect(await call('style', change)).toEqual({ conflict: true });
  expect(await readFile(path, 'utf8')).toBe(after);
  expect(attributeSource('Panel.tsx', 'const panel = <div />').code).toContain('data-chort-hash=');
  expect(boardBridge.toString()).toMatch(/attributeFilter:\s*\[[^\]]*["']data-chort-hash["'][^\]]*["']data-chort-literal["']/);
});

it('discovers linked tokens, binds edits to the selected theme and rejects a changed stylesheet', async () => {
  const file = join(root,'src/app/globals.css');
  await mkdir(join(root,'src/app'),{recursive:true});
  const css = '@layer base { :root { --layer-ink: #234 } } :root { --ink: #123 } @media (prefers-color-scheme: dark) { :root { --ink: #010 } @layer base { :root { --ink: #222 } } } [data-theme="dark"], .dark { --ink: #fff } [data-theme="sand"] { --ink: #654 } .card { --ink: #777 }';
  await writeFile(file, css);
  const theme = await readTokens(root);
  expect(theme).toMatchObject({source:'src/app/globals.css',tokens:[{name:'--layer-ink',value:'#234'},{name:'--ink',value:'#123'},{theme:'dark',value:'#fff'},{theme:'sand',value:'#654'}]});
  const baseEdit = await editToken(root,'--ink','#456',theme.hash,'');
  expect(baseEdit.conflict).toBe(false);
  expect(await readFile(file,'utf8')).toBe(css.replace('#123','#456'));
  expect(await editToken(root,'--ink','#123',baseEdit.hash,'')).toMatchObject({conflict:false,hash:theme.hash});
  const result = await editToken(root,'--ink','#eee',theme.hash,'dark');
  expect(await readFile(file,'utf8')).toBe(css.replace('#fff','#eee'));
  expect(result.hash).toBe((await readTokens(root)).hash);
  expect(await editToken(root,'--ink','#fff',result.hash,'dark')).toMatchObject({conflict:false,hash:theme.hash});
  await writeFile(join(root,'tokens.css'),css);
  expect(await editToken(root,'--ink','#000',theme.hash,'sand')).toEqual({conflict:true});
  expect(await readFile(join(root,'tokens.css'),'utf8')).toBe(css);
});

it('edits concrete :root tokens paired with @theme aliases, groups aliased colors under Colors, and counts Tailwind utilities in .astro files', async () => {
  const css = [
    ':root {',
    '  --gray-500: #6b7280;',
    '  --text-muted: var(--gray-500);',
    '  --text-body: 16px;',
    '  --font-sans: "Inter", sans-serif;',
    '  --color-brand: #111111;',
    '}',
    '@theme inline {',
    '  --font-sans: var(--font-sans);',
    '  --color-brand: var(--color-brand);',
    '  --color-accent: #2563eb;',
    '}',
  ].join('\n');
  await writeFile(join(root, 'tokens.css'), css);
  await writeFile(join(root, 'Page.astro'), '<main class="bg-accent text-accent">Hi</main>');

  const parsed = parseTokens(css);
  expect(parsed.find(t => t.name === '--text-muted')?.group).toBe('Colors');
  expect(parsed.find(t => t.name === '--text-body')?.group).toBe('Type');
  expect(parsed.filter(t => t.name === '--font-sans')).toHaveLength(1);
  expect(parsed.filter(t => t.name === '--color-brand')).toHaveLength(1);

  const before = await readTokens(root);
  expect(before.tokens.find(t => t.name === '--color-accent')?.uses).toBe(2);

  const edited = await editToken(root, '--font-sans', '"Geist", sans-serif', before.hash);
  expect(edited.conflict).toBe(false);
  const nextCss = await readFile(join(root, 'tokens.css'), 'utf8');
  expect(nextCss).toContain('--font-sans: "Geist", sans-serif;');
  expect(nextCss).toContain('--font-sans: var(--font-sans);');
});
