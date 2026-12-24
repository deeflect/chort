import { describe, expect, it } from 'vitest';
import { backingSize, clampShader, cloneShader, defaultLayer, hexToLinear, isShader, makeShader, parseShader, serializeShader, SHADER_PRESET_KINDS, SHADER_PRESETS, shaderControls, shaderFallback, shaderLayers, shaderStats } from '../src/shared/shader.ts';
import { getJsx } from '../src/shared/jsx.ts';
import { applyOperation } from '../src/core/doc/ops.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { PRESET_PASSES } from '../src/web/render/shader-programs.ts';
import type { Actor, Doc, Shader, ShaderLayer } from '../src/shared/types.ts';

const shader: ShaderLayer = { kind: 'dots', colors: ['#000000', '#FF8000CC', '#ffffff'], speed: 0.5, scale: 1.25 };

describe('shader helpers', () => {
  it('clamps anything to a drawable shader', () => {
    expect(clampShader({ kind: 'plasma' as never, colors: ['red', '#123456'], speed: 9, scale: -1 })).toEqual({ kind: 'mesh', colors: ['#123456', '#123456'], speed: 2, scale: 0.25 });
    expect(clampShader(undefined)).toEqual({ kind: 'mesh', colors: ['#000000', '#000000'], speed: 0, scale: 1 });
    expect(clampShader({ ...shader, colors: Array(6).fill('#111111'), speed: NaN }).colors).toHaveLength(4);
    expect(clampShader({ ...shader, speed: NaN }).speed).toBe(0);
    // All-invalid custom passes fall back to mesh instead of emitting empty custom passes.
    expect(clampShader({ kind: 'custom', colors: ['#000000', '#ffffff'], speed: 0, scale: 1, passes: [{ fragment: '   ' }] }).kind).toBe('mesh');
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
    expect(jsx).toContain(`<div id={"a"} data-shader={${JSON.stringify(serializeShader(shader))}} style={{"background": "linear-gradient(135deg, #000000, #FF8000CC, #ffffff)", "width": "100px"}}>`);
    expect(jsx).toContain(`<div id={"b"} data-shader={${JSON.stringify(serializeShader(shader))}} style={{"backgroundColor": "#ff0000"}}>`);
  });

  it('validates all 25 curated presets, token colors, custom multi-pass GLSL, and stacks', () => {
    expect(SHADER_PRESET_KINDS).toHaveLength(25);
    for (const kind of SHADER_PRESET_KINDS) {
      const layer = defaultLayer(kind);
      expect(isShader(layer), kind).toBe(true);
      expect(parseShader(serializeShader(layer)), kind).toEqual(layer);
    }
    const tokenShader: ShaderLayer = { kind: 'aurora', colors: ['var(--brand)', '#2CE6B8'], speed: 0.4, scale: 1, params: { intensity: 1.4 } };
    expect(isShader(tokenShader)).toBe(true);
    expect(parseShader(serializeShader(tokenShader))).toEqual(tokenShader);

    const custom: ShaderLayer = {
      kind: 'custom',
      name: 'Ripple Glow',
      colors: ['#0B0E17', 'var(--accent)'],
      speed: 1,
      scale: 1,
      passes: [
        { fragment: 'vec4 shade(vec2 uv, vec2 q) { return samplePrev(uv); }', downsample: 0.5, feedback: true },
        { fragment: 'vec4 shade(vec2 uv, vec2 q) { return mix(sampleTex(uv), u_tint, u_mix); }', downsample: 1 },
      ],
      controls: [
        { name: 'mix', label: 'Mix', type: 'float', min: 0, max: 1, step: 0.05, default: 0.5 },
        { name: 'tint', label: 'Tint', type: 'color', default: 'var(--accent)' },
        { name: 'invert', label: 'Invert', type: 'bool', default: false },
        { name: 'offset', label: 'Offset', type: 'vec2', min: -1, max: 1, default: [0.1, -0.2] },
      ],
      params: { mix: 0.75, tint: '#FF7A59', invert: true, offset: [0.25, 0.5] },
    };
    expect(isShader(custom)).toBe(true);
    expect(shaderControls(custom)).toHaveLength(4);
    expect(parseShader(serializeShader(custom))).toEqual(custom);

    const stack = makeShader([defaultLayer('aurora'), defaultLayer('bloom')])!;
    expect(stack.kind).toBe('stack');
    expect(isShader(stack)).toBe(true);
    expect(shaderLayers(stack)).toHaveLength(2);
    expect(shaderStats(stack)).toEqual({ layers: 2, passes: 8, feedback: false, fullResPasses: 2 });
    const cloned = cloneShader(stack);
    expect(cloned).toEqual(stack);
    expect(cloned).not.toBe(stack);
    expect(parseShader(serializeShader(stack))).toEqual(stack);

    // Rejects invalid custom controls (reserved uniforms, bad min/max, duplicate names, empty fragment)
    const badCustom: unknown[] = [
      { ...custom, passes: [] },
      { ...custom, passes: [{ fragment: '   ' }] },
      { ...custom, passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { return col(0); }', downsample: 0.75 }] },
      { ...custom, controls: [{ name: 'u_time', type: 'float', min: 0, max: 1, default: 0.5 }] },
      { ...custom, controls: [{ name: 'time', type: 'float', min: 0, max: 1, default: 0.5 }] },
      { ...custom, controls: [{ name: 'a', type: 'float', min: 2, max: 1, default: 1.5 }] },
      { ...custom, controls: [{ name: 'a', type: 'float', min: 0, max: 1, default: 2 }] },
      { ...custom, controls: [{ name: 'a', type: 'bool', default: false }, { name: 'u_a', type: 'bool', default: true }] },
      { ...custom, controls: [{ name: 'pos', type: 'vec2', min: 0, max: 1, default: [1.5, 0.5] }] },
      { ...custom, params: { u_time: 1 } },
      { ...custom, params: { warp: 0.5, u_warp: 0.8 } },
      { kind: 'stack', layers: [] },
      { kind: 'stack', layers: [stack] },
    ];
    for (const bad of badCustom) expect(isShader(bad)).toBe(false);
  });

  it('keeps preset metadata in step with the GLSL passes', () => {
    for (const kind of SHADER_PRESET_KINDS) {
      const passes = PRESET_PASSES[kind], meta = SHADER_PRESETS[kind];
      expect(meta.passes, kind).toBe(passes.length);
      expect(Boolean(meta.feedback), kind).toBe(passes.some(p => p.feedback));
      expect(passes.slice(0, -1).every(p => (p.downsample ?? 1) < 1), `${kind}: only the last pass runs at full size`).toBe(true);
      for (const c of meta.controls) expect(passes.some(p => p.fragment.includes(`u_${c.name}`)), `${kind}.${c.name} is used`).toBe(true);
    }
  });

  it('emits data-shader on image and video nodes in JSX without injecting a gradient background', () => {
    const fx: Shader = defaultLayer('fluted-glass');
    const doc = { schema: 2, nextId: 4, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: {
      a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px']] },
      i: { id: 'i', type: 'image', name: 'Hero', parent: 'a', order: 'a', src: 'assets/hero.png', alt: 'Hero photo', styles: [['width', '200px']], shader: fx },
      v: { id: 'v', type: 'video', name: 'Clip', parent: 'a', order: 'b', src: 'assets/clip.mp4', styles: [['width', '200px']], shader: fx },
    } } as Doc;
    const jsx = getJsx(doc, 'a', {});
    expect(jsx).toContain(`<img id={"i"} data-shader={${JSON.stringify(serializeShader(fx))}} style={{"width": "200px"}} src={"assets/hero.png"} alt={"Hero photo"} />`);
    expect(jsx).toContain(`<video id={"v"} data-shader={${JSON.stringify(serializeShader(fx))}} style={{"width": "200px"}} src={"assets/clip.mp4"} playsInline />`);
  });

  it('rewrites var(--token) bindings inside node.shader when tokens are renamed', () => {
    const actor: Actor = { kind: 'human', id: 'local', name: 'Test' };
    const doc: Doc = {
      schema: 2, nextId: 3,
      pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } },
      dividers: {},
      tokens: { '--accent': '#FF7A59' },
      tokenMeta: { '--accent': { type: 'color' } },
      comments: {},
      nodes: {
        a: {
          id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [],
          shader: {
            kind: 'custom', colors: ['#000000', 'var(--accent)'], speed: 0, scale: 1,
            controls: [{ name: 'tint', type: 'color', default: 'var(--accent)' }],
            params: { tint: 'var(--accent)' },
            passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { return u_tint; }' }],
          },
        },
      },
    };
    const res = applyOperation(doc, parseOperation('setTokens', { rename: { '--accent': '--brand' } }, actor));
    expect(res.touched.a).toContain('shader');
    const updated = doc.nodes.a.shader as ShaderLayer;
    expect(updated.colors[1]).toBe('var(--brand)');
    expect(updated.controls?.[0].default).toBe('var(--brand)');
    expect(updated.params?.tint).toBe('var(--brand)');
  });
});
