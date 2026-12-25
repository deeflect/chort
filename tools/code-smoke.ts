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
    assert(selection.rect.width > 0 && selection.rect.height > 0);
    assert.equal(selection.hash, await frame.$eval('h1',e=>e.getAttribute('data-chort-hash')));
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
    await page.evaluate(file => localStorage.setItem('chort.ui',JSON.stringify({tabs:[file],active:file,onboarded:true})),file);
    await page.setViewport({width:1440,height:960});
    await page.goto(base);
    await page.waitForSelector('.code-artboard iframe');
    const editorBoard = await page.waitForFrame(f => f.url().startsWith(origin+'/__board/welcome'));
    await editorBoard.waitForSelector('html[data-chort-ready=true] h1',{timeout:20000});
    const mode = (value: 'agent' | 'edit') => page.click(`[aria-label="Workspace mode"] [data-value="${value}"]`);
    const selectMode = '.code-dock [aria-label="Select"][aria-pressed="true"]';
    const commentMode = '.code-canvas.is-comment [aria-label="Comment"][aria-pressed="true"]';
    const edits: string[] = [];
    page.on('request', req => {
      if (/\/api\/code\/(text|prop|token|style)$/.test(req.url())) edits.push(req.url());
    });
    await page.waitForSelector(selectMode);
    assert.equal(await page.$('.code-left, [data-value="inspect"], [aria-label="Undo"], .is-draggable'), null);
    assert.ok(await page.$('.code-dock [aria-label="Select"]'));
    await page.click('[aria-label="Open project panel"]');
    assert.equal(await page.$('[aria-label="Outline"]'), null);
    await page.locator('[aria-label="Close project panel"]').click();
    await editorBoard.waitForSelector('html[data-chort-cursor="default"]');
    const header = (await (await page.$('.code-board-name'))!.boundingBox())!;
    await page.mouse.move(header.x + 4, header.y + 4);
    await page.mouse.down();
    await page.mouse.move(header.x + 84, header.y + 14, { steps: 4 });
    await page.mouse.up();
    assert.equal(await page.evaluate(file => localStorage.getItem('chort.code.offsets:' + file), file), null);
    // Puppeteer doesn't account for the outer iframe's canvas scale.
    async function clickBoard(selector: string, index = 0, count = 1) {
      const inner = await (await editorBoard.$$(selector))[index].evaluate(el => {
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: innerWidth };
      });
      const host = (await (await editorBoard.parentFrame()!.frameElement())!.boundingBox())!;
      await page.mouse.click(host.x + inner.x * host.width / inner.width, host.y + inner.y * host.width / inner.width, { count });
    }
    await editorBoard.waitForSelector('h1[data-chort-literal]');
    await clickBoard('h1', 0, 2);
    await page.waitForSelector('.code-right .sample-inspector');
    assert.equal(await page.$('.code-compose, .code-right .ins-field, .code-right textarea, .code-right [aria-label="Layout"]'), null);
    assert.deepEqual(edits, []);
    await page.click('.code-dock [aria-label="Comment"]');
    await editorBoard.waitForSelector('html[data-chort-cursor="crosshair"]');
    await clickBoard('h1', 0, 2);
    await page.waitForSelector('.code-compose.is-comment textarea');
    assert.equal(await page.$('.code-compose.is-text'), null);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.code-compose', { hidden: true });
    await clickBoard('h1');
    await page.waitForSelector('.code-compose.is-comment .field.field-area textarea');
    const focusedTag = await page.evaluate(() => document.activeElement?.tagName);
    assert.equal(focusedTag, 'TEXTAREA', 'composer textarea must be focused after clicking board');
    await page.keyboard.type('Tighten spacing');
    await page.keyboard.press('Enter');
    await page.waitForSelector('button.code-pin');
    assert.equal(await page.$('.code-compose.is-comment'),null);
    const posted = ((await post('comments',{file})) as {id:string;messages:{text:string}[]}[]).at(-1)!;
    assert.equal(posted.messages[0]?.text,'Tighten spacing');
    await page.waitForSelector('.code-right .code-thread ::-p-text(Tighten spacing)');
    assert.equal(await page.$('.code-right .comments-task'), null);
    await page.locator('[aria-label="Thread status"] [data-value="resolved"]').click();
    assert.equal(await page.$('.code-right .comments-task'), null);
    await page.click('[aria-label="Thread status"] [data-value="open"]');
    await page.waitForSelector(commentMode);
    await page.click('button.code-pin');
    await page.waitForSelector('.code-thread-pop');
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!document.querySelector('.code-thread-pop'));
    await page.keyboard.press('Escape');
    await page.waitForSelector(selectMode);
    await page.click('.code-right .code-thread .code-thread-target');
    await page.waitForSelector('.code-thread-pop [aria-label="Reply"]');
    await page.type('.code-thread-pop [aria-label="Reply"]', 'Check mobile too');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.code-thread-pop ::-p-text(Check mobile too)');
    assert.equal(await page.$('.code-compose'), null);
    await page.keyboard.press('Escape');
    // Play is one toggle in the dock; the playback pill sits top centre only while it is on.
    const play = '.code-dock [aria-label="Interact (Play)"]';
    assert.equal(await page.$('.code-playback'), null);
    const spin = () => editorBoard.evaluate(() => { document.querySelector('h1')!.animate([{ opacity: 0.8 },{ opacity: 1 }],{duration:1500,iterations:Infinity}); });
    const normal = () => editorBoard.waitForFunction(() => document.getAnimations().length > 0 && document.getAnimations().every(a => a.playState === 'running' && a.playbackRate === 1), { polling: 100 });
    await page.click(play);
    await editorBoard.waitForSelector('html[data-chort-mode="interact"]');
    await page.waitForFunction(() => document.querySelector('.code-playback')?.getAnimations().length === 0);
    const chrome = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const bar = box('.code-playback'), canvas = box('.code-canvas');
      const size = (s: string) => [...new Set([...document.querySelectorAll(s)].map(e => { const r = e.getBoundingClientRect(); return r.width + 'x' + r.height; }))];
      return {
        top: bar.top - canvas.top, centred: Math.abs(bar.left + bar.width / 2 - (canvas.left + canvas.width / 2)) < 1,
        shells: size('.code-playback, .code-dock, .code-zoom'), targets: size('.code-playback .icon-button, .code-dock .icon-button, .code-zoom .icon-button'),
        glyphs: size('.code-playback .icon-button svg, .code-dock .icon-button svg, .code-zoom .icon-button svg'), segments: size('.workspace-mode .segment'),
      };
    });
    assert(chrome.shells.every(s => s.endsWith('x36')), 'every pill is 36 high: ' + chrome.shells);
    assert.deepEqual({ ...chrome, shells: undefined }, { top: 12, centred: true, shells: undefined, targets: ['28x28'], glyphs: ['14x14'], segments: ['64x28'] }, 'code chrome geometry');
    await clickBoard('button');
    await editorBoard.waitForFunction(() => document.querySelector('button')?.textContent?.includes('Saved'));
    await page.keyboard.press('Escape');
    await page.waitForSelector(selectMode);
    assert.equal(await page.$('.code-playback:not([inert])'), null);
    await page.waitForSelector('.code-playback', { hidden: true, timeout: 2000 });
    // Canvas cannot replay, pause or slow a board from the keyboard, where no control would show it.
    await spin();
    await page.keyboard.press('r');
    await page.keyboard.press('p');
    await new Promise(r => setTimeout(r, 400));
    assert.match(await editorBoard.$eval('button', e => e.textContent!), /Saved/);
    await normal();
    await page.click(play);
    await page.click('.code-playback [aria-label="Pause"]');
    await page.click('.code-playback .code-speed');
    // A paused board also holds its animation frames, so poll on a timer.
    await editorBoard.waitForFunction(() => document.getAnimations().some(a => a.playState === 'paused' && a.playbackRate === 0.5), { polling: 100 });
    await page.click('.code-playback [aria-label="Replay board"]');
    await editorBoard.waitForFunction(() => document.querySelector('button')?.textContent?.includes('Save draft'));
    await spin();
    await page.click('.code-playback [aria-label="Pause"]');
    await editorBoard.waitForFunction(() => document.getAnimations().some(a => a.playState === 'paused'), { polling: 100 });
    // Leaving Interact always returns to normal speed, unpaused.
    await page.keyboard.press('Escape');
    await page.waitForSelector(selectMode);
    await normal();
    await page.click(play);
    assert.equal(await page.$eval('.code-playback .code-speed', e => e.textContent), '1×');
    assert.equal(await page.$('.code-playback [aria-label="Resume"]'), null);
    await page.click(play);
    await page.waitForSelector(selectMode);
    await writeFile(path, original);
    await editorBoard.waitForFunction(() => document.querySelector('h1')?.textContent === 'Project draft');
    await page.click('[role="tab"][data-value="check"]');
    await page.click('.code-health-head button');
    // A clean check is one line; its renders wait in Details.
    await (await page.waitForSelector('section[aria-label="Details"] .disclosure[aria-expanded="false"]', {timeout: 60000}))!.click();
    await page.waitForSelector('.code-check-target');
    const replayCases = await page.$$eval('.code-run-link', buttons => buttons.map(button => button.textContent));
    assert.deepEqual(replayCases, ['Default · 960×640', 'Default · 390×640', 'hover · 960×640', 'hover · 390×640']);
    await page.$$eval('.code-run-link', buttons => (buttons.at(-1) as HTMLButtonElement).click());
    await page.waitForSelector('.code-check-replay img', {timeout: 30000});
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.code-check-replay img')?.naturalWidth === 390);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.code-check-replay'));
    assert.deepEqual(edits, []);
    await mode('edit');
    await page.waitForSelector('.code-left [aria-label="Outline"]');
    await page.waitForSelector('.code-board header.is-draggable');
    await page.locator('[role="tab"][data-value="inspect"]').click();
    // A registered Button's literal prop, changed from the inspector and undone from the toolbar.
    const manifestPath = join(dir,'chort.json'), manifest = await readFile(manifestPath,'utf8');
    const withButtons = original.replace("import { fixture }","import { Button } from '../shared/Button';\nimport { fixture }")
      .replace('</motion.button>','</motion.button>\n    <Button variant="primary">Keep</Button>\n    <Button details={{ seats: 3 }} variant="primary">Change</Button>');
    await mkdir(join(dir,'shared'));
    await writeFile(join(dir,'shared/Button.tsx'),"type Props = { details?: { seats: number }; variant?: 'primary' | 'ghost'; children?: string };\nexport function Button({ variant = 'primary', details, children }: Props) { return <button data-variant={variant} data-seats={details?.seats}>{children}{variant === 'ghost' ? ' changed' : ''}</button>; }\n");
    await writeFile(manifestPath,JSON.stringify({ ...JSON.parse(manifest), system:{ elements:[{ id:'button', name:'Button', module:'shared/Button.tsx', export:'Button' }] } }));
    await writeFile(path,withButtons);
    const variants = (expected: string) => editorBoard.waitForFunction((want: string) =>
      [...document.querySelectorAll<HTMLElement>('button[data-variant]')].map(b => b.dataset.variant).join() === want,{timeout:20000},expected);
    // The inspector needs a desktop width, and the canvas scales the board, so click where the button really is.
    await page.setViewport({width:1440,height:900});
    await page.waitForSelector('aside.code-right');
    await variants('primary,primary');
    await mode('agent');
    await page.waitForSelector('.code-right', { hidden: true });
    await page.waitForSelector(selectMode);
    await page.keyboard.press('c');
    await page.waitForSelector(commentMode);
    await clickBoard('button[data-variant]', 1);
    await page.waitForSelector('.code-compose.is-comment textarea');
    await page.keyboard.type('Change only this button');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.code-compose', { hidden: true });
    if (!await page.$('.code-right:not([inert])')) await page.click('.code-open-right button');
    const usage = '.code-right .code-thread ::-p-text(Show component usage)';
    await page.waitForSelector(usage);
    await page.locator(usage).click();
    await page.waitForSelector('.code-right .code-thread .code-usage-row');
    const detail = await page.$eval('.code-right .code-thread .code-impact-note',el=>el.textContent);
    assert.match(detail!, /Called at boards\/welcome.board.tsx/);
    assert.match(detail!, /variant = "primary"/);
    assert.match(detail!, /details.seats = 3/);
    const feedback = await post('comments',{file}) as {call?: {source:string;count:number}}[];
    assert.equal(feedback.at(-1)?.call?.count,1);
    const line = withButtons.split('\n').findIndex(row=>row.includes('>Change<')) + 1;
    assert.equal(feedback.at(-1)?.call?.source, `boards/welcome.board.tsx:${line}:5`);
    assert.equal(await readFile(path,'utf8'),withButtons);
    await mode('edit');
    await page.locator('[role="tab"][data-value="inspect"]').click();
    await clickBoard('button[data-variant]', 1);
    const field = 'section[aria-label="Props"] button[aria-label="variant"]:not([disabled])';
    await page.waitForSelector(field,{timeout:20000});
    assert.match(await page.$eval(field,e=>e.textContent!),/primary/);
    const seats = 'section[aria-label="Props"] input[aria-label="details.seats"]:not([disabled])';
    await page.locator(seats).fill('8');
    await page.keyboard.press('Enter');
    await editorBoard.waitForSelector('button[data-seats="8"]');
    assert.equal(await readFile(path,'utf8'),withButtons.replace('seats: 3', 'seats: 8'));
    await page.click('button[aria-label="Undo"]');
    await editorBoard.waitForSelector('button[data-seats="3"]');
    assert.equal(await readFile(path,'utf8'),withButtons);
    await page.waitForSelector(field);
    const scope = 'section[aria-label="Edit scope"]', compare = 'section[aria-label="Before and after"]';
    await page.locator('.sample-details[aria-expanded="false"]').click();
    await page.locator(scope+' .code-health-head button').click();
    await page.waitForSelector(compare,{timeout:60000});
    await page.click(field);
    await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(item => item.textContent?.trim() === 'ghost')!.click());
    await variants('primary,ghost');
    assert.equal(await readFile(path,'utf8'),withButtons.replace('<Button details={{ seats: 3 }} variant="primary">Change','<Button details={{ seats: 3 }} variant="ghost">Change'));
    // The same selection follows the reload and unlocks on the new render.
    await page.waitForFunction((selector: string) => document.querySelector(selector)?.textContent?.includes('ghost'),{timeout:20000},field);
    await page.locator(compare+' .code-health-head button:first-child').click();
    await page.waitForSelector(compare+' .code-impact-crops img',{timeout:60000});
    await page.waitForFunction(selector=>[...document.querySelectorAll<HTMLImageElement>(selector)].every(img=>img.naturalWidth>0),{},compare+' .code-impact-crops img');
    await page.$$eval(compare+' article',cards=>{
      const mobile = cards.find(card=>card.textContent?.includes('390 · hover'));
      if (!mobile) throw Error('Missing mobile hover comparison: '+cards.map(card=>card.textContent).join());
      mobile.querySelector<HTMLButtonElement>('.code-coverage-foot button')!.click();
    });
    await editorBoard.waitForFunction(()=>innerWidth===390 && !!document.querySelector('button[data-chort-state="hover"]'),{timeout:15000});
    await mode('agent');
    await page.waitForSelector(selectMode);
    edits.length = 0;
    await page.keyboard.down('Control');
    await page.keyboard.press('z');
    await page.keyboard.up('Control');
    await page.keyboard.press('v');
    await page.waitForSelector(selectMode);
    await mode('edit');
    await page.waitForSelector('button[aria-label="Undo"]:enabled');
    // Undo, tools and zoom stay apart inside the canvas, the mode switch last in the tools and clickable, from desktop to split widths.
    for (const width of [1440,1100,900,700,480]) {
      await page.setViewport({width,height:900});
      // The panel media queries apply at once, React closes the panels on the later change event; measure once they follow (1280 left, 1024 right).
      await page.waitForFunction((w: number) => innerWidth === w && (w >= 1280 || !document.querySelector('.code-left')) && (w >= 1024 || !document.querySelector('.code-right')),{},width);
      const pills = await page.evaluate(() => {
        const boxes = ['.code-history','.code-dock','.code-zoom'].map(s => document.querySelector(s)!.getBoundingClientRect());
        const canvas = document.querySelector('.code-canvas')!.getBoundingClientRect(), mode = document.querySelector('.code-dock')!.lastElementChild!;
        return {
          apart: boxes.every((a,i) => boxes.slice(i+1).every(b => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)),
          inside: boxes.every(b => b.left >= canvas.left && b.right <= canvas.right + 0.5),
          mode: mode.getAttribute('aria-label'),
          hit: [...mode.querySelectorAll('button')].every(b => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)); }),
          top: (() => {
            const ends = [...document.querySelectorAll('.code-open-left, .code-open-right')].filter(e => !e.closest('[inert]')).map(e => e.getBoundingClientRect());
            return ends.every((a,i) => a.left >= canvas.left && a.right <= canvas.right && ends.slice(i+1).every(b => a.right <= b.left || b.right <= a.left));
          })(),
        };
      });
      assert.deepEqual(pills,{apart:true,inside:true,mode:'Workspace mode',hit:true,top:true},'code pills at '+width);
    }
    await page.setViewport({width:1440,height:900});
    assert.deepEqual(edits, []);
    await page.click('button[aria-label="Undo"]');
    await variants('primary,primary');
    assert.equal(await readFile(path,'utf8'),withButtons);
    // Board iframe stays ready (not stuck under skeleton) and System element card clears its skeleton across state toggles.
    await page.waitForSelector('.code-artboard iframe.skeleton-frame.is-ready');
    assert.equal(await page.$('.code-artboard .skeleton'), null);
    await page.locator('.code-system-nav button').click();
    await page.waitForSelector('.code-element-card iframe.skeleton-frame.is-ready', { timeout: 20000 });
    await page.waitForSelector('.code-element-card .skeleton', { hidden: true });
    // Project row in right inspector stays single-line without the .chort-code extension.
    const meta = await page.$eval('.code-right section[aria-label="Project"] .code-meta', (el) => ({
      text: el.textContent?.trim(),
      height: el.getBoundingClientRect().height,
    }));
    assert.equal(meta.text, 'Draft');
    assert.ok(meta.height <= 28, 'expected single-line Project row, got ' + meta.height);
    await page.click('.code-element-card [aria-label="Button state"] [data-value="hover"]');
    await page.waitForSelector('.code-element-card iframe.skeleton-frame.is-ready');
    assert.equal(await page.$('.code-element-card .skeleton'), null);
    await page.click('.code-flows-list button');
    await page.waitForSelector('.code-artboard iframe.skeleton-frame.is-ready');
    await writeFile(path,original); await writeFile(manifestPath,manifest);
    const reloadedBoard = page.frames().find(f => f.url().startsWith(origin+'/__board/welcome') && !f.detached)!;
    await reloadedBoard.waitForFunction(() => !document.querySelector('button[data-variant]'),{timeout:20000});
    await rm(join(dir,'shared/Button.tsx'));
    await mode('agent');
    await page.click('.tab-home');
    await page.waitForSelector('.code-editor', { hidden: true });
    await page.click('.tabstrip [role="tab"]');
    await page.waitForSelector(selectMode);
    await page.waitForSelector('button.code-pin');
    await post('trust',{file,trusted:false});
    await page.waitForSelector('.code-trust');
    assert.equal(await page.$('.code-artboard iframe'),null);
    await page.click('.code-trust [aria-label="Close"]');
    await page.click('[aria-label="Open project panel"]');
    await page.locator('.code-footer ::-p-text(Trust…)').click();
    await page.waitForSelector('.code-trust');
    assert.equal((await post('open',{file})).trusted, false);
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
  const complete = await cli('check','welcome','--final',...args);
  assert.equal(complete.scope,'final');
  assert.equal(complete.ok,true);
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
  await writeFile(join(checkout,'src/globals.css'),':root { --ink: #123; } h1 { color:var(--ink) }');
  await writeFile(join(checkout,'src/Account.tsx'),'export function Account(){return <h1>Project account</h1>}');
  await writeFile(join(checkout,'boards/welcome.board.tsx'),"export { Account as Welcome } from '../src/Account'");
  await cli('link',checkout,'--file',second);
  assert.equal((await cli('check','welcome','--file',second)).ok,true);
  assert.equal((await post('tokens',{file:second})).source,'src/globals.css');
  // The same manifest against this checkout has no button for the declared hover state.
  await assert.rejects(cli('check','welcome','--final','--file',second), (failure: { stdout: string }) => {
    const report = JSON.parse(failure.stdout);
    assert.equal(report.scope,'final');
    assert.equal(report.ok,false);
    assert.deepEqual(report.boards[0].errors.map((error: string) => error.split(']')[0]), ['[hover 960x640','[hover 390x640']);
    return true;
  });
  // Drive the installed web UI against a fresh checkout that needs the bundle's Vite.
  const project = join(workspace,'Shop');
  await cp(checkout,project,{recursive:true});
  await writeFile(join(project,'package.json'),JSON.stringify({ private:true, type:'module', dependencies:{ react:'^19', 'react-dom':'^19', vite:'^7' } }));
  await writeFile(join(project,'src/Settings.tsx'), 'export function Settings({title}:{title:string}) {return <h1>Shop {title}</h1>}');
  await writeFile(join(project,'src/Pages.tsx'),Array.from({length:8},(_,i)=>'export function Page'+i+'(){return <p/>}').join('\n'));
  const wizard = await launchBrowser();
  try {
    const tab = await wizard.newPage();
    await tab.setViewport({width:1440,height:900});
    await tab.evaluateOnNewDocument(() => localStorage.setItem('chort.ui', JSON.stringify({onboarded:true})));
    await tab.goto(base);
    await tab.locator('button[aria-label="New file"]').click();
    await tab.locator('::-p-text(Open Astro or React project…)').click();
    await tab.locator('input[aria-label="Project folder"]').fill(project);
    await tab.keyboard.press('Enter');
    const search = tab.locator('input[aria-label="Filter exports"]');
    await search.fill('NoSuchScreen');
    const confirm = '.repo-setup .dialog-foot .button-primary';
    await tab.waitForSelector(confirm+':disabled');
    await search.fill('Settings');
    await tab.locator('.repo-setup-fold ::-p-text(Wrapper for Settings)').click();
    await tab.waitForSelector('.repo-setup-code');
    assert.match(await tab.$eval('.repo-setup-code',el=>el.textContent!),/Settings title=/);
    await tab.locator(confirm).click();
    const preview = await tab.waitForFrame(f=>f.url().includes('/__board/settings'),{timeout:60000});
    await preview.waitForSelector('html[data-chort-ready=true] h1');
    assert.equal(await preview.$eval('h1',el=>el.textContent),'Shop title');
    assert.deepEqual(await readdir(join(project,'src/chort')),['Settings.board.tsx']);
  } finally { await wizard.close(); }
  await app.close(); closed = true;
  await assert.rejects(fetch(base+'/health'));
  await run('npm',['run','build'],{cwd:dir,env});
  for (const file of await readdir(join(dir,'dist/assets'))) if (file.endsWith('.js')) {
    assert.doesNotMatch(await readFile(join(dir,'dist/assets',file),'utf8'),/data-chort-src|chort-replay/);
  }
  console.log('Passed: guided React setup, trust, shared linked runtime, source attribution, frame selection, Agent comments and replies, Review/Edit switch, interact/replay, HMR recovery, inspector prop edit, comparison, mobile state and undo, two widths, hover, CLI check, inline MCP PNG, standalone build.');
} finally { if (!closed) await app.close(); await rm(workspace,{recursive:true,force:true}); }
