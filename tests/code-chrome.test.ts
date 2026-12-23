import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MotionBar } from '../src/web/app/code/StyleFields.tsx';
import { readFileSync, readdirSync } from 'node:fs';
import type { Board } from '../src/shared/code.ts';
import { fitCamera, initialCamera, livePlayback, nextSpeed, TOP_CLEAR } from '../src/web/app/code/model.ts';

const dir = 'src/web/app/code/';
const css = ['CodeEditor.css', 'Samples.css'].map(file => readFileSync(dir + file, 'utf8')).join('\n');
const tsx = readdirSync(dir).filter(f => f.endsWith('.tsx')).map(f => [f, readFileSync(dir + f, 'utf8')] as const);

it('plays back only while interacting and cycles speed from normal', () => {
  expect(livePlayback(false, true, 0.25)).toEqual({ paused: false, speed: 1 });
  expect(livePlayback(true, true, 0.25)).toEqual({ paused: true, speed: 0.25 });
  expect([1, 0.5, 0.25, 0.1].map(nextSpeed)).toEqual([0.5, 0.25, 0.1, 1]);
});

it('keeps playback controls out of the Canvas inspector', () => {
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(MotionBar, { playback: { live: true, reducedMotion: false, onReducedMotion: noop } }));
  expect(html).toContain('Reduced motion');
  expect(html).not.toMatch(/Replay|Pause|Playback speed/);
});

it('opens and fits boards below the pills along the top edge', () => {
  const board: Board = { id: 'home', name: 'Home', module: 'home.tsx', export: 'Home', viewports: [{ width: 1440, height: 900 }] };
  expect(TOP_CLEAR).toBe(12 + 36 + 12);
  expect(initialCamera([board], {}, {}, { width: 1200, height: 800 }).y).toBe(TOP_CLEAR);
  expect(fitCamera([board], {}, {}, { width: 1200, height: 300 }).y).toBeGreaterThanOrEqual(TOP_CLEAR);
});

it('takes Code chrome spacing, radii, shadows, type and colour from tokens, commented lines included', () => {
  const props = /^(gap|row-gap|column-gap|padding[\w-]*|margin[\w-]*|border-radius|[\w-]*shadow|color|background[\w-]*|font|font-size|line-height|inset[\w-]*|top|right|bottom|left)$/;
  const found: string[] = [];
  for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const declaration of body.split(';')) {
      const [prop, ...rest] = declaration.split(':');
      const value = rest.join(':');
      if (props.test(prop.trim()) && /#[0-9a-f]{3,8}\b|(?<![\w.-])\d*\.?\d+px\b|rgba?\(/i.test(value)) found.push(`${selector.trim()} { ${declaration.trim()} }`);
    }
  }
  expect(found).toEqual([]);
});

it('keeps the code font for real code: paths, counts, values and times use Inter', () => {
  expect(css).not.toMatch(/--font-code|--text-mono|--leading-mono|\.mono\b/);
  expect(tsx.filter(([, src]) => /\bmono\b/.test(src.replace(/code-sample/g, ''))).map(([f]) => f)).toEqual([]);
  // Source expressions and prop JSON are the only code in the Code UI chrome.
  expect(tsx.filter(([, src]) => src.includes('code-sample')).map(([f]) => f).sort()).toEqual(['Inspector.tsx', 'ThreadScope.tsx']);
});

it('keeps floating chrome shadows to the control and panel tokens', () => {
  expect(css).not.toMatch(/--shadow-float/);
});
