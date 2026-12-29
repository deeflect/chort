import { expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssets } from '../src/core/assets.ts';
import { createExporter } from '../src/core/export.ts';
import { createFonts } from '../src/core/fonts.ts';
import { createWorkerManager } from '../src/core/worker/bridge.ts';
import { createAgents } from '../src/core/agents.ts';
import { createEvents } from '../src/core/events.ts';
import { createFocus } from '../src/core/focus.ts';
import { createTurns } from '../src/core/turns.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createToolRegistry } from '../src/core/tools/registry.ts';

test('design checks and resume show how to read the end of a long board or page note', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chort-notes-'));
  const events = createEvents(), state = createWorkspaceState(root), focus = createFocus();
  await state.load();
  const files = createFiles({ root, events, state });
  const worker = {
    apply: vi.fn(), rollback: vi.fn(), commit: vi.fn(), close: vi.fn(),
    measure: async () => ({}), fontFamilies: async () => [], check: async () => ({ issues: [] }),
  };
  const open = createOpenDocuments({ files, state, events, worker: async () => worker });
  const turns = createTurns({ events, doc: file => open.current(file) });
  const agents = createAgents({ events, state });
  const workers = createWorkerManager({ baseUrl: 'http://localhost' });
  workers.get = vi.fn().mockReturnValue(worker);
  const registry = createToolRegistry({ files, open, focus, turns, agents, workers,
    assets: createAssets({ root }), fonts: createFonts({ root }), exporter: createExporter({ capture: vi.fn() }) });
  const call = async (name: string, args: Record<string, unknown>) =>
    JSON.parse((await registry.call(name, args, 'Codex')).text.split('\n').slice(1).join('\n'));
  try {
    const fileId = 'Poster.chort', pageId = 'p1';
    await call('open_file', { name: 'Poster' });
    const nodeId = (await call('create_artboard', { fileId, name: 'Demo', styles: { width: '390px', height: '844px' } })).created[0].id;
    const prefix = 'a'.repeat(240);
    const board = prefix + ' Escape returns home.', page = prefix + ' Keep a still poster.';
    await call('set_notes', { fileId, notes: [{ id: nodeId, note: board }, { id: pageId, note: page }] });
    focus.select({}, fileId, [nodeId]);
    for (const summary of [await call('check_design', { fileId, nodeId }), await call('get_basic_info', { fileId })]) {
      expect(summary.notes).toHaveLength(2);
      for (const item of summary.notes) {
        expect(item).toMatchObject({ note: prefix, truncated: true });
        const [{ tool, args }] = item.next;
        expect(args.fileId).toBe(fileId);
        const full = await call(tool, args);
        if (item.id === nodeId) expect(full.node.note).toBe(board);
        else expect(full.items[0].note).toBe(page);
      }
    }
    await call('set_notes', { fileId, notes: [{ id: nodeId, note: prefix }] });
    expect((await call('check_design', { fileId, nodeId })).notes[0]).toEqual({ id: nodeId, note: prefix });
  } finally {
    turns.close();
    await open.close();
    await rm(root, { recursive: true, force: true });
  }
});
