import type { Shader } from './types.ts';

// Pure shader helpers (no DOM): shared by validation, the renderer, the importer and JSX out.
export const SHADER_KINDS = ['mesh', 'grain', 'waves', 'dots'] as const;
export const SHADER_HEX = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
export const SHADER_DEFAULT: Shader = { kind: 'mesh', colors: ['#5B8CFF', '#FF7A59', '#FFD166'], speed: 0.5, scale: 1 };
export const SPEED = [0, 2] as const, SCALE = [0.25, 4] as const;

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const within = (n: unknown, [lo, hi]: readonly [number, number]) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;

// Strict check: the exact shape and ranges, nothing extra.
export function isShader(value: unknown): value is Shader {
  return record(value) && Object.keys(value).every(key => ['kind', 'colors', 'speed', 'scale'].includes(key))
    && SHADER_KINDS.includes(value.kind as Shader['kind'])
    && Array.isArray(value.colors) && value.colors.length >= 2 && value.colors.length <= 4 && value.colors.every(color => typeof color === 'string' && SHADER_HEX.test(color))
    && within(value.speed, SPEED) && within(value.scale, SCALE);
}

const clamp = (n: unknown, [lo, hi]: readonly [number, number], fallback: number) => typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;

// Renderer-side defence: whatever arrives becomes a drawable shader.
export function clampShader(value: Partial<Shader> | undefined): Shader {
  const kind = SHADER_KINDS.includes(value?.kind as Shader['kind']) ? value!.kind! : 'mesh';
  const colors = (Array.isArray(value?.colors) ? value!.colors : []).filter(color => typeof color === 'string' && SHADER_HEX.test(color)).slice(0, 4);
  while (colors.length < 2) colors.push(colors[0] ?? '#000000');
  return { kind, colors, speed: clamp(value?.speed, SPEED, 0), scale: clamp(value?.scale, SCALE, 1) };
}

const toLinear = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

// '#RRGGBB[AA]' to linear-light [r, g, b, a]; invalid input reads as opaque black.
export function hexToLinear(hex: string): [number, number, number, number] {
  if (!SHADER_HEX.test(hex)) return [0, 0, 0, 1];
  const byte = (at: number) => parseInt(hex.slice(at, at + 2), 16) / 255;
  return [toLinear(byte(1)), toLinear(byte(3)), toLinear(byte(5)), hex.length === 9 ? byte(7) : 1];
}

// Canvas backing pixels: CSS size × dpr, long edge capped (editor) and never below 1.
export function backingSize(width: number, height: number, dpr: number, cap = Infinity): [number, number] {
  const w = Math.max(0, width) * Math.max(dpr, 0.1), h = Math.max(0, height) * Math.max(dpr, 0.1);
  const k = Math.min(1, cap / Math.max(w, h, 1));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

export const serializeShader = (shader: Shader): string => { const s = clampShader(shader); return JSON.stringify({ kind: s.kind, colors: s.colors, speed: s.speed, scale: s.scale }); };

export function parseShader(text: string): Shader | null {
  try { const value: unknown = JSON.parse(text); return isShader(value) ? { kind: value.kind, colors: [...value.colors], speed: value.speed, scale: value.scale } : null; }
  catch { return null; }
}

export const shaderFallback = (shader: Shader) => `linear-gradient(135deg, ${clampShader(shader).colors.join(', ')})`;
