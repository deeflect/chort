// Real Node, npm, Chrome, HTTP, MCP and Vite. Run with npm run check:code.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createApplication as sourceApp } from '../src/core/main.ts';
import { launchBrowser } from '../src/core/worker/browser.ts';

const run = promisify(execFile), workspace = await realpath(await mkdtemp(join(tmpdir(),'chort-code-smoke-')));
const listener = createServer();
await new Promise<void>(r => listener.listen(0,'127.0.0.1',r));
const port = (listener.address() as AddressInfo).port;
await new Promise<void>(r => listener.close(() => r()));
const base = 'http://127.0.0.1:'+port, env = { ...process.env, CHORT_PORT:String(port) };
const cli = async (...args: string[]) => JSON.parse((await run(process.execPath,[resolve('bin/chort.mjs'),'code',...args,'--json'],{env})).stdout);
const post = async (action: string, body: object) => {
  const response = await fetch(base+'/api/code/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const result = await response.json();
  assert(response.ok,JSON.stringify(result));
  return result;
};
const createApplication: typeof sourceApp = process.argv.includes('--built')
  ? (await import(new URL('../dist-core/core.mjs', import.meta.url).href)).createApplication : sourceApp;
const app = await createApplication({workspace,port,dev:false,root:resolve('.')});
let closed = false;
try {
  const {file} = await cli('init','Draft');
  const dir = join(workspace,file);
  const args = ['--file',file];
  assert.equal((await cli('boards',...args)).trusted,false);
  await cli('trust',...args);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    // The editor already has its CSP when a user opens their first preview.
    await page.goto(base+'/health');
    const {origin,boards:[board]} = await post('start',{file});
    const {origin:again} = await post('start',{file});
    assert.equal(origin,again);
    await page.evaluate((src: string) => {
      const iframe = document.createElement('iframe');
      iframe.id = 'preview'; iframe.src = src; iframe.width='900'; iframe.height='550'; document.body.append(iframe);
    },board.frame);
    const frame = await page.waitForFrame(f => f.url().startsWith(origin+'/__board/welcome'));
    await frame.waitForSelector('html[data-chort-ready=true] h1',{timeout:30000});
    assert.match(await frame.$eval('h1',e=>e.getAttribute('data-chort-src')!),/boards\/welcome.board.tsx:\d+:\d+/);
    const cmd = (msg: object) => page.evaluate((payload: object) => {
      document.querySelector<HTMLIFrameElement>('#preview')!.contentWindow!.postMessage(payload,location.origin);
    },{mountId:board.mountId,...msg});
    const stored = page.waitForResponse(r => r.url().endsWith('/api/code/selection'),{timeout:8000});
    await frame.click('h1');
    assert((await stored).ok());
    const selection = await post('selection',{file});
    assert.match(selection.source,/boards\/welcome.board.tsx/);
    await cmd({ type: 'state', state: 'active' });
    await frame.waitForSelector('h1[data-chort-state=active]');
    await frame.evaluate(() => {
      document.querySelector('h1')!.animate([{ opacity: 0.8 },{ opacity: 1 }],{duration:1500,iterations:Infinity});
    });
    await cmd({ type: 'playback', paused: true, speed: 0.25 });
    await frame.waitForFunction(() => document.getAnimations().some(a => a.playState === 'paused' && a.playbackRate === 0.25));
    await cmd({ type: 'playback', paused: false, speed: 1 });
    await frame.click('button');
    assert.match(await frame.$eval('button',e=>e.textContent!),/Save draft/);
    await cmd({type:'mode',mode:'interact'});
    await frame.click('button');
    await frame.waitForFunction(()=>document.querySelector('button')?.textContent?.includes('Saved'));
    await cmd({type:'replay'});
    await frame.waitForFunction(()=>document.querySelector('button')?.textContent?.includes('Save draft'));
    const path = join(dir,'boards/welcome.board.tsx'), original = await readFile(path,'utf8');
    await writeFile(path,original+'\nexport const broken = ;\n');
    const deadline = Date.now()+12000;
    while (!(await post('status',{file})).error) {
      if (Date.now()>deadline) throw Error('Missing HMR error');
      await new Promise(r=>setTimeout(r,100));
    }
    assert.equal(await frame.$eval('h1',e=>e.textContent),'Project draft');
    await writeFile(path,original.replace('{fixture.title}','Draft updated'));
    await frame.waitForFunction(()=>document.querySelector('h1')?.textContent==='Draft updated',{timeout:20000});
    assert.equal((await post('status',{file})).error,null);
    await writeFile(path,original);
    await frame.waitForFunction(()=>document.querySelector('h1')?.textContent==='Project draft');
    await page.evaluate(file => localStorage.setItem('chort.ui',JSON.stringify({tabs:[file],active:file,onboarded:true})),file);
    await page.goto(base);
    await page.waitForSelector('.code-artboard iframe');
    const editorBoard = await page.waitForFrame(f => f.url().startsWith(origin+'/__board/welcome'));
    await editorBoard.waitForSelector('html[data-chort-ready=true] h1',{timeout:20000});
    await page.keyboard.press('c');
    await page.waitForSelector('.code-canvas.is-comment');
    await editorBoard.waitForSelector('html[data-chort-cursor="crosshair"]');
    await editorBoard.click('h1');
    await page.waitForSelector('.code-compose.is-comment .field.field-area textarea');
    const focusedTag = await page.evaluate(() => document.activeElement?.tagName);
    assert.equal(focusedTag, 'TEXTAREA', 'composer textarea must be focused after clicking board');
    await page.keyboard.type('Tighten spacing');
    await page.keyboard.press('Enter');
    await page.waitForSelector('button.code-pin');
    assert.equal(await page.$('.code-compose.is-comment'),null);
    assert.equal(((await post('comments',{file})) as {messages:{text:string}[]}[]).at(-1)?.messages[0]?.text,'Tighten spacing');
    await page.click('button.code-pin');
    await page.waitForSelector('.code-thread-pop');
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!document.querySelector('.code-thread-pop'));
    await post('trust',{file,trusted:false});
    await page.waitForSelector('.code-trust');
    assert.equal(await page.$('.code-artboard iframe'),null);
    await page.close();
    await post('trust',{file});
  } finally { await browser.close(); }
  const rest = await cli('capture','welcome',...args);
  const hover = await cli('capture','welcome',...args,'--state','hover');
  const mobile = await cli('capture','welcome',...args,'--width','390');
  const png = await readFile(rest.path);
  assert.equal(png.readUInt32BE(16),960);
  assert.equal((await readFile(mobile.path)).readUInt32BE(16),390);
  assert.equal(png.equals(await readFile(hover.path)),false);
  const thumbResp = await fetch(base+'/api/thumb?file='+encodeURIComponent(file));
  assert.equal(thumbResp.headers.get('content-type'),'image/webp');
  const thumbBuf = Buffer.from(await thumbResp.arrayBuffer());
  assert.equal(thumbBuf.toString('ascii',12,16) === 'VP8 ' ? (thumbBuf.readUInt16LE(26) & 0x3fff) : thumbBuf.readUInt16LE(24) + 1, 960);
  assert.deepEqual(hover.steps,[{hover:'button'}]);
  assert.equal((await cli('check','welcome',...args)).ok,true);
  const result = await fetch(base+'/mcp?profile=code',{method:'POST',headers:{accept:'application/json, text/event-stream','content-type':'application/json','MCP-Protocol-Version':'2025-11-25'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_screenshot',arguments:{file,boardId:'welcome',format:'png'}}})});
  const raw = await result.text();
  const rpc = JSON.parse(raw.startsWith('event:') ? raw.split('\n').find(l=>l.startsWith('data:'))!.slice(5) : raw);
  assert.equal(rpc.result.content[1].type,'image');
  assert.equal(Buffer.from(rpc.result.content[1].data,'base64').readUInt32BE(16),960);
  const second = (await cli('init','Linked')).file;
  await cli('trust',second); await cli('link',dir,'--file',second);
  const linked = await post('start',{file:second});
  assert.equal(linked.origin,(await post('status',{file})).origin);
  assert.equal((await cli('check','welcome','--file',second)).ok,true);
  // A linked React checkout needn't adopt Vite as a dependency.
  const checkout = join(workspace,'checkout');
  await mkdir(join(checkout,'boards'),{recursive:true});
  await mkdir(join(checkout,'src'));
  await mkdir(join(checkout,'node_modules'));
  for (const dep of ['react','react-dom','scheduler','@types','csstype']) {
    await cp(join(dir,'node_modules',dep),join(checkout,'node_modules',dep),{recursive:true});
  }
  await cp(join(dir,'tsconfig.json'),join(checkout,'tsconfig.json'));
  await writeFile(join(checkout,'package.json'),'{"private":true,"type":"module"}');
  await writeFile(join(checkout,'src/Account.tsx'),'export function Account(){return <h1>Project account</h1>}');
  await writeFile(join(checkout,'boards/welcome.board.tsx'),"export { Account as Welcome } from '../src/Account'");
  await cli('link',checkout,'--file',second);
  assert.equal((await cli('check','welcome','--file',second)).ok,true);
  await app.close(); closed = true;
  await assert.rejects(fetch(base+'/health'));
  await run('npm',['run','build'],{cwd:dir,env});
  for (const file of await readdir(join(dir,'dist/assets'))) if (file.endsWith('.js')) {
    assert.doesNotMatch(await readFile(join(dir,'dist/assets',file),'utf8'),/data-chort-src|chort-replay/);
  }
  console.log('Passed: trust, shared linked runtime, source attribution, frame selection, interact/replay, HMR recovery, two widths, hover, CLI check, inline MCP PNG, standalone build.');
} finally { if (!closed) await app.close(); await rm(workspace,{recursive:true,force:true}); }
