import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

// Ratchets for chort's UI system: each number may only go down. After a cleanup lowers a count, lower its constant to the new count.
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);
const app = files('src/web/app');
const css = app.filter(file => file.endsWith('.css') && !file.endsWith('tokens.css'));
const tsx = app.filter(file => file.endsWith('.tsx'));
const count = (list: string[], pattern: RegExp, skip: (line: string) => boolean = () => false) =>
  list.reduce((sum, file) => sum + readFileSync(file, 'utf8').split('\n').filter(line => !skip(line)).reduce((n, line) => n + (line.match(pattern)?.length ?? 0), 0), 0);

// Lower by moving a value to a token in tokens.css (or giving the line a /* reason */ comment when it is a one-off).
const HARD_CODED_VALUES = 41;
// Lower by moving a raw element into a shared control in src/web/app/ui/. Canvas handles (Canvas.tsx, Pins.tsx) are exempt.
const RAW_CONTROLS = 47; // +1 token swatch (picker trigger)
// Lower by letting the global :focus-visible ring show; keep only commented exceptions (wrappers that ring through :focus-within, focus containers).
const OUTLINE_NONE = 9;
// Desktop convention: arrow cursor by default; only resize/grab/crosshair where interactive geometry needs it.
const CURSOR_POINTER = 1;
// Motion timings come from --duration-* tokens in tokens.css (except commented or spinner literals).
const HARD_CODED_DURATIONS = 1;
// Components over 400 LOC are split on the next touch.
const OVERSIZED_TSX_FILES = 3;

describe('ui system', () => {
  it('does not add hard-coded colours or sizes to component css', () => {
    expect(count(css, /#[0-9a-fA-F]{3,8}\b|(?<![\w.-])\d*\.?\d+px\b/g, line => line.includes('/*'))).toBeLessThanOrEqual(HARD_CODED_VALUES);
  });
  it('does not add raw buttons or inputs outside the shared controls', () => {
    const outside = tsx.filter(path => { const file = path.split(sep).join('/'); return !file.includes('/ui/') && !/\/(Canvas|Pins)\.tsx$/.test(file); });
    expect(count(outside, /<(button|input)\b/g)).toBeLessThanOrEqual(RAW_CONTROLS);
  });
  it('does not add outline: none outside tokens.css', () => {
    expect(count(css, /outline:\s*none/g)).toBeLessThanOrEqual(OUTLINE_NONE);
  });
  it('stacks only through the z-index tokens', () => {
    expect(count(css, /z-index:\s*-?\d/g) + count(tsx, /zIndex:\s*-?\d/g)).toBe(0);
  });
  it('never transitions all', () => {
    expect(count([...css, 'src/web/app/tokens.css'], /transition(-property)?:\s*all\b/g) + count(tsx, /transition:\s*['"]all\b/g)).toBe(0);
  });
  it('keeps font weights at 500 or below in component css', () => {
    expect(count(css, /font-weight:\s*(?:[6-9]\d\d|bold)\b/g)).toBe(0);
  });
  it('does not add pointer cursors in component css', () => {
    expect(count(css, /cursor:\s*pointer\b/g)).toBeLessThanOrEqual(CURSOR_POINTER);
  });
  it('does not add hard-coded transition or animation durations outside tokens.css', () => {
    expect(count(css, /(?:transition|animation)[^;]*\b\d+(?:\.\d+)?m?s\b/g, line => line.includes('/*') || line.includes('var('))).toBeLessThanOrEqual(HARD_CODED_DURATIONS);
  });
  it('honours prefers-reduced-motion in tokens.css', () => {
    expect(readFileSync('src/web/app/tokens.css', 'utf8')).toContain('@media (prefers-reduced-motion: reduce)');
  });
  it('does not add new TSX component files over 400 lines', () => {
    const oversized = tsx.filter(file => readFileSync(file, 'utf8').split('\n').length > 400);
    expect(oversized.length).toBeLessThanOrEqual(OVERSIZED_TSX_FILES);
  });
});
