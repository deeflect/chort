import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { createApplication } from '../src/core/main.ts';
import { attributeSource, digest, editStyle, editText, editToken } from '../src/core/code/source.ts';
import { lintManifest, lintSource, projectRevision } from '../src/core/code/check.ts';
import { analyzeSystemUsage } from '../src/core/code/graph.ts';
import { frameTarget } from '../src/core/code/frame.ts';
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
  await expect(app.open.get(file)).rejects.toThrow('code/open');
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
  await mkdir(repo);
  await call('trust',{file}); await call('link',{file,root:repo});
  expect(await readFile(join(root,file,'chort.json'),'utf8')).not.toContain(repo);
  const thread = await call('comment',{file,boardId:'welcome',source:'boards/welcome.board.tsx:8:4',instanceHint:2,text:'Change title',edit:{prop:'color',from:'ink',to:'muted'}}) as {id:string};
  const ref = {file,id:thread.id};
  await call('reply',{...ref,text:'Reviewed'}); await call('resolve',ref);
  expect(await call('comments',{file})).toMatchObject([{status:'resolved',messages:[{text:'Change title'},{text:'Reviewed'}]}]);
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
  expect(lintSource('app.tsx',[
    "import { create } from 'zustand';",
    "import { x } from 'chort';",
    "import { useForm } from 'react-hook-form';",
    '#123456',
    'color: oklch(0.5 0.1 20);',
    'transition: width .2s;',
    'className="transition-all outline-none"',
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
    'className="outline-none focus-visible:ring-2 min-h-dvh"',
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
        errors: [],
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
    expect(report.components).toEqual([{ componentId: 'top-nav', errors: [], findings: [] }]);
    expect(reviewed.map(r => [r.pathname, r.width])).toEqual([
      ['/__component/top-nav', 1280],
      ['/__component/top-nav', 390],
    ]);
    expect(report.coverage.unregisteredRepeats.map(r => r.source)).toEqual(['sections/MetricStrip.tsx']);
    expect(report.coverage.unusedItems).toEqual(['legacy-pill']);
  } finally {
    await service.close();
  }
});

it('advertises six static Code tools within 2 KB on the actual MCP wire and keeps previews outside daemon origins', async () => {
  const base = 'http://127.0.0.1:'+app.port;
  const rpc = async (method: string, params: unknown) => {
    const res = await fetch(base+'/mcp/codex?profile=code',{method:'POST',headers:{accept:'application/json, text/event-stream','content-type':'application/json','MCP-Protocol-Version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    const raw = await res.text();
    return JSON.parse(raw.startsWith('event:') ? raw.split('\n').find(l=>l.startsWith('data:'))!.slice(5) : raw).result;
  };
  const { tools } = await rpc('tools/list',{});
  const { instructions } = await rpc('initialize',{ protocolVersion:'2025-11-25', capabilities:{}, clientInfo:{name:'test',version:'1'} });
  expect(tools.map((t:{name:string})=>t.name).sort()).toEqual(['check_board','get_screenshot','get_selection','list_boards','list_comments','resolve_comment']);
  expect(Buffer.byteLength(JSON.stringify({tools,instructions}))).toBeLessThanOrEqual(2048);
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
