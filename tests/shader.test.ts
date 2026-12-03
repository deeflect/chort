import { describe, expect, it } from 'vitest';
import { backingSize, clampShader, hexToLinear, isShader, parseShader, serializeShader, shaderFallback } from '../src/shared/shader.ts';
import { getJsx } from '../src/shared/jsx.ts';
import type { Doc, Shader } from '../src/shared/types.ts';

const shader: Shader = { kind: 'dots', colors: ['#000000', '#FF8000CC', '#ffffff'], speed: 0.5, scale: 1.25 };

describe('shader helpers', () => {
  it('clamps anything to a drawable shader', () => {
    expect(clampShader({ kind: 'plasma' as never, colors: ['red', '#123456'], speed: 9, scale: -1 })).toEqual({ kind: 'mesh', colors: ['#123456', '#123456'], speed: 2, scale: 0.25 });
    expect(clampShader(undefined)).toEqual({ kind: 'mesh', colors: ['#000000', '#000000'], speed: 0, scale: 1 });
    expect(clampShader({ ...shader, colors: Array(6).fill('#111111'), speed: NaN }).colors).toHaveLength(4);
    expect(clampShader({ ...shader, speed: NaN }).speed).toBe(0);
  });

  it('parses hex to linear light with alpha', () => {
    expect(hexToLinear('#FFFFFF')).toEqual([1, 1, 1, 1]);
    expect(hexToLinear('#000000')).toEqual([0, 0, 0, 1]);
    const [r, , , a] = hexToLinear('#80808080');
    expect(r).toBeCloseTo(0.2158, 3);
    expect(a).toBeCloseTo(128 / 255, 5);
    expect(hexToLinear('rgb(1,2,3)')).toEqual([0, 0, 0, 1]);
  });

  it('sizes the backing store by dpr and caps the long edge', () => {
    expect(backingSize(300, 200, 2)).toEqual([600, 400]);
    expect(backingSize(2000, 500, 2, 1024)).toEqual([1024, 256]);
    expect(backingSize(0, 0, 1)).toEqual([1, 1]);
  });

  it('round-trips data-shader and rejects bad input', () => {
    expect(parseShader(serializeShader(shader))).toEqual(shader);
    expect(isShader(shader)).toBe(true);
    for (const bad of ['{', 'null', '[]', JSON.stringify({ ...shader, kind: 'x' }), JSON.stringify({ ...shader, colors: ['#000000'] }), JSON.stringify({ ...shader, colors: ['#000', '#ffffff'] }),
      JSON.stringify({ ...shader, colors: ["#000000'", '#ffffff'] }), JSON.stringify({ ...shader, speed: 2.5 }), JSON.stringify({ ...shader, scale: '1' }), JSON.stringify({ ...shader, x: 1 })])
      expect(parseShader(bad)).toBeNull();
    expect(shaderFallback(shader)).toBe('linear-gradient(135deg, #000000, #FF8000CC, #ffffff)');
  });

  it('writes a gradient fallback and data-shader in JSX, keeping an own fill', () => {
    const doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: {
      a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '100px']], shader },
      b: { id: 'b', type: 'frame', name: 'B', parent: 'a', order: 'a', styles: [['background-color', '#ff0000']], shader },
    } } as Doc;
    const jsx = getJsx(doc, 'a', {});
    expect(jsx).toContain(`<div id={"a"} data-shader='${serializeShader(shader)}' style={{"background": "linear-gradient(135deg, #000000, #FF8000CC, #ffffff)", "width": "100px"}}>`);
    expect(jsx).toContain(`<div id={"b"} data-shader='${serializeShader(shader)}' style={{"backgroundColor": "#ff0000"}}>`);
  });
});
