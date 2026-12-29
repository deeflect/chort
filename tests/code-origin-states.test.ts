import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { updateOrigin, type PromoteDeps } from '../src/core/code/promote.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { validate } from '../src/core/doc/validate.ts';
import type { Style } from '../src/shared/types.ts';

async function fixture(states: Record<string, Style[]> = { pressed: [['transform', 'scale(0.97)']] }) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'chort-origin-')));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const docPath = join(dir, 'chort.json'), source = 'Draft.chort';
  const args = { file: 'App.chort-code', id: 'home' };
  const doc = emptyDoc();
  doc.nextId = 5;
  doc.pages.p1 = { id: 'p1', name: 'Home', order: 'a', background: '#fff', note: 'Keep short' };
  doc.pages.p2 = { id: 'p2', name: 'System', order: 'b', background: '#fff', note: '150ms' };
  doc.nodes.n3 = { id: 'n3', parent: 'p1', name: 'Hero', order: 'a', type: 'frame', styles: [] };
  doc.nodes.n4 = { id: 'n4', parent: 'n3', name: 'Button', order: 'a', type: 'frame', component: true,
    styles: [['transition', 'transform 150ms']], states };
  await writeFile(docPath, JSON.stringify({ version: 1, boards: [{
    id: args.id, name: 'Hero', module: 'src/pages/home.astro', export: 'default',
    viewports: [{ width: 960, height: 640 }], origin: { file: source, nodeId: 'n3', rev: 1 },
  }] }));
  const store = { rev: 1, snapshot: () => { validate(doc); return doc; } };
  const deps = {
    files: { located: async () => ({ dir, docPath }), resolveFileId: async () => source, path: () => dir },
    open: { get: async () => ({ store }) },
  } as unknown as PromoteDeps;
  const { origin } = await updateOrigin(deps, { ...args, action: 'refresh' });
  const path = join(dir, '.chort-port', origin!.portId!, 'nodes.jsx');
  store.rev++;
  return { doc, path, diff: () => updateOrigin(deps, { ...args, action: 'diff' }) };
}

it('reviews changed, added and removed state styles and page notes against one frozen reference', async () => {
  const { doc, path, diff } = await fixture();
  const baseline = await readFile(path, 'utf8');
  expect(await diff()).toMatchObject({ total: 0, changes: [] });
  expect((await diff()).warnings).toBeUndefined();
  const button = doc.nodes.n4;
  button.states = { pressed: [['transform', 'scale(0.90)']], hover: [['opacity', '0.8']] };
  doc.pages.p2.note = '250ms';
  delete doc.pages.p1.note;
  expect(await diff()).toMatchObject({ total: 4, changes: expect.arrayContaining([
    expect.objectContaining({ nodeId: 'n4', prop: 'state pressed', from: 'transform: scale(0.97);', to: 'transform: scale(0.90);' }),
    expect.objectContaining({ nodeId: 'n4', prop: 'state hover', from: '', to: 'opacity: 0.8;' }),
    expect.objectContaining({ nodeId: 'n3', prop: 'System note', from: '150ms', to: '250ms' }),
    expect.objectContaining({ nodeId: 'n3', prop: 'page note', from: 'Keep short', to: '' }),
  ]) });
  delete button.states;
  doc.pages.p1.note = 'Keep short';
  delete doc.pages.p2.note;
  expect(await diff()).toMatchObject({ total: 2, changes: [
    { prop: 'System note', from: '150ms', to: '' },
    { prop: 'state pressed', from: 'transform: scale(0.97);', to: '' },
  ] });
  expect(await readFile(path, 'utf8')).toBe(baseline);
});

it('warns about old snapshots without inventing edits or hiding base styles and layer notes', async () => {
  const { doc, path, diff } = await fixture();
  await writeFile(path, [
    '<div data-node-id="n3" data-layer={{"type":"frame","parent":"p1","order":"a"}} data-name="Hero" style={{}} />',
    '<div data-node-id="n4" data-layer={{"type":"frame","parent":"n3","order":"a","component":"true"}} data-name="Button" style={{"transition":"transform 150ms"}} />',
  ].join('\n'));
  expect(await diff()).toMatchObject({ total: 0, changes: [], warnings: [expect.stringMatching(/state.*note/i)] });
  doc.nodes.n4.styles = [['transition', 'transform 250ms']];
  doc.nodes.n4.note = 'Tap';
  expect(await diff()).toMatchObject({ total: 2, changes: [
    { prop: 'transition', from: 'transform 150ms', to: 'transform 250ms' },
    { prop: 'note', from: '', to: 'Tap' },
  ] });
});

it('keeps the cascade within each state but ignores the order of state names', async () => {
  const pressed: Style[] = [['margin', '0'], ['margin-left', '24px']];
  const hover: Style[] = [['color', 'red !important'], ['color', 'blue']];
  const { doc, diff } = await fixture({ pressed, hover });
  doc.nodes.n4.states = { hover, pressed };
  expect(await diff()).toMatchObject({ total: 0, changes: [] });
  doc.nodes.n4.states = { hover: hover.slice(1), pressed: [...pressed].reverse() };
  expect(await diff()).toMatchObject({ total: 2, changes: [
    { prop: 'state pressed', from: 'margin: 0; margin-left: 24px;', to: 'margin-left: 24px; margin: 0;' },
    { prop: 'state hover', from: 'color: red !important; color: blue;', to: 'color: blue;' },
  ] });
});
