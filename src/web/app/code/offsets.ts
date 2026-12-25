import type { BoardOffset } from './model.ts';

export function loadOffsets(file: string): Record<string, BoardOffset> {
  try {
    const raw = JSON.parse(localStorage.getItem('chort.code.offsets:' + file) ?? 'null');
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, BoardOffset> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v === 'object' && Number.isFinite((v as BoardOffset).x) && Number.isFinite((v as BoardOffset).y)) {
        out[k] = { x: (v as BoardOffset).x, y: (v as BoardOffset).y };
      }
    }
    return out;
  } catch {
    return {};
  }
}
