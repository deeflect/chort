import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import type { EditScope, ImpactBaseline, ImpactReport, ImpactShot, LocalPackage, Manifest, Steps } from '../../shared/code.ts';
import { projectRevision } from './check.ts';
import { privateDir } from './comments.ts';
import { diffBoardPng, type Region } from './drift.ts';
import { fileConsumers, importGraph } from './graph.ts';
import { localFile } from './manifest.ts';

const MAX_SHOTS = 48, MAX_CROPS = 12, CROP_WIDTH = 480, CROP_HEIGHT = 360, PAD = 24;
type Shot = { boardId: string; width: number; height: number; state?: string };
type Saved = ImpactBaseline & { shots: Shot[] };
export type CompareDeps = {
  dir: string; root: string; packages: LocalPackage[]; manifest: Manifest; rev: string;
  map: <T, R>(items: T[], fn: (item: T) => Promise<R>) => Promise<R[]>;
  capture: (shot: Shot & { steps: Steps }) => Promise<Uint8Array>;
};

// Same matrix as a final check: default plus every declared state at every declared size.
function planShots(manifest: Manifest, boardIds: string[]) {
  const all = manifest.boards.filter(b => boardIds.includes(b.id)).flatMap(b =>
    [undefined, ...Object.keys(b.states ?? {})].flatMap(state =>
      b.viewports.map((v): Shot => ({ boardId: b.id, width: v.width, height: v.height, ...(state !== undefined && { state }) }))));
  return { shots: all.slice(0, MAX_SHOTS), skipped: Math.max(0, all.length - MAX_SHOTS) };
}

const meta = ({ source, rev, at, replays, skipped }: Saved): ImpactBaseline => ({ source, rev, at, replays, skipped });
const readSaved = (dir: string) => readFile(join(dir, '.cache', 'impact', 'baseline.json'), 'utf8').then(raw => JSON.parse(raw) as Saved, () => null);

export async function editScope(dir: string, root: string, manifest: Manifest, source: string, graph?: Awaited<ReturnType<typeof importGraph>>): Promise<EditScope> {
  await localFile(root, source);
  const found = await fileConsumers(root, manifest, source, graph);
  const item = (['element', 'component'] as const).flatMap(kind =>
    (manifest.system?.[`${kind}s`] ?? []).filter(i => (i.source ?? i.module) === source).map(i => ({ id: i.id, kind, name: i.name })))[0];
  const boards = found?.boards ?? [], plan = planShots(manifest, boards), saved = await readSaved(dir);
  return {
    source, ...(item && { item }), boards,
    uncovered: found?.uncovered.slice(0, 20) ?? [],
    coverage: !found ? 'unknown' : found.uncovered.length ? 'partial' : 'known',
    replays: plan.shots.length, skipped: plan.skipped,
    ...(saved && { baseline: meta(saved) }),
  };
}

export function crop(png: Uint8Array, region: Region, firstChangedX = region.x) {
  const src = PNG.sync.read(Buffer.from(png));
  // Widely separated changes can leave the upper left of their bounding box empty.
  const x = Math.max(0, region.x - PAD, firstChangedX + PAD - CROP_WIDTH), y = Math.max(0, region.y - PAD);
  const out = new PNG({
    width: Math.min(CROP_WIDTH, region.x + region.width + PAD - x),
    height: Math.min(CROP_HEIGHT, region.y + region.height + PAD - y),
  });
  // The other render may be shorter; whatever it lacks stays transparent.
  const width = Math.min(out.width, src.width - x), height = Math.min(out.height, src.height - y);
  if (width > 0 && height > 0) PNG.bitblt(src, out, x, y, width, height, 0, 0);
  return 'data:image/png;base64,' + PNG.sync.write(out).toString('base64');
}

export async function captureBaseline(deps: CompareDeps, source: string): Promise<ImpactBaseline> {
  const { dir, root, packages, manifest, rev } = deps;
  await localFile(root, source);
  const { shots, skipped } = planShots(manifest, (await fileConsumers(root, manifest, source))?.boards ?? []);
  if (!shots.length) throw Error('No board renders this file, so there is nothing to compare.');
  const out = join(await privateDir(dir, '.cache'), 'impact');
  await rm(out, { recursive: true, force: true });
  await mkdir(out);
  await deps.map(shots.map((shot, i) => ({ shot, i })), async ({ shot, i }) => {
    const board = manifest.boards.find(b => b.id === shot.boardId)!;
    await writeFile(join(out, i + '.png'), await deps.capture({ ...shot, steps: shot.state === undefined ? [] : board.states![shot.state] }));
  });
  // baseline.json lands last: renders from a project that moved underneath are never used.
  if (await projectRevision(root, packages) !== rev) throw Error('Project changed during the baseline. Capture it again.');
  const saved: Saved = { source, rev, at: new Date().toISOString(), replays: shots.length, skipped, shots };
  await writeFile(join(out, 'baseline.json'), JSON.stringify(saved));
  return meta(saved);
}

export async function compareBaseline(deps: CompareDeps, source?: string): Promise<{ baseline: ImpactBaseline; report: ImpactReport }> {
  const { dir, root, packages, manifest, rev } = deps, saved = await readSaved(dir);
  if (!saved) throw Error('Capture a baseline before comparing.');
  if (source !== undefined && saved.source !== source) throw Error(`Saved baseline is for ${saved.source}, not ${source}`);
  let crops = 0;
  const shots = await deps.map(saved.shots.map((shot, i) => ({ shot, i })), async ({ shot, i }): Promise<ImpactShot> => {
    const row = { boardId: shot.boardId, viewport: { width: shot.width, height: shot.height }, ...(shot.state !== undefined && { state: shot.state }) };
    try {
      const board = manifest.boards.find(b => b.id === shot.boardId);
      if (!board) throw Error('Board was removed');
      if (shot.state !== undefined && !Object.hasOwn(board.states ?? {}, shot.state)) throw Error('State is no longer declared');
      const before = await readFile(join(dir, '.cache', 'impact', i + '.png'));
      const after = await deps.capture({ ...shot, steps: shot.state === undefined ? [] : board.states![shot.state] });
      if (before.equals(after)) return { ...row, diffPct: 0, diffPixels: 0 };
      const { diffPct, diffPixels, worstRegion, firstChangedX } = diffBoardPng(before, after);
      if (!worstRegion) return { ...row, diffPct, diffPixels };
      return { ...row, diffPct, diffPixels, region: worstRegion, ...(crops++ < MAX_CROPS && { before: crop(before, worstRegion, firstChangedX), after: crop(after, worstRegion, firstChangedX) }) };
    } catch (e) { return { ...row, diffPct: 0, diffPixels: 0, error: (e as Error).message }; }
  });
  if (await projectRevision(root, packages) !== rev) throw Error('Project changed during the comparison. Run it again.');
  return { baseline: meta(saved), report: { rev, shots } };
}
