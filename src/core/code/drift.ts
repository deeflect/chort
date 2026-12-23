import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { DRIFT_THRESHOLD_PCT, type Origin, type ReviewResult } from '../../shared/code.ts';
import { id } from './manifest.ts';
import { PNG } from 'pngjs';
import { pixelDiffPng } from '../doc/diff.ts';

export type Region = { x: number; y: number; width: number; height: number };

// Compares a rendered board against its Canvas reference; worstRegion bounds every differing pixel.
export function diffBoardPng(referencePng: Uint8Array, actualPng: Uint8Array): { diffPct: number; diffPixels: number; worstRegion?: Region; firstChangedX?: number } {
  const { diffPixels, diffPct, diffPng } = pixelDiffPng(referencePng, actualPng, { threshold: 0.15, includeAA: false });
  const rounded = Math.round(diffPct * 10) / 10;
  if (!diffPixels) return { diffPct: rounded, diffPixels };
  // pixelmatch paints differing pixels pure red; unchanged pixels are grey (r=g=b) and anti-aliasing is yellow.
  const { data, width, height } = PNG.sync.read(Buffer.from(diffPng));
  let firstChangedX: number | undefined;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (data[i] !== 255 || data[i + 1] !== 0 || data[i + 2] !== 0) continue;
    firstChangedX ??= x;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { diffPct: rounded, diffPixels, ...(maxX >= 0 && { firstChangedX, worstRegion: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } }) };
}

// Use the frozen image's actual dimensions even if the app has since changed its viewports.
export async function readPortReference(dir: string, origin: Origin) {
  if (!origin.portId) throw Error('missing port id');
  const path = join(dir, '.chort-port', id.parse(origin.portId), 'screenshot.png');
  if (await realpath(path).catch(() => null) !== path) throw Error('missing screenshot.png');
  const bytes = await readFile(path);
  if (bytes.length < 24 || bytes.toString('ascii', 1, 4) !== 'PNG') throw Error('invalid screenshot.png');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width > 3840 || height > 8000) throw Error('unsupported reference dimensions');
  return { bytes, width, height };
}

export const driftFingerprint = (reference: Buffer, actual: Uint8Array) =>
  createHash('sha256').update(reference).update(actual).digest('hex');

export function comparePort(result: ReviewResult, origin: Origin, reference: Buffer, actual: Uint8Array) {
  const { diffPct, worstRegion } = diffBoardPng(reference, actual);
  const fingerprint = driftFingerprint(reference, actual);
  const accepted = origin.acceptedDrift?.fingerprint === fingerprint ? origin.acceptedDrift.reason : undefined;
  result.portDrift = { diffPct, worstRegion, fingerprint, accepted };
  const region = worstRegion ? ` (region ${worstRegion.x},${worstRegion.y} ${worstRegion.width}x${worstRegion.height})` : '';
  result.findings.push({ rule: 'port-drift', detail: `${worstRegion && !diffPct ? '<0.1' : diffPct}% pixels differ from Canvas reference${region}${accepted ? ' · Accepted — ' + accepted : ''}`, heuristic: diffPct < DRIFT_THRESHOLD_PCT || !!accepted });
}
