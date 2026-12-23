import { expect, it } from 'vitest';
import { createServer } from 'vite';
import { createServer as createHttp } from 'node:http';
import { PNG } from 'pngjs';
import { createWorkerManager, fontsMayChange } from '../src/core/worker/bridge.ts';
import { createStore } from '../src/core/doc/store.ts';
import { reviewBoard } from '../src/core/worker/code-board.ts';
import { formatShadcnTokensCss, formatTailwindTokensCss, formatThemeBlocksCss } from '../src/shared/tokens.ts';
import { getJsx } from '../src/shared/jsx.ts';
import type { Doc } from '../src/shared/types.ts';

const themed = (): Doc => ({
  schema: 2, nextId: 5, dividers: {}, comments: {},
  pages: { p1: { id: 'p1', name: 'Main', order: 'a0', background: '#fff' } },
  tokens: { '--background': '#fff', '--color-background': 'var(--background)', '--fill': 'var(--color-background)' },
  tokenMeta: {}, themes: { dark: { '--background': '#000' } },
  nodes: {
    n2: { id: 'n2', parent: 'p1', order: 'a0', type: 'frame', name: 'Card', theme: 'dark', component: true, states: { hover: [['background', 'red']] }, styles: [['width', '160px'], ['height', '120px'], ['background', 'var(--fill)']] },
    n3: { id: 'n3', parent: 'n2', order: 'a0', type: 'frame', name: 'Inner', styles: [['width', '50px'], ['height', '50px'], ['background', 'var(--fill)']] },
    n4: { id: 'n4', parent: 'p1', order: 'a1', type: 'frame', name: 'Overlapping', styles: [['width', '160px'], ['height', '120px'], ['background', 'blue']] },
  },
});

it('mirrors component themes, preserves local choices on copies and restores the main on reset', async () => {
  const store = createStore({ file: 'Theme.chort', doc: themed() });
  const actor = { kind: 'human', id: 'local', name: 'You' } as const;
  const [instance] = (await store.commit(actor, 't', { name: 'insertInstance', args: { component: 'n2', parent: 'p1' } })).created;
  expect(store.snapshot().nodes[instance]).toMatchObject({ source: 'n2', theme: 'dark' });
  await store.commit(actor, 't', { name: 'setTheme', args: { ids: [instance], theme: null } });
  const [copy] = (await store.commit(actor, 't', { name: 'duplicateNodes', args: { ids: [instance] } })).created;
  expect(store.snapshot().nodes[copy].over).toEqual(['@theme']);
  expect(store.snapshot().nodes[copy].theme).toBeUndefined();
  await store.commit(actor, 't', { name: 'resetOverrides', args: { id: instance } });
  expect(store.snapshot().nodes[instance].theme).toBe('dark');
  await store.commit(actor, 't', { name: 'setTheme', args: { ids: ['n2'], theme: null } });
  expect(store.snapshot().nodes[instance].theme).toBeUndefined();
});

it('exports a themed component and its descendants with matching shadcn selectors and aliases', () => {
  const doc = themed();
  const plain = structuredClone(doc);
  delete plain.nodes.n2.theme;
  expect(fontsMayChange(doc, plain, [{ op: 'remove', path: ['nodes', 'n2', 'theme'] }])).toBe(true);
  const tokens = Object.entries(doc.tokens);
  const { css, map } = formatShadcnTokensCss(tokens, doc.tokenMeta, tokens, doc.themes);
  expect(css).toMatch(/\[data-theme="dark"\], \.dark \{[^}]*--fill: var\(--background\)/);
  expect(css).not.toContain('--background: var(--background)');
  // Partial/paginated slices still trace transitive theme aliases through allEntries.
  const slice = tokens.filter(([name]) => name === '--fill');
  expect(formatShadcnTokensCss(slice, doc.tokenMeta, tokens, doc.themes).css).toMatch(/\[data-theme="dark"\], \.dark \{[^}]*--fill: var\(--background\)/);
  expect(formatTailwindTokensCss(slice, doc.tokenMeta, tokens, doc.themes).css).toMatch(/\[data-theme="dark"\] \{[^}]*--fill: var\(--color-background\)/);
  expect(formatThemeBlocksCss(doc.themes, undefined, { entries: tokens, included: new Set(['--fill']) })[0]).toContain('--fill: var(--color-background)');
  for (const id of ['n2', 'n3']) {
    expect(getJsx(doc, id, {})).toContain('"--background": "#000"');
    expect(getJsx(doc, id, {}, { includeTokens: false, tokenMap: map })).toContain('data-theme="dark"');
  }
});

