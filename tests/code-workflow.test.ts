import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createServer } from 'node:net';
import { mkdtemp, readFile, realpath, rm, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApplication } from '../src/core/main.ts';
import { CORE_TOOLS } from '../src/core/mcp.ts';
import { parseProjectInput } from '../src/core/code/workflow.ts';

let app: Awaited<ReturnType<typeof createApplication>>, root: string, fileId: string, nodeId: string;
beforeEach(async () => {
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>(r => socket.close(() => r()));
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-workflow-')));
  app = await createApplication({ workspace: root, dev: false, port });
  fileId = (await app.files.create('Pier')).file;
  const { store } = await app.open.get(fileId);
  const result = await store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), {
    name: 'insertNodes', args: { parent: Object.keys(store.snapshot().pages)[0], nodes: ['Other', 'Ticket'].map(name => ({
      type: 'frame', name, styles: [['width','360px'], ['height','443px']], children: [{ type: 'text', styles: [], text: name, name: 'Destination' }],
    })) },
  });
  nodeId = Object.values(store.snapshot().nodes).find(n => n.name === 'Ticket' && n.type === 'frame')!.id;
  expect(result.created).toContain(nodeId);
});
afterEach(async () => { await app?.close(); await rm(root,{ recursive: true, force: true }); });

async function rpc(method: string, params: object, profile = '') {
  const response = await fetch('http://127.0.0.1:'+app.port+'/mcp'+profile, { method: 'POST',
    headers: { 'Content-Type':'application/json', Accept:'application/json, text/event-stream', 'MCP-Protocol-Version':'2025-11-25' },
    body: JSON.stringify({ jsonrpc:'2.0', id:1, method, params }) });
  const raw = await response.text();
  const msg = JSON.parse(raw.split('\n').find(s=>s.startsWith('data:'))?.slice(5) ?? raw);
  if (msg.error || msg.result.isError) throw Error(msg.error?.message ?? msg.result.content[0].text);
  return msg.result;
}
async function run(action: string, args: object = {}) {
  const result = await rpc('tools/call',{ name:'code_project', arguments:{ action, fileId, ...args } });
  return { ...JSON.parse(result.content[0].text), image: result.content[1]?.mimeType };
}
it('discovers one compact Code entry on the normal and core connections and never exposes trust', async () => {
  for (const profile of ['', '?profile=core']) {
    const {tools} = await rpc('tools/list',{},profile);
    const names = tools.map((t: {name:string}) => t.name);
    expect(names).toContain('finish_working_on_nodes');
    if (profile) expect(new Set(names)).toEqual(CORE_TOOLS);
    const tool = tools.find((t: {name:string}) => t.name === 'code_project');
    expect(tool).toBeDefined();
    expect(tool.annotations).toEqual({ destructiveHint: false, openWorldHint: false });
    expect(JSON.stringify(tool)).not.toContain('"trust"');
    expect(JSON.stringify(tool).length).toBeLessThan(1250);
  }
  const badAction = await run('trust').then(() => '', (e: Error) => e.message);
  expect(badAction).toContain('code_project did not run');
  expect(badAction).toContain('Accepted keys');
  expect(badAction).toContain('Example: code_project');
  expect(badAction).not.toMatch(/^\s*\[\s*\{/);
  const badKey = await rpc('tools/call', { name: 'code_project', arguments: { action: 'boards', file: 'App.chort-code' } }).then(() => '', (e: Error) => e.message);
  expect(badKey).toContain('use "fileId"');
  expect(badKey).toContain('Example: code_project');
  const badScreenshot = await rpc('tools/call', { name: 'code_project', arguments: { action: 'screenshot' } }).then(() => '', (e: Error) => e.message);
  expect(badScreenshot).toContain('Accepted keys');
  expect(badScreenshot).not.toMatch(/\bformat\b|\bmaxLongEdge\b/);
  expect(parseProjectInput({ action: 'screenshot', fileId: 'App.chort-code', boardId: 'home', steps: [{ press: 'Tab' }] }).steps).toEqual([{ key: 'Tab' }]);
  for (const [name, args, profile] of [
    ['code_project', { action: 'screenshot', fileId: 'App.chort-code' }, ''], ['get_screenshot', { fileId: 'App.chort-code' }, '?profile=code'],
  ] as const) {
    const badStep = await rpc('tools/call', { name, arguments: { ...args, boardId: 'home', steps: [{ at: 0 }, { tap: 'a' }] } }, profile).then(() => '', (e: Error) => e.message);
    expect(badStep).toBe('steps[1] is not a step: {"tap":"a"}. Use {hover|click|focus: css}, {key: "Enter"} or {at: ms}, one action per step.');
  }
  // fileId is accepted for file on ?profile=code, so this reaches the lookup.
  await expect(rpc('tools/call', { name: 'check_board', arguments: { fileId: 'Missing.chort-code' } }, '?profile=code')).rejects.toThrow(/Missing\.chort-code/);
  await expect(rpc('tools/call', { name: 'check_board', arguments: { board: 'home' } }, '?profile=code')).rejects.toThrow(/check_board did not run[\s\S]*Example: check_board/);
  const missingCode = await run('boards', { fileId: 'Missing.chort-code' }).then(() => '', (e: Error) => e.message);
  expect(missingCode).toBe('Unknown file "Missing.chort-code". Call list_resources to see available files.');
  expect(missingCode).not.toMatch(/lstat|ENOENT/);
  await expect(run('preview')).rejects.toThrow(/code_project did not run[\s\S]*nodeId[\s\S]*Example: code_project/);
  await expect(run('create',{nodeId})).rejects.toThrow(/code_project did not run[\s\S]*expect[\s\S]*Example: code_project/);
  const plan = await run('preview',{nodeId});
  expect(plan.next.args).toMatchObject({action:'create',nodeId,expect:plan.id});
  expect(plan.items).toHaveLength(1);
  expect(plan.items[0].module).toBe('src/pages/index.astro');
  expect((await readdir(root)).filter(p=>p.endsWith('.chort-code'))).toEqual([]);
  await expect(run('create',{nodeId,expect:plan.id, name:'Changed'})).rejects.toThrow(/out of date/);
  const created = await run('create',plan.next.args);
  expect(created.root).toBe(join(root,created.file));
  expect(created.fileId).toBe(created.file);
  expect(created.boardId).toBe('ticket');
  const repeat = await run('preview',{nodeId});
  expect(repeat.next.args).toEqual({action:'boards',fileId:created.file});
  await expect(run('create',plan.next.args)).rejects.toThrow(/already implemented/i);
  expect((await readdir(root)).filter(p=>p.endsWith('.chort-code'))).toHaveLength(1);
  expect(created.module).toBe('src/pages/index.astro');
  const args = {fileId:created.file,boardId:created.boardId};
  expect(created.next.args).toEqual({action:'boards',...args});
  expect((await run('boards',created.next.args)).trusted).toBe(false);
  const listed = JSON.parse((await rpc('tools/call', { name: 'list_resources', arguments: {} })).content[0].text.split('\n').slice(1).join('\n'));
  expect(listed.items).toContainEqual(expect.objectContaining({ id: created.file, kind: 'code', draftFile: fileId, open: false }));
  const execCli = (...cliArgs: string[]) => promisify(execFile)(process.execPath, ['bin/chort.mjs', ...cliArgs], { env: { ...process.env, CHORT_PORT: String(app.port) } });
  await expect(execCli('code', 'trust', created.file)).rejects.toThrow(/Chort UI.*Astro static preview or Project mode/);
  await expect(execCli('code', 'finish', created.file)).rejects.toThrow(/trust/i);
  await expect(run('boards',{...args,boardId:'absent'})).rejects.toThrow(/Unknown board/);
  await expect(run('check',args)).rejects.toThrow(/trust/i);
  await expect(run('finish',args)).rejects.toThrow(/trust/i);
  await expect(run('resolve',{...args,id:'x',action:'trust'})).rejects.toThrow();
  await expect(run('finish',{fileId:created.file})).rejects.toThrow(/trust/i);
  await app.api('code/trust',{file:created.file,astro:true});
  expect(await run('selection',args)).toMatchObject({selection:null,next:created.next});
  await app.api('code/comment',{file:created.file,boardId:created.boardId,source:created.module+':1:1',instanceHint:0,text:'Check gate'});
  const thread = (await run('comments',args))[0];
  const empty = await run('selection',args);
  expect(empty.selection).toBeNull();
  expect(empty.next.args).toEqual({action:'selection',...args,threadId:thread.id});
  expect((await run('selection',empty.next.args)).boardId).toBe(created.boardId);
  expect((await run('selection',{...args,id:thread.id})).boardId).toBe(created.boardId);
  await expect(run('resolve',{...args,threadId:thread.id,id:'other'})).rejects.toThrow();
  await expect(run('resolve',{...args,threadId:thread.id,boardId:'absent'})).rejects.toThrow(/Unknown board/);
  expect((await run('comments',args))[0].status).toBe('open');
  expect((await run('resolve',{...args,threadId:thread.id})).status).toBe('resolved');
},30000);

it('shares the preview guard with the CLI and leaves MCP React creation untrusted', async () => {
  const cli = (...args:string[]) => promisify(execFile)(process.execPath, ['bin/chort.mjs','code','promote',fileId,'--node',nodeId,'--framework','react','--json',...args], {env:{...process.env,CHORT_PORT:String(app.port)}});
  const plan = JSON.parse((await cli('--preview')).stdout);
  expect(plan.destination.created).toBe(true);
  expect((await readdir(root)).filter(p=>p.endsWith('.chort-code'))).toEqual([]);
  await expect(cli('--expect', '0'.repeat(64))).rejects.toThrow(/out of date/);
  const created = await run('create',{nodeId,framework:'react',expect:plan.id});
  expect((await run('boards',{fileId:created.file})).trusted).toBe(false);
  expect((await run('boards',{fileId:created.file})).root).toBe(created.root);
},30000);

it.runIf(process.env.CHORT_ASTRO_SMOKE)('takes a selected draft through source edits, comments, render and guarded completion on one MCP connection', async () => {
  const plan = await run('preview',{nodeId});
  const project = await run('create',plan.next.args);
  const { file, boardId, module } = project, args = {fileId:file,boardId};
  await app.api('code/trust',{file,astro:true});
  const path = join(project.root,module);
  const original = await readFile(path,'utf8');
  await writeFile(path,original+'\n<details style="position:absolute;top:120px"><summary style="list-style:none">Trip details</summary>Gate 6</details>\n');
  const before = await run('check',{...args,final:true});
  expect(before.validation).toContain('oxfmt');
  expect(before.review).toEqual(expect.arrayContaining(['port-drift', 'disclosure-marker']));
  expect(before.seeded).toContain(boardId);
  expect(before.next.args).toMatchObject({action:'finish',...args});
  const shot = await run('screenshot',{fileId:file,width:390,steps:[{click:'summary'}]});
  expect(shot.image).toBe('image/webp');
  await app.api('code/comment',{file,boardId,source:module+':1:1',instanceHint:0,text:'Check gate'});
  const comments = await run('comments',args);
  const id = comments[0].id;
  expect((await run('selection',{fileId:file,threadId:id})).hash).toMatch(/^[a-f0-9]{64}$/);
  expect((await run('resolve',{fileId:file,id,note:'Gate 6'})).status).toBe('resolved');
  await writeFile(path,original+'\n\n\n<div    class="a">  text   </div>\n');
  expect((await run('selection',{fileId:file,threadId:id})).stale).toBe(true);
  const failed = await run('finish',args);
  expect(failed.ok).toBe(false);
  expect(failed.quality.format.ok).toBe(false);
  expect((await run('boards',{fileId:file})).boards[0].origin.seeded).toBe(true);
  // A build failure on a different route must also keep the board in starter state.
  await writeFile(path,original);
  const broken = join(project.root,'src/pages/broken.astro');
  await writeFile(broken,'---\nthrow new Error("build failed");\n---\n\n<p>Other route</p>\n');
  const blocked = await run('finish',args);
  expect(blocked.quality.format.ok).toBe(true);
  expect(blocked.quality.build.ok).toBe(false);
  expect(blocked.seeded).toContain(boardId);
  await rm(broken);
  const result = await run('finish',args);
  expect(result.quality).toMatchObject({format:{ok:true},build:{ok:true}});
  expect(result.ok,JSON.stringify(result)).toBe(true);
  expect((await run('boards',{fileId:file})).boards[0].origin.seeded).toBeUndefined();
  expect((await run('check',{...args,final:true})).ok).toBe(true);
  expect((await readdir(project.root))).not.toContain('dist');
  await writeFile(path,original+'\n\n\n');
  const changed = await run('check',{...args,final:true});
  expect(changed.ok).toBe(false);
  expect(changed.diagnostics).toMatch(/format/i);
},150000);

it.runIf(process.env.CHORT_CODE_LINT_SMOKE === '1')('builds a trusted React port without using the project dist or arbitrary npm scripts', async () => {
  const {store} = await app.open.get(fileId);
  await store.commit({kind:'human',id:'local',name:'You'}, crypto.randomUUID(), {name:'setStyles', args:{
    ids:[nodeId], set:[['width','720px'], ['padding','32px'], ['background','#142c3f'], ['box-shadow','0 1px 4px rgba(0, 0, 0, 0.12)']],
  }});
  const plan = await run('preview',{nodeId,framework:'react'});
  const project = await run('create',plan.next.args);
  await app.api('code/trust',{file:project.file});
  const { root, boardId } = project;
  const css = await readFile(join(root,'boards/ticket.css'),'utf8');
  expect(css).toContain('width: 784px;');
  expect(css).toContain('max-width: 100%;');
  expect(css).not.toMatch(/#142c3f|rgba\(/);
  expect(await readFile(join(root,'tokens.css'),'utf8')).toContain('#142c3f');
  const pkg = join(root,'package.json');
  const config = JSON.parse(await readFile(pkg,'utf8'));
  config.scripts.build = 'exit 99';
  await writeFile(pkg,JSON.stringify(config));
  const result = await run('finish',{fileId: project.file,boardId});
  expect(result.quality,JSON.stringify(result)).toMatchObject({format:{ok:true},build:{ok:true}});
  expect(result.ok,JSON.stringify(result)).toBe(true);
  expect(await readdir(root)).not.toContain('dist');
},150000);
