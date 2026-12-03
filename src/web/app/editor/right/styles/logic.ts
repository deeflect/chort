// Pure helpers for the Styles inspector: number fields, scrubbing, colours and measured boxes.
import type { Box } from '../../../../../shared/worker.ts';

// A field's text: px dropped, other units kept, at most two decimals.
export function formatNumber(value: string): string {
  if (value.trim() === 'normal') return '0'; // computed gap with none set
  // Shorthands like `0px 40px` format per part.
  return value.trim().split(/\s+/).map(part => {
    const match = /^(-?\d*\.?\d+)(px)?$/.exec(part);
    return match ? String(Math.round(Number(match[1]) * 100) / 100) : part;
  }).join(' ');
}

// Typed text to CSS: a bare number gets `unit`, anything else passes through.
export function parseNumber(text: string, unit = 'px'): string {
  return text.trim().split(/\s+/).map(part => /^-?\d*\.?\d+$/.test(part) ? `${Number(part)}${unit}` : part).join(' ');
}

// Arrow keys and scrubbing change the leading number and keep the unit.
export function step(value: string, delta: number, min?: number): string | null {
  const match = /^(-?\d*\.?\d+)([a-z%]*)$/i.exec(value.trim() || '0');
  if (!match) return null;
  let next = Math.round((Number(match[1]) + delta) * 100) / 100;
  if (min !== undefined) next = Math.max(min, next);
  return `${next}${match[2] || 'px'}`;
}

// Scrub: one unit per 2px of pointer travel, ten with Shift.
export const scrubDelta = (dx: number, shift: boolean) => Math.trunc(dx / 2) * (shift ? 10 : 1);

export type Rgba = { hex: string; alpha: number };

// #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba() to an uppercase #RRGGBB plus alpha 0..1.
export function parseColor(value: string): Rgba | null {
  const text = value.trim();
  let hex = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text)?.[1];
  if (hex) {
    if (hex.length <= 4) hex = [...hex].map(c => c + c).join('');
    return { hex: `#${hex.slice(0, 6).toUpperCase()}`, alpha: hex.length === 8 ? Math.round(parseInt(hex.slice(6), 16) / 255 * 100) / 100 : 1 };
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(text);
  if (!rgb) return null;
  const channel = (n: string) => Math.min(255, Number(n)).toString(16).padStart(2, '0').toUpperCase();
  const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]) / (rgb[5] ? 100 : 1);
  return { hex: `#${channel(rgb[1])}${channel(rgb[2])}${channel(rgb[3])}`, alpha: Math.round(alpha * 100) / 100 };
}

// Back to CSS: #RRGGBB when opaque, #RRGGBBAA otherwise.
export function formatColor({ hex, alpha }: Rgba): string {
  if (alpha >= 1) return hex;
  return hex + Math.round(Math.max(0, alpha) * 255).toString(16).padStart(2, '0').toUpperCase();
}

export const formatPercent = (alpha: number) => `${Math.round(alpha * 100)}%`;

// Typed "50" or "50%" to 0..1, clamped; null when unreadable.
export function parsePercent(text: string): number | null {
  const match = /^(\d*\.?\d+)\s*%?$/.exec(text.trim());
  return match ? Math.min(1, Math.max(0, Number(match[1]) / 100)) : null;
}

// Screen rect to canvas px. Only differences between boxes matter, so the viewport origin cancels out.
export function toBox(rect: { left: number; top: number; width: number; height: number }, zoom: number): Box {
  return { x: rect.left / zoom, y: rect.top / zoom, width: rect.width / zoom, height: rect.height / zoom };
}
