import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

// Ratchets for design/ui-rules.md: each number may only go down. After a cleanup lowers a count, lower its constant to the new count.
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
});
