import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { createServer } from 'vite';
import { createApplication } from '../src/core/main.ts';
import { boardBridge } from '../src/core/code/bridge.ts';
import { mountFrame } from '../src/core/code/frame.ts';
import { attributeSource, digest } from '../src/core/code/source.ts';
import { launchBrowser } from '../src/core/worker/browser.ts';

async function freeCodePort() {
  const socket = createNetServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}

const BUTTON = `import type { ComponentProps, ReactNode } from 'react';
type Variant = 'primary' | 'ghost';
type Props = ComponentProps<'button'> & { variant?: Variant; size?: 'sm' | 'lg'; loading?: boolean; children?: ReactNode };
// No rest spread: the call marker never reaches the DOM, so mapping has to come from the owner.
export function Button({ variant = 'primary', size, loading, disabled, onClick, children }: Props) {
  return <button data-variant={variant} data-size={size} aria-busy={loading} disabled={disabled} onClick={onClick}>{children}</button>;
}
`;
const BOARD = `import { useState } from 'react';
import { Button } from '../ui/Button';
const rows = ['One', 'Two'];
export function Home({ extra = {} }: { extra?: object }) {
  const [on, setOn] = useState(false);
  return <main>
    <Button variant="primary">Save</Button>
    <Button variant="primary">Cancel</Button>
    <Button variant={on ? 'ghost' : 'primary'} onClick={() => setOn(!on)}>Toggle</Button>
    <Button {...extra}>Spread</Button>
    {rows.map(row => <Button key={row} variant="ghost">{row}</Button>)}
    <section>Plain</section>
  </main>;
}
`;
// Never rendered: shapes a bundler may reject but an edit still has to refuse.
const ODD = `import { ArrowRight } from 'lucide-react';
import { Fragment } from 'react';
import { Card } from '../ui/Card';
import Chip from '../ui/Chip';
import { Button } from '../ui/Button';
export const Odd = ({ rest = {} }) => <Fragment>
  <Button variant="ghost" variant="primary">Twice</Button>
  <Button size="sm" {...rest}>Before</Button>
  <Button {...rest} size="sm">After</Button>
  <Card><ArrowRight /></Card>
  <Chip label="Tag" />
</Fragment>;
`;
const CHIP = `import { cva, type VariantProps } from 'class-variance-authority';
import { forwardRef, type ButtonHTMLAttributes } from 'react';
const chip = cva('chip', { variants: { tone: { neutral: 'a', danger: 'b' }, dense: { true: 'c', false: '' }, 'bad"key': { x: '' } } });
export interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof chip> { pressed?: boolean; label: string; onPick?: () => void }
const Chip = forwardRef<HTMLButtonElement, ChipProps>(({ tone, dense, pressed, label, ...rest }, ref) => <button ref={ref} aria-pressed={pressed} {...rest}>{label}</button>);
export default Chip;
`;

