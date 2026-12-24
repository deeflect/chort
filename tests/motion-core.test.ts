import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApi } from '../src/core/api.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { applyOperation } from '../src/core/doc/ops.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { encodeVideo } from '../src/core/export.ts';
import { boardMotionLengths, motionLabel, motionLength } from '../src/shared/motion.ts';
import { defaultLayer } from '../src/shared/shader.ts';
import type { Actor, Doc, Motion, Node } from '../src/shared/types.ts';

const human: Actor = { kind: 'human', id: 'h', name: 'H' };
const move = (effect: Motion['effect'], more: Partial<Motion> = {}): Motion => ({ effect, start: 1, duration: 2, ease: 'linear', ...more });
const twist = move('control', { control: 'twist', from: 0 });
const dirs: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

function boards(): { doc: Doc; ids: string[] } {
  const doc = emptyDoc();
  doc.pages.p1 = { id: 'p1', name: 'Page', order: 'a', background: '#ffffff' };
  const { created } = applyOperation(doc, parseOperation('insertNodes', { parent: 'p1', nodes: [
    { type: 'frame', name: 'One', styles: [], motion: [move('fade')], children: [{ type: 'text', name: 'Title', styles: [], text: 'Hi', motion: [move('rise', { duration: 1.2 }), move('fade', { start: 3, duration: 1.255 })] }] },
    { type: 'frame', name: 'Two', styles: [], motion: [twist] },
    { type: 'frame', name: 'Three', styles: [], shader: defaultLayer('glass-ribbon'), motion: [twist] },
    { type: 'frame', name: 'Four', styles: [] },
  ] }, human));
  return { doc, ids: created.filter(id => doc.nodes[id].parent === 'p1') };
}

describe('motion helpers', () => {
  it('measures every board in one pass like motionLength does', () => {
    const { doc, ids } = boards(), lengths = boardMotionLengths(doc);
    expect(ids.map(id => lengths.get(id) ?? 0)).toEqual(ids.map(id => motionLength(doc, id)));
    expect(ids.map(id => motionLength(doc, id))).toEqual([4.26, 0, 3, 0]);
  });

  it('labels controls named like object built-ins', () => {
    for (const name of ['constructor', '__proto__', 'toString']) {
      const control = move('control', { control: name, from: 0 });
      const node = { shader: { ...defaultLayer('custom'), controls: [{ name, label: 'Mine', type: 'float', min: 0, max: 1, default: 0 }] } } as unknown as Node;
      expect(motionLabel(node, control)).toBe('Mine');
      expect(motionLabel({} as Node, control)).toBe(name);
    }
    expect(motionLabel({} as Node, twist)).toBe('Twist in');
  });
});

describe('motion operations', () => {
  it('refuses at the boundary what the document would refuse', () => {
    const set = (motion: unknown) => () => parseOperation('setMotion', { ids: ['n1'], motion }, human);
    expect(set([twist, move('fade', { start: 58.8, duration: 1.2 })])).not.toThrow();
    expect(set([move('fade', { start: 59, duration: 5 })])).toThrow(/must end within 60 seconds/);
    for (const bad of [move('control'), move('control', { control: 'twist' }), move('control', { from: 0 }), move('fade', { control: 'twist' }), move('fade', { from: 0 })]) expect(set([bad])).toThrow(/needs both/);
    const insert = (type: string, motion: Motion) => () => parseOperation('insertNodes', { parent: 'p1', nodes: [{ type: 'frame', name: 'Board', styles: [], children: [{ type, name: 'Layer', styles: [], motion: [motion] }] }] }, human);
    expect(insert('svg', move('draw'))).not.toThrow();
    expect(insert('text', move('draw'))).toThrow(/does not work on this node type/);
    expect(insert('text', twist)).toThrow(/does not work on this node type/);
  });
});

describe('HTTP export', () => {
  it('lasts as long as the motion unless seconds are given', async () => {
    const { doc, ids } = boards();
    const render = vi.fn(async (..._args: unknown[]) => ({ bytes: Uint8Array.from([1]), mime: 'video/mp4' }));
    const api = createApi({ root: '/', port: 0, files: { resolveFileId: async (file: string) => file }, open: { get: async () => ({ store: { snapshot: () => doc } }) }, exporter: { render } } as unknown as Parameters<typeof createApi>[0]);
    const seconds = async (args: Record<string, unknown>) => { await api('export', { file: 'a.chort', nodeId: ids[0], format: 'mp4', ...args }); return render.mock.calls.at(-1)![4]; };
    expect(await seconds({})).toBe(5);
    expect(await seconds({ nodeId: ids[2] })).toBe(3);
    expect(await seconds({ nodeId: ids[2], format: 'webm', seconds: 8 })).toBe(8);
    expect(await seconds({ nodeId: ids[3] })).toBe(5);
  });
});

describe.skipIf(process.platform === 'win32')('a stalled ffmpeg', () => {
  // Never reads its input and never exits.
  async function hanging() {
    const dir = await mkdtemp(join(tmpdir(), 'chort-stall-')); dirs.push(dir);
    const path = join(dir, 'ffmpeg'), pid = join(dir, 'pid');
    await writeFile(path, `#!/bin/sh\necho $$ > '${pid}'\nexec sleep 60\n`, { mode: 0o755 });
    vi.stubEnv('TMPDIR', dir);
    return { path, dir, pid: async () => Number(await readFile(pid, 'utf8')) };
  }

  it.each([['while it takes frames', 4_000_000], ['while it finishes the file', 10]])('is killed %s and leaves nothing behind', async (_when, size) => {
    const fake = await hanging();
    await expect(encodeVideo('mp4', async write => { await write(new Uint8Array(size)); }, async () => fake.path, 1_000)).rejects.toThrow('ffmpeg stopped responding for 1 seconds');
    const pid = await fake.pid();
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
    expect((await readdir(fake.dir)).filter(name => name.startsWith('chort-video-'))).toEqual([]);
  });
});
