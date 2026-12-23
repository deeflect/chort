import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createFocus } from '../src/core/focus.ts';
import { createTurns } from '../src/core/turns.ts';
import { createAgents } from '../src/core/agents.ts';
import { createToolRegistry } from '../src/core/tools/registry.ts';
import { createAssets } from '../src/core/assets.ts';
import { createExporter } from '../src/core/export.ts';
import type { Normalized } from '../src/shared/worker.ts';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
// A trimmed copy of the tools.test.ts harness: real registry and open documents, a stubbed worker.
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'chort-audit-replace-')); roots.push(root);
  const events = createEvents();
  const state = createWorkspaceState(root); await state.load();
  const files = createFiles({ root, events, state });
  const stage = {
    apply: vi.fn(async () => {}), rollback: vi.fn(async () => {}), commit: vi.fn(),
    normalize: vi.fn(async (): Promise<Normalized> => ({ nodes: [], ignoredStyles: {}, warnings: [] })),
    sanitizeMarkup: vi.fn(async (markup: { text?: string; svg?: string }) => markup),
    measure: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { x: 0, y: 0, width: 200, height: 50 }]))),
    fontFamilies: vi.fn(async () => ['Inter']), check: vi.fn(async () => ({ issues: [] })), rect: vi.fn(async () => ({ x: 0, y: 0, width: 200, height: 50 })),
    close: vi.fn(async () => {}),
  };
  const open = createOpenDocuments({ files, state, events, worker: async () => stage as any });
  const turns = createTurns({ events, doc: file => open.current(file) });
  const registry = createToolRegistry({ files, open, focus: createFocus(), turns, agents: createAgents({ events, state }), workers: { get: () => stage, snapshot: vi.fn() } as any, assets: createAssets({ root }), fonts: { info: async (family: string) => ({ family, source: 'catalogue', weights: [400], styles: ['normal'], files: [] }) } as any, exporter: createExporter({ capture: async () => ({ bytes: Uint8Array.from([1, 2]), mime: 'image/png' }) }) });
  return { open, turns, registry, stage };
}
const body = (text: string) => JSON.parse(text.split('\n').slice(1).join('\n'));

test('write_html replace keeps a retained child\'s component, note, lock, guides and its instance link (#4)', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'Comp' }, 'Codex');
  const file = 'Comp.chort', entry = await h.open.get(file);
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  const board = (await h.registry.call('create_artboard', { fileId: file, styles: { width: '400px', height: '200px' } }, 'Codex'));
  const a = body(board.text).created[0].id;
  const b = body((await h.registry.call('create_artboard', { fileId: file, styles: { width: '400px', height: '200px' } }, 'Codex')).text).created[0].id;
  // Guides are set on boards only and kept when the board is nested, so Card starts as a board and moves into A.
  const made = await entry.store.commit(human, 'h1', { name: 'insertNodes', args: { parent: entry.store.snapshot().nodes[a].parent, nodes: [{ type: 'frame', name: 'Card', styles: [['padding', '8px']], children: [{ type: 'text', name: 'Label', styles: [], text: 'Old' }] }] } });
  const [card, label] = made.created;
  await entry.store.commit(human, 'h2', { name: 'setGuides', args: { id: card, guides: [{ axis: 'x', at: 4 }] } });
  await entry.store.commit(human, 'h3', { name: 'moveNodes', args: { ids: [card], parent: a } });
  await h.registry.call('create_component', { fileId: file, nodeId: card }, 'Codex');
  const instance = body((await h.registry.call('create_instance', { fileId: file, componentId: card, parentId: b }, 'Codex')).text).instance;
  await h.registry.call('set_notes', { fileId: file, notes: [{ id: card, note: 'Keep me' }] }, 'Codex');
  await entry.store.commit(human, 'h4', { name: 'lockNodes', args: { ids: [card], locked: true } });
  await h.registry.call('get_node_info', { fileId: file, nodeIds: [card, label] }, 'Codex');
  h.stage.normalize.mockImplementationOnce(async () => ({ nodes: [{ id: card, type: 'frame' as const, name: 'Card', styles: [['padding', '12px']] as [string, string][], children: [{ id: label, type: 'text' as const, name: 'Label', styles: [], text: 'New' }] }], ignoredStyles: {}, warnings: [] }));
  await h.registry.call('write_html', { fileId: file, targetNodeId: a, mode: 'replace', html: `<div id="${card}"><span id="${label}">New</span></div>` }, 'Codex');
  const doc = entry.store.snapshot();
  expect(doc.nodes[card]).toMatchObject({ component: true, note: 'Keep me', locked: true, guides: [{ axis: 'x', at: 4 }], styles: [['padding', '12px']] });
  expect(doc.nodes[label].text).toBe('New');
  expect(doc.nodes[instance].source).toBe(card);
  expect(doc.nodes[instance].styles).toContainEqual(['padding', '12px']);
  const copy = Object.values(doc.nodes).find(node => node.parent === instance)!;
  expect(copy).toMatchObject({ source: label, text: 'New' });
  h.turns.close(); await h.open.close();
});
