import { describe, expect, it } from 'vitest';
import { formatColor, formatNumber, formatPercent, parseColor, parseNumber, parsePercent, scrubDelta, step, toBox } from '../src/web/app/editor/right/styles/logic.ts';

describe('number fields', () => {
  it('formats px as bare numbers and keeps other units', () => {
    expect(formatNumber('64px')).toBe('64');
    expect(formatNumber('12.3456px')).toBe('12.35');
    expect(formatNumber('50%')).toBe('50%');
    expect(formatNumber('auto')).toBe('auto');
    expect(formatNumber('0px 40px')).toBe('0 40');
    expect(formatNumber('normal')).toBe('0');
    expect(parseNumber('24')).toBe('24px');
    expect(parseNumber('1.5em')).toBe('1.5em');
    expect(parseNumber('0 40')).toBe('0px 40px');
  });

  it('steps the number, keeps the unit, clamps at min', () => {
    expect(step('10px', 1)).toBe('11px');
    expect(step('10px', -10)).toBe('0px');
    expect(step('2px', -10, 0)).toBe('0px');
    expect(step('1.5em', 1)).toBe('2.5em');
    expect(step('', 4)).toBe('4px');
    expect(step('auto', 1)).toBeNull();
  });

  it('scrubs one unit per 2px, ten with Shift', () => {
    expect(scrubDelta(0, false)).toBe(0);
    expect(scrubDelta(1, false)).toBe(0);
    expect(scrubDelta(9, false)).toBe(4);
    expect(scrubDelta(-9, false)).toBe(-4);
    expect(scrubDelta(9, true)).toBe(40);
    expect(step('100px', scrubDelta(-20, false), 0)).toBe('90px');
  });
});

describe('colours', () => {
  it('parses hex and rgb forms to uppercase hex plus alpha', () => {
    expect(parseColor('#fff')).toEqual({ hex: '#FFFFFF', alpha: 1 });
    expect(parseColor('#1f1b161f')).toEqual({ hex: '#1F1B16', alpha: 0.12 });
    expect(parseColor('ffcc00')).toEqual({ hex: '#FFCC00', alpha: 1 });
    expect(parseColor('rgb(239, 230, 210)')).toEqual({ hex: '#EFE6D2', alpha: 1 });
    expect(parseColor('rgba(0, 0, 0, 0.5)')).toEqual({ hex: '#000000', alpha: 0.5 });
    expect(parseColor('rgb(0 0 0 / 25%)')).toEqual({ hex: '#000000', alpha: 0.25 });
    expect(parseColor('var(--color-ink)')).toBeNull();
  });

  it('formats opaque as #RRGGBB and translucent as #RRGGBBAA', () => {
    expect(formatColor({ hex: '#EFE6D2', alpha: 1 })).toBe('#EFE6D2');
    expect(formatColor({ hex: '#000000', alpha: 0.5 })).toBe('#00000080');
    expect(formatColor(parseColor(formatColor({ hex: '#123456', alpha: 0.2 }))!)).toBe('#12345633');
  });

  it('reads and writes opacity percentages', () => {
    expect(formatPercent(1)).toBe('100%');
    expect(formatPercent(0.125)).toBe('13%');
    expect(parsePercent('50')).toBe(0.5);
    expect(parsePercent('50%')).toBe(0.5);
    expect(parsePercent('150')).toBe(1);
    expect(parsePercent('abc')).toBeNull();
  });
});

describe('facts', () => {
  it('converts screen rects to canvas px; offsets survive any viewport origin', () => {
    expect(toBox({ left: 100, top: 50, width: 200, height: 80 }, 0.5)).toEqual({ x: 200, y: 100, width: 400, height: 160 });
    const parent = toBox({ left: 300, top: 120, width: 640, height: 480 }, 2);
    const child = toBox({ left: 364, top: 168, width: 100, height: 40 }, 2);
    expect(child.x - parent.x).toBe(32);
    expect(child.y - parent.y).toBe(24);
  });
});
