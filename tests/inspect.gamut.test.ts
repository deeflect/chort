import { describe, expect, it } from 'vitest';
import {
  clampChroma, formatCss, fromOklch, fromP3, inGamut, parseCss, parseTyped,
  shortCss, toOklch, toP3, type Rgb,
} from '../src/web/inspect/color.ts';

function expectChannels(actual: Rgb, expected: Rgb) {
  expect(actual).toHaveLength(3);
  expected.forEach((value, i) => expect(Math.abs(actual[i] - value)).toBeLessThanOrEqual(1e-6));
}

describe('wide-gamut colour conversion', () => {
  it('keeps Display-P3 red outside sRGB without clipping extended channels', () => {
    const red = fromP3([1, 0, 0]);
    expectChannels(red, [1.09306636, -0.22674197, -0.15013458]);
    expect(inGamut(red, 'srgb')).toBe(false);
    expect(inGamut(red, 'p3')).toBe(true);
  });

  it('round-trips a midtone and signed channels around the sRGB transfer threshold through P3', () => {
    const midtone = toP3([0.1, 0.6, 0.9]);
    expectChannels(midtone, [0.28234056, 0.59114209, 0.87570401]);
    expectChannels(fromP3(midtone), [0.1, 0.6, 0.9]);
    const signed = toP3([-0.04045, 0.04045, -0.04046]);
    expectChannels(signed, [-0.02608717, 0.03776459, -0.03460234]);
    expectChannels(fromP3(signed), [-0.04045, 0.04045, -0.04046]);
  });

  it('assigns zero hue to neutral gray and retains a chromatic midtone through OKLCH', () => {
    const gray = toOklch([0.5, 0.5, 0.5]);
    expectChannels(gray, [0.59818073, 0, 0]);
    expect(gray[2]).toBe(0);
    const midtone = toOklch([0.25, 0.5, 0.75]);
    expectChannels(midtone, [0.58555043, 0.11826637, 250.53237355]);
    expectChannels(fromOklch(midtone), [0.25, 0.5, 0.75]);
  });

  it('reduces only chroma to the distinct sRGB and P3 limits', () => {
    for (const [gamut, limit] of [['srgb', 0.23650], ['p3', 0.29135]] as const) {
      const [lightness, chroma, hue] = clampChroma([0.65, 0.4, 30], gamut);
      expect(lightness).toBe(0.65);
      expect(hue).toBe(30);
      expect(Math.abs(chroma - limit)).toBeLessThanOrEqual(1e-5);
    }
  });

  it('stops just inside each gamut and leaves the boundary colour unchanged on a second clamp', () => {
    for (const gamut of ['srgb', 'p3'] as const) {
      const edge = clampChroma([0.65, 0.4, 30], gamut);
      expect(inGamut(fromOklch(edge), gamut)).toBe(true);
      expect(inGamut(fromOklch([edge[0], edge[1] + 0.0001, edge[2]]), gamut)).toBe(false);
      expect(clampChroma([...edge], gamut)).toEqual(edge);
    }
  });

  it('normalises typed lowercase p3 red with or without a hash', () => {
    for (const text of ['p3 ff0000', 'p3 #ff0000']) {
      const colour = parseTyped(text)!;
      expect(colour).toEqual({ rgb: fromP3([1, 0, 0]), alpha: 1, format: 'hex', gamut: 'p3' });
      expect(shortCss(colour)).toBe('P3 FF0000');
    }
  });

  it('expands four-digit hex and writes the alpha byte separately', () => {
    const colour = parseCss('#1234')!;
    expect(colour).toEqual({ rgb: [17 / 255, 34 / 255, 51 / 255], alpha: 68 / 255, format: 'hex', gamut: 'srgb' });
    expect(formatCss(colour.rgb, colour.alpha, colour.format, colour.gamut)).toBe('#11223344');
  });

  it('scales OKLCH lightness, chroma and alpha percentages independently', () => {
    const percent = parseCss('oklch(65% 50% 30 / 25%)')!;
    expect(percent).toEqual(parseCss('oklch(0.65 0.2 30 / .25)'));
    expect(percent).toMatchObject({ alpha: 0.25, format: 'oklch', gamut: 'srgb' });
    expectChannels(percent.rgb, [0.94266735, 0.31259987, 0.23923498]);
  });

  it('writes P3 coordinates with only non-opaque alpha even when HSL is selected', () => {
    const rgb = fromP3([0.9, 0.2, 0.35]);
    expect(formatCss(rgb, 1, 'hsl', 'p3')).toBe('color(display-p3 0.9 0.2 0.35)');
    expect(formatCss(rgb, 0.25, 'hsl', 'p3')).toBe('color(display-p3 0.9 0.2 0.35 / 0.25)');
  });
});