it('renders aliases, crops sheets, isolates boards, restores previews and checks clipped or unavailable content', async () => {
  const vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  const workers = createWorkerManager({ baseUrl: `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}` });
  try {
    const doc = themed();
    const stage = workers.open('visual.chort', doc);
    const pixel = async (theme?: string) => [...PNG.sync.read(Buffer.from((await stage.capture('n2', 'png', 1, { theme })).bytes)).data.slice(0, 3)];
    expect(await pixel()).toEqual([0, 0, 0]);
    expect(await pixel('default')).toEqual([255, 255, 255]);
    expect(await pixel()).toEqual([0, 0, 0]);
    await expect(stage.capture('n3', 'png', 1, { state: 'missing' })).rejects.toThrow(/Unknown state/);
    const sheet = await stage.captureSheet('n2', 'png', 1, [{ label: 'hover', state: 'hover' }], { region: { x: 60, y: 10, width: 30, height: 100 }, maxAspect: 1 });
    expect([sheet.width, sheet.height]).toEqual([94, 122]);
    const image = PNG.sync.read(Buffer.from(sheet.bytes));
    expect([...image.data.slice(4 * (image.width * 75 + 47), 4 * (image.width * 75 + 47) + 3)]).toEqual([255, 0, 0]);

    // A full board can show one child in hover without cropping away the surrounding layout.
    doc.nodes.n2.parent = 'n4';
    await stage.mount(doc);
    const hovered = await stage.capture('n4', 'png', 1, { state: 'hover' });
    const sample = (bytes: Uint8Array) => [...PNG.sync.read(Buffer.from(bytes)).data.slice(4 * 80, 4 * 80 + 3)];
    expect(sample(hovered.bytes)).toEqual([255, 0, 0]);
    expect(sample((await stage.capture('n4','png')).bytes)).toEqual([0, 0, 0]);
    doc.nodes.n8 = { ...doc.nodes.n2, id: 'n8', order:'a1' };
    await stage.mount(doc);
    await expect(stage.capture('n4','png',1,{ state:'hover' })).rejects.toThrow(/stateNodeId.*n2.*n8/);
    expect(sample((await stage.capture('n4','png',1,{state:'hover', stateNodeId:'n2'})).bytes)).toEqual([255,0,0]);
    await expect(stage.capture('n2','png',1,{ state:'hover', stateNodeId:'n8' })).rejects.toThrow(/inside/);
    delete doc.nodes.n8;
    doc.nodes.n2.parent = 'p1';
    await stage.mount(doc);

    const result = await stage.normalize('<img src="file:///private/missing.png" style="width:44px;height:40px">', { parent: 'n4', mode: 'insert-children' });
    expect(result.nodes[0]).toMatchObject({ type: 'image' });
    expect(result.nodes[0].src).toBeUndefined();
    expect(result.warnings.join(' ')).toMatch(/source removed/);
    doc.nodes.n4.styles = [['width', '200px'], ['height', '200px'], ['background', 'white']];
    doc.nodes.n5 = { ...result.nodes[0], id: 'n5', parent: 'n4', order: 'a0' };
    doc.nodes.n6 = { id: 'n6', parent: 'n4', order: 'a1', name: 'Faint', type: 'frame', styles: [['opacity', '0.15']] };
    doc.nodes.n7 = { id: 'n7', parent: 'n6', order: 'a0', name: 'Clipped', type: 'text', text: 'One two three four five six seven', styles: [['width', '90px'], ['height', '20px'], ['font', '16px/20px sans-serif'], ['overflow', 'hidden'], ['color', 'black']] };
    await stage.mount(doc);
    expect(await stage.rect('n5')).toMatchObject({ width: 44, height: 40 });
    expect((await stage.capture('n4', 'png')).missingMedia).toEqual(['n5']);
    const { issues } = await stage.check('n4');
    for (const rule of ['contrast', 'overflow']) expect(issues).toContainEqual(expect.objectContaining({ rule, nodeId: 'n7' }));
    expect(issues).toContainEqual(expect.objectContaining({ rule: 'missing-media', nodeId: 'n5' }));
  } finally { await workers.close(); await vite.close(); }
}, 30000);

it('checks CSS opacity on Code text and its ancestors even through a solid background', async () => {
  const server = createHttp((_, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(`<html data-chort-ready="true"><body style="background:white"><div id="root">
      <p data-chort-src="opaque">Normal</p>
      <p data-chort-src="inverted" style="color:white;background:black;opacity:0.5;font:16px sans-serif">Inverted</p>
      <p data-chort-src="faint" style="opacity:0.15">Faint</p>
      <div style="opacity:0.15"><p data-chort-src="group" style="background:white">Group</p></div>
    </div></body></html>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = new URL(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
    const { findings } = await reviewBoard(url, { width: 320, height: 240 }, []);
    expect(findings.filter(item => item.rule === 'text-contrast').map(item => item.detail)).toEqual(['inverted', 'faint', 'group']);
  } finally { server.close(); }
}, 30000);