let app: Awaited<ReturnType<typeof createApplication>>, root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-code-props-')));
  app = await createApplication({ workspace: root, dev: false, port: await freeCodePort() });
});
afterEach(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
const call = async (action: string, args: Record<string, unknown>) => (await app.api('code/' + action, args)).body as Record<string, any>;
const anchor = (file: string, code: string, needle: string) => {
  const before = code.slice(0, code.indexOf(needle)).split('\n');
  expect(code.split(needle).length).toBe(2);
  return `${file}:${before.length}:${before.at(-1)!.length + 1}`;
};

async function project() {
  const file = (await call('create', { name: 'Props' })).file as string, dir = join(root, file);
  await mkdir(join(dir, 'ui'), { recursive: true });
  await writeFile(join(dir, 'ui/Button.tsx'), BUTTON);
  await writeFile(join(dir, 'ui/Chip.tsx'), CHIP);
  await writeFile(join(dir, 'ui/Card.tsx'), 'export const Card = (p: { children?: unknown }) => <div>{p.children as never}</div>;\n');
  await writeFile(join(dir, 'boards/home.board.tsx'), BOARD);
  await writeFile(join(dir, 'boards/odd.tsx'), ODD);
  await writeFile(join(dir, 'chort.json'), JSON.stringify({
    version: 1,
    boards: [{ id: 'home', name: 'Home', module: 'boards/home.board.tsx', export: 'Home', viewports: [{ width: 960, height: 640 }] }],
    system: {
      elements: [{ id: 'button', name: 'Button', module: 'system/elements.tsx', export: 'ButtonElement', source: 'ui/Button.tsx' }],
      components: [{ id: 'chip', name: 'Chip', module: 'ui/Chip.tsx', export: 'default' }],
    },
  }));
  await call('trust', { file });
  const at = (needle: string) => anchor('boards/home.board.tsx', BOARD, needle);
  return { file, dir, path: join(dir, 'boards/home.board.tsx'), at, hash: digest(BOARD) };
}

it('rewrites one literal on the picked Button call, leaves its sibling alone and undoes to the original bytes', async () => {
  const { file, path, at, hash } = await project(), source = at('<Button variant="primary">Cancel');
  const edits: string[] = [];
  app.events.on('codeEdit', e => edits.push(e.kind));
  expect(await call('props', { file, source, hash })).toEqual({
    conflict: false, hash, repeated: false, component: { id: 'button', name: 'Button', kind: 'element' },
    props: [
      { name: 'disabled', optional: true, kind: 'boolean' },
      { name: 'variant', optional: true, kind: 'enum', options: ['primary', 'ghost'], value: 'primary' },
      { name: 'size', optional: true, kind: 'enum', options: ['sm', 'lg'] },
      { name: 'loading', optional: true, kind: 'boolean' },
    ],
  });
  const steps: [string, boolean | string, string][] = [
    ['variant', 'ghost', '<Button variant="ghost">Cancel'],
    ['disabled', true, '<Button variant="ghost" disabled>Cancel'],
    ['disabled', false, '<Button variant="ghost" disabled={false}>Cancel'],
    ['disabled', true, '<Button variant="ghost" disabled={true}>Cancel'],
    ['size', 'lg', '<Button variant="ghost" disabled={true} size="lg">Cancel'],
  ];
  const done: { hash: string; revert: string }[] = [];
  let current = hash;
  for (const [name, value, tag] of steps) {
    const result = await call('prop', { file, source, hash: current, name, value, instances: 1 });
    expect(result).toMatchObject({ conflict: false, revert: expect.any(String) });
    // Everything but the picked tag is the original text, the sibling Save call included.
    expect(await readFile(path, 'utf8')).toBe(BOARD.replace('<Button variant="primary">Cancel', tag));
    // The same request again is bound to a render that no longer exists.
    expect(await call('prop', { file, source, hash: current, name, value, instances: 1 })).toEqual({ conflict: true, reason: 'stale' });
    // Asking for the value already in source writes nothing.
    expect(await call('prop', { file, source, hash: result.hash, name, value, instances: 1 })).toEqual({ conflict: false, hash: result.hash });
    done.push({ hash: result.hash, revert: result.revert });
    current = result.hash;
  }
  expect(edits).toEqual(steps.map(() => 'prop'));
  const edited = await readFile(path, 'utf8');
  expect(await call('prop', { file, source, hash, revert: done.at(-1)!.revert })).toEqual({ conflict: true, reason: 'stale' });
  expect(await readFile(path, 'utf8')).toBe(edited);
  for (const step of done.reverse()) current = (await call('prop', { file, source, hash: step.hash, revert: step.revert })).hash;
  expect(await readFile(path, 'utf8')).toBe(BOARD);
  expect(current).toBe(hash);
});

it('refuses stale, computed, ambiguous, repeated and unregistered calls without touching the file', async () => {
  const { file, dir, path, at, hash } = await project();
  const plain = at('<Button variant="primary">Save'), write = { file, hash, name: 'variant', value: 'ghost', instances: 1 };

  const computed = at('<Button variant={on');
  expect((await call('props', { file, source: computed, hash })).props[1]).toEqual({ name: 'variant', optional: true, kind: 'enum', options: ['primary', 'ghost'], blocked: 'computed', expression: "{on ? 'ghost' : 'primary'}" });
  expect(await call('prop', { ...write, source: computed })).toEqual({ conflict: true, reason: 'computed' });

  const spread = at('<Button {...extra}>');
  expect((await call('props', { file, source: spread, hash })).props.map((p: { blocked?: string }) => p.blocked)).toEqual(Array(4).fill('ambiguous'));
  expect(await call('prop', { ...write, source: spread })).toEqual({ conflict: true, reason: 'ambiguous' });

  const row = at('<Button key={row}');
  expect(await call('props', { file, source: row, hash })).toMatchObject({ repeated: true, props: [{}, { value: 'ghost' }, {}, {}] });
  expect(await call('prop', { ...write, source: row, value: 'primary' })).toEqual({ conflict: true, reason: 'repeated' });
  // The renderer reports how many live instances share a call. Anything but exactly one is refused.
  expect(await call('prop', { ...write, source: plain, instances: 2 })).toEqual({ conflict: true, reason: 'repeated' });
  expect(await call('prop', { ...write, source: plain, instances: undefined })).toEqual({ conflict: true, reason: 'repeated' });

  expect(await call('prop', { ...write, source: plain, hash: digest('older') })).toEqual({ conflict: true, reason: 'stale' });
  expect(await call('prop', { ...write, source: plain.replace(/\d+$/, c => String(Number(c) + 1)) })).toEqual({ conflict: true, reason: 'stale' });
  expect(await call('prop', { ...write, source: at('<section>') })).toEqual({ conflict: true, reason: 'unregistered' });
  await expect(call('prop', { ...write, source: plain, value: 'ghost" onClick={alert(1)}' })).rejects.toThrow('Unsupported prop value');
  await expect(call('prop', { ...write, source: plain, name: 'onClick', value: true })).rejects.toThrow('Unsupported prop value');
  await expect(call('prop', { ...write, source: plain, name: 'disabled', value: 'true' })).rejects.toThrow('Unsupported prop value');
  expect(await readFile(path, 'utf8')).toBe(BOARD);

  const odd = { file, hash: digest(ODD) }, oddAt = (needle: string) => anchor('boards/odd.tsx', ODD, needle);
  const blocked = async (needle: string) => Object.fromEntries((await call('props', { ...odd, source: oddAt(needle) })).props.map((p: { name: string; blocked?: string; value?: unknown }) => [p.name, p.blocked ?? p.value]));
  expect(await blocked('<Button variant="ghost" variant')).toMatchObject({ variant: 'ambiguous', size: undefined });
  expect(await blocked('<Button size="sm" {...rest}')).toMatchObject({ variant: 'ambiguous', size: 'ambiguous' });
  expect(await blocked('<Button {...rest} size="sm"')).toMatchObject({ variant: 'ambiguous', size: 'sm' });
  expect(await call('prop', { ...odd, source: oddAt('<Button variant="ghost" variant'), name: 'variant', value: 'ghost', instances: 1 })).toEqual({ conflict: true, reason: 'ambiguous' });
  expect(await call('props', { ...odd, source: oddAt('<Card>') })).toEqual({ conflict: true, reason: 'unregistered' });
  // A default-exported forwardRef with an interface, a DOM base type and cva variants. Names that need escaping are dropped.
  expect(await call('props', { ...odd, source: oddAt('<Chip') })).toMatchObject({
    component: { id: 'chip', kind: 'component' },
    props: [
      { name: 'pressed', kind: 'boolean' }, { name: 'label', kind: 'string', value: 'Tag' },
      { name: 'onPick', blocked: 'unsupported' }, { name: 'disabled', optional: true, kind: 'boolean' },
      { name: 'tone', kind: 'enum', options: ['neutral', 'danger'] }, { name: 'dense', kind: 'boolean' },
    ],
  });
  expect(await readFile(join(dir, 'boards/odd.tsx'), 'utf8')).toBe(ODD);

  // Only project component calls carry the marker, and each marker is the anchor and hash the edit accepts.
  const served = attributeSource('boards/odd.tsx', ODD).code;
  expect(served.match(/data-chort-call=\{"([^"]+)"\}/g)).toHaveLength(5);
  expect(served).toContain(`<Chip label="Tag" data-chort-call={"${oddAt('<Chip')}#${digest(ODD)}"} />`);
  expect(served).toMatch(/<ArrowRight \/>/);
  expect(served).toMatch(/<Fragment>/);
});

it('maps a picked element to its own call in live React and keeps preview, interaction and source edits apart', async () => {
  const { file, dir, path, at, hash } = await project();
  await symlink(join(process.cwd(), 'node_modules'), join(dir, 'node_modules'));
  await writeFile(join(dir, 'preview.ts'), [
    "import { createElement } from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';",
    "import * as initial from './boards/home.board';",
    "const root = createRoot(document.getElementById('root')!); let key = 0;",
    'const render = (m: typeof initial) => flushSync(() => root.render(createElement(m.Home, { key: ++key })));',
    "render(initial); import.meta.hot?.accept('./boards/home.board', m => { if (m) render(m as never); });",
  ].join('\n'));
  await writeFile(join(dir, 'preview.html'), '<!doctype html><body><div id="root"></div><script>(' + boardBridge.toString() + ')(location.origin,"board")</script><script type="module" src="/preview.ts"></script>');
  const vite = await createServer({
    root: dir, configFile: false, envFile: false, logLevel: 'silent', cacheDir: join(dir, '.vite'),
    optimizeDeps: { include: ['react', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client'] },
    server: { host: '127.0.0.1', port: 0 },
    plugins: [{
      name: 'chort-preview-test', enforce: 'pre',
      transform(code, id) {
        const source = id.split('?')[0];
        if (source.startsWith(dir + sep) && /\.[jt]sx$/.test(source) && !source.includes('/node_modules/')) return attributeSource(relative(dir, source), code);
      },
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const base = 'http://' + req.headers.host;
          if (!req.url?.startsWith('/code-frame?') && req.url !== '/host') return next();
          res.setHeader('content-type', 'text/html');
          res.end(req.url === '/host'
            ? '<body><script>window.messages=[];addEventListener("message",e=>messages.push(e.data))</script><iframe width="900" height="600" src="/code-frame?file=Props.chort-code&mountId=board&url=' + encodeURIComponent(base + '/preview.html') + '"></iframe>'
            : '<body><script>(' + mountFrame.toString() + ')()</script>');
        });
      },
    }],
  });
  await vite.listen();
  const browser = await launchBrowser();
  try {
    const base = 'http://127.0.0.1:' + (vite.httpServer!.address() as { port: number }).port;
    const page = await browser.newPage();
    await page.goto(base + '/host');
    const frame = await page.waitForFrame(f => f.url().startsWith(base + '/preview.html'));
    await frame.waitForSelector('button');
    type Message = { type: string; call?: { source: string; hash: string; count: number } };
    const post = (message: object) => page.evaluate(m => document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', ...m }, location.origin), message);
    const pick = async (index: number) => {
      await page.evaluate(() => { Reflect.set(window, 'messages', []); });
      await (await frame.$$('button'))[index].click();
      await page.waitForFunction(() => Reflect.get(window, 'messages').some((m: Message) => m.type === 'selection'));
      return (await page.evaluate(() => Reflect.get(window, 'messages').find((m: Message) => m.type === 'selection') as Message)).call;
    };
    const variants = () => frame.$$eval('button', list => list.map(b => (b as HTMLElement).dataset.variant));

    // Two calls with identical props: the second button maps to the second call, not to its sibling.
    const cancel = (await pick(1))!;
    expect(cancel).toEqual({ source: at('<Button variant="primary">Cancel'), hash, count: 1 });
    expect(await pick(0)).toEqual({ source: at('<Button variant="primary">Save'), hash, count: 1 });
    expect(await frame.$eval('button', b => b.hasAttribute('data-chort-call'))).toBe(false);
    await pick(1);

    // Preview: a forced state changes the rendered button and nothing on disk.
    await post({ type: 'state', state: 'disabled' });
    await frame.waitForFunction(() => document.querySelectorAll('button')[1].matches('[disabled][data-chort-state="disabled"]'));
    expect((await call('props', { file, ...cancel })).props[0]).toEqual({ name: 'disabled', optional: true, kind: 'boolean' });
    await post({ type: 'state', state: 'rest' });
    expect(await readFile(path, 'utf8')).toBe(BOARD);

    // Source edit: only the picked call changes, the preview follows and reports the new render for the same selection.
    const edit = await call('prop', { file, ...cancel, name: 'variant', value: 'ghost', instances: cancel.count });
    expect(edit.conflict).toBe(false);
    await frame.waitForFunction(() => (document.querySelectorAll('button')[1] as HTMLElement)?.dataset.variant === 'ghost');
    expect((await variants()).slice(0, 2)).toEqual(['primary', 'ghost']);
    await page.waitForFunction((next: string) => Reflect.get(window, 'messages').some((m: Message) => m.type === 'inspect' && m.call?.hash === next), {}, edit.hash);
    const edited = await readFile(path, 'utf8');

    // Interaction: the running app flips its own state. The file stays as edited and the computed prop stays read-only.
    await post({ type: 'mode', mode: 'interact' });
    await frame.waitForFunction(() => document.documentElement.dataset.chortMode === 'interact');
    await (await frame.$$('button'))[2].click();
    await frame.waitForFunction(() => (document.querySelectorAll('button')[2] as HTMLElement).dataset.variant === 'ghost');
    expect(await readFile(path, 'utf8')).toBe(edited);
    await post({ type: 'mode', mode: 'design' });
    await frame.waitForFunction(() => document.documentElement.dataset.chortMode === 'design');
    const toggle = (await pick(2))!;
    expect(toggle).toMatchObject({ hash: edit.hash, count: 1 });
    expect(await call('prop', { file, ...toggle, name: 'variant', value: 'primary', instances: toggle.count })).toEqual({ conflict: true, reason: 'computed' });

    // A looped call renders two instances, so the renderer's own count refuses it.
    const looped = (await pick(4))!;
    expect(looped.count).toBe(2);
    expect(await call('prop', { file, ...looped, name: 'variant', value: 'primary', instances: looped.count })).toEqual({ conflict: true, reason: 'repeated' });
    expect(await readFile(path, 'utf8')).toBe(edited);

    // Undo restores the bytes and the preview.
    expect(await call('prop', { file, source: cancel.source, hash: edit.hash, revert: edit.revert })).toMatchObject({ conflict: false, hash });
    expect(await readFile(path, 'utf8')).toBe(BOARD);
    await frame.waitForFunction(() => (document.querySelectorAll('button')[1] as HTMLElement)?.dataset.variant === 'primary');
  } finally { await browser.close(); await vite.close(); }
}, 90_000);

it('accepts typed arrays, numbers, strings and explicit resets through the service, rejecting malformed requests', async () => {
  const { file, dir, path, at, hash } = await project();
  const source = at('<Button variant="primary">Save');
  await writeFile(join(dir, 'ui/Button.tsx'), BUTTON.replace('loading?: boolean', 'loading?: boolean; caption?: string; scale?: number; labels?: string[]'));
  const caption = 'A "quoted" caption with {braces}, &amp; and more than sixty characters';
  let current = hash;
  for (const change of [
    { name: 'caption', value: caption }, { name: 'scale', value: -0.075 }, { name: 'labels', value: ['One', 'Two'] },
    { name: 'labels', reset: true }, { name: 'scale', reset: true }, { name: 'caption', reset: true },
  ]) {
    const result = await call('prop', { file, source, hash: current, instances: 1, ...change });
    expect(result.conflict).toBe(false);
    current = result.hash;
    const { props } = await call('props', { file, source, hash: current });
    expect(props.find((p: { name: string }) => p.name === change.name).value).toEqual(change.value);
  }
  expect(current).toBe(hash);
  for (const input of [{ value: [1] }, { value: [{ x: 1 }] }, { value: ['a'], reset: true }, { reset: 'yes' }, {}]) {
    await expect(call('prop', { file, source, hash, name: 'labels', instances: 1, ...input })).rejects.toThrow();
  }
  expect(await readFile(path, 'utf8')).toBe(BOARD);
});
