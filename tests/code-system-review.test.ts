import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { digest } from '../src/core/code/source.ts';
import { createServer as createNetServer, type AddressInfo } from 'node:net';

async function freeCodePort() {
  const socket = createNetServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}

const caller = `import { Action as CTA } from '@kit';
export function Screen() {
  return <><CTA tone="dark" /><CTA tone="light" /></>
}`;
const component = `export function Button({tone}: {tone: "light"|"dark"}) {
  return <button>{tone}</button>
}`;
const use = 'Screen.tsx:3:' + (caller.split('\n')[2].lastIndexOf('<CTA') + 1);
const call = { source: use, hash: digest(caller), count: 1 };
const target = { boardId: 'screen', source: 'kit/Button.tsx:2:10', call, sourceHash: digest(component) };
let app: Awaited<ReturnType<typeof createApplication>>, root: string, repo: string, file: string;
const api = async (name: string, args = {}) => (await app.api('code/' + name, { file, ...args })).body as any;
async function inspect(args: object) {
  const res = await fetch('http://127.0.0.1:' + app.port + '/mcp?profile=code', {
    method: 'POST', headers: { accept: 'application/json, text/event-stream','content-type':'application/json','MCP-Protocol-Version':'2025-11-25' },
    body: JSON.stringify({ jsonrpc:'2.0', id:1, method:'tools/call', params:{ name:'get_selection', arguments:{file, ...args} } }),
  });
  const raw = await res.text();
  const result = JSON.parse(raw.startsWith('event:') ? raw.split('\n').find(l=>l.startsWith('data:'))!.slice(5) : raw).result;
  if (result.isError) throw Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(),'chort-review-')));
  repo = join(root, 'app');
  await mkdir(join(repo,'kit'),{recursive:true});
  app = await createApplication({workspace:root,dev:false,port:await freeCodePort()});
  file = ((await app.api('code/create', { name: 'Design' })).body as {file:string}).file;
  const boards = ['Screen','Other'].map(name => ({ id: name.toLowerCase(), name, module:name+'.tsx', export:name, viewports:[{width:900,height:700}] }));
  await writeFile(join(root,file,'chort.json'),JSON.stringify({version:1, boards}));
  await writeFile(join(repo,'tsconfig.json'), JSON.stringify({compilerOptions:{paths:{'@kit':['./kit/index.ts']}}}));
  await writeFile(join(repo,'kit/index.ts'), "export { Button as Action } from './Button';");
  await writeFile(join(repo,'kit/Button.tsx'),component);
  await writeFile(join(repo,'Screen.tsx'),caller);
  await writeFile(join(repo,'Other.tsx'),caller.replace('Screen','Other'));
  await api('trust');
  await api('link',{root:repo});
});
afterEach(async () => { await app.close(); await rm(root,{recursive:true,force:true}); });

it('sends the exact call and both edit scopes to MCP, without depending on the current selection', async () => {
  const thread = await api('comment', { ...target, text: 'Only change the second button.' });
  expect(thread.call).toEqual(call);
  const selected = await inspect({threadId:thread.id});
  expect(selected).toMatchObject({ call, source:target.source, props:{ conflict:false, props:[{ name:'tone',value:'light' }] },
    scope:{boards:['screen','other']}, callScope:{boards:['screen']} });
  expect(selected.sourceLine).toBe('<button>{tone}</button>');
  expect(selected.callLine).toBe('<CTA tone="light" /></>');
  expect(await inspect({})).toBeNull();
  await api('selection', { ...target, hash: digest(component) });
  expect(await inspect({})).toMatchObject({call, props:selected.props});
  // An edit elsewhere in the file leaves the comment on its element; one that rewrites the element does not.
  await writeFile(join(repo,'Screen.tsx'),caller+'\n');
  expect(await inspect({threadId:thread.id})).toMatchObject({callLine:selected.callLine,sourceLine:selected.sourceLine});
  await writeFile(join(repo,'Screen.tsx'),caller.replace('<CTA tone="light" /></>','<p>Gone</p></>'));
  const stale = await inspect({threadId:thread.id});
  expect(stale).toMatchObject({stale:true});
  expect(stale).not.toHaveProperty('sourceLine');
  expect(stale).not.toHaveProperty('callLine');
  expect(await inspect({})).toBeNull();
  await expect(inspect({threadId:crypto.randomUUID()})).rejects.toThrow(/unknown/i);
});

it('edits a linked, unregistered component through a TS path alias and named barrel, preserving the sibling and restoring exact bytes', async () => {
  const args = { source:use, hash:call.hash, name:'tone', value:'dark', instances:1 };
  const edit = await api('prop',args);
  expect(edit).toMatchObject({conflict:false,revert:expect.any(String)});
  expect(await readFile(join(repo,'Screen.tsx'),'utf8')).toBe(caller.replace('"light"','"dark"'));
  await api('prop',{source:use,hash:edit.hash,revert:edit.revert});
  expect(await readFile(join(repo,'Screen.tsx'),'utf8')).toBe(caller);
  await writeFile(join(repo,'kit/index.ts'), "export * from './More'; export * from './Button';");
  await writeFile(join(repo,'kit/More.ts'), "export * from './index';");
  expect(await api('prop',args)).toMatchObject({conflict:true});
  expect(await readFile(join(repo,'Screen.tsx'),'utf8')).toBe(caller);
});
