import { PNG } from 'pngjs';
import { pixelDiffPng } from '../doc/diff.ts';

export type Region = { x: number; y: number; width: number; height: number };

// Compares a rendered board against its Canvas reference; worstRegion bounds every differing pixel.
export function diffBoardPng(referencePng: Uint8Array, actualPng: Uint8Array): { diffPct: number; diffPixels: number; worstRegion?: Region } {
  const { diffPixels, diffPct, diffPng } = pixelDiffPng(referencePng, actualPng, { threshold: 0.15, includeAA: false });
  const rounded = Math.round(diffPct * 10) / 10;
  if (!diffPixels) return { diffPct: rounded, diffPixels };
  // pixelmatch paints differing pixels pure red; unchanged pixels are grey (r=g=b) and anti-aliasing is yellow.
  const { data, width, height } = PNG.sync.read(Buffer.from(diffPng));
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (data[i] !== 255 || data[i + 1] !== 0 || data[i + 2] !== 0) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { diffPct: rounded, diffPixels, ...(maxX >= 0 && { worstRegion: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } }) };
}
