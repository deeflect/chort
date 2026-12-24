import type { Node, Shader, ShaderControl, ShaderDownsample, ShaderKind, ShaderLayer, ShaderParamValue, ShaderPass, ShaderPresetKind, ShaderStack } from './types.ts';

// Pure shader helpers (no DOM): shared by validation, the renderer, the importer, inspector and JSX out.
export const SHADER_LEGACY_KINDS = ['mesh', 'grain', 'waves', 'dots'] as const;
export const SHADER_PRESET_KINDS = [
  'mesh', 'grain', 'waves', 'dots',
  'aurora', 'nebula', 'liquid', 'sdf-glass', 'grid-glow', 'caustics',
  'fluted-glass', 'ascii', 'halftone', 'chromatic', 'ripple', 'bloom',
  'god-rays', 'window-light', 'light-trail', 'recursive-grid', 'glass-ribbon', 'halation', 'guilloche', 'bokeh',
  'depth-relight',
] as const;
export const SHADER_KINDS = SHADER_PRESET_KINDS;
export const SHADER_ALL_KINDS = [...SHADER_PRESET_KINDS, 'custom'] as const;
export const SHADER_DOWNSAMPLES: readonly ShaderDownsample[] = [0.25, 0.5, 1];

export const SHADER_HEX = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
export const SHADER_TOKEN = /^var\(--[a-zA-Z][\w-]*\)$/;
export const SHADER_CONTROL_NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;
export const SHADER_DEFAULT: ShaderLayer = { kind: 'mesh', colors: ['#5B8CFF', '#FF7A59', '#FFD166'], speed: 0.5, scale: 1 };
export const SPEED = [0, 2] as const, SCALE = [0.25, 4] as const;
export const MAX_SHADER_LAYERS = 8;
export const MAX_SHADER_PASSES = 8;
export const MAX_SHADER_CONTROLS = 24;
export const MAX_SHADER_FRAGMENT_CHARS = 32_000;

export const SHADER_RESERVED_UNIFORMS = new Set([
  'u_time', 'u_delta', 'u_frame', 'u_resolution', 'u_dpr', 'u_mouse', 'u_scroll',
  'u_tex', 'u_has_tex', 'u_tex_size', 'u_tex_rect', 'u_orig', 'u_has_orig', 'u_prev', 'u_pass',
  'u_depth_map', 'u_has_depth_map', 'u_media_rect',
  'u_colors', 'u_count', 'u_scale', 'u_output_srgb',
]);

export type ShaderPresetMeta = {
  kind: ShaderPresetKind;
  label: string;
  category: 'fill' | 'effect';
  colors: string[];
  speed: number;
  scale: number;
  passes: number;
  feedback?: boolean;
  controls: ShaderControl[];
};

export const SHADER_PRESETS: Record<ShaderPresetKind, ShaderPresetMeta> = {
  mesh: { kind: 'mesh', label: 'Mesh', category: 'fill', colors: ['#5B8CFF', '#FF7A59', '#FFD166'], speed: 0.5, scale: 1, passes: 1, controls: [] },
  grain: { kind: 'grain', label: 'Grain', category: 'fill', colors: ['#1A1B2E', '#4F46E5', '#EC4899'], speed: 0.4, scale: 1, passes: 1, controls: [] },
  waves: { kind: 'waves', label: 'Waves', category: 'fill', colors: ['#0F172A', '#2563EB', '#38BDF8', '#E0F2FE'], speed: 0.5, scale: 1, passes: 1, controls: [] },
  dots: { kind: 'dots', label: 'Dots', category: 'fill', colors: ['#0B0D14', '#5B8CFF', '#FFD166'], speed: 0.5, scale: 1, passes: 1, controls: [] },
  aurora: {
    kind: 'aurora', label: 'Aurora', category: 'fill', colors: ['#05070F', '#3BE3A4', '#2F6FD6', '#8A4BC9'], speed: 0.45, scale: 1, passes: 2,
    controls: [
      { name: 'intensity', label: 'Intensity', type: 'float', min: 0.2, max: 2, step: 0.05, default: 1.1 },
      { name: 'curtains', label: 'Curtains', type: 'float', min: 1, max: 6, step: 0.5, default: 3 },
    ],
  },
  nebula: {
    kind: 'nebula', label: 'Nebula', category: 'fill', colors: ['#05060C', '#24407E', '#C2562B', '#F7DDB8'], speed: 0.3, scale: 1, passes: 2,
    controls: [
      { name: 'density', label: 'Density', type: 'float', min: 0.3, max: 2, step: 0.05, default: 1 },
      { name: 'contrast', label: 'Contrast', type: 'float', min: 0.5, max: 2.5, step: 0.05, default: 1.2 },
    ],
  },
  liquid: {
    kind: 'liquid', label: 'Liquid Warp', category: 'fill', colors: ['#0A0D1C', '#2B4488', '#B7C3E2', '#FFF1E0'], speed: 0.4, scale: 1, passes: 1,
    controls: [
      { name: 'warp', label: 'Warp', type: 'float', min: 0.1, max: 2.5, step: 0.05, default: 1 },
      { name: 'sheen', label: 'Sheen', type: 'float', min: 0, max: 1, step: 0.05, default: 0.35 },
    ],
  },
  'sdf-glass': {
    kind: 'sdf-glass', label: '3D Glass Blob', category: 'fill', colors: ['#0B0C12', '#F0723A', '#4B3FD0', '#FFF8EF'], speed: 0.5, scale: 1, passes: 1,
    controls: [
      { name: 'gloss', label: 'Gloss', type: 'float', min: 0.1, max: 1, step: 0.05, default: 0.85 },
      { name: 'refract', label: 'Dispersion', type: 'float', min: 0, max: 2, step: 0.05, default: 1 },
    ],
  },
  'grid-glow': {
    kind: 'grid-glow', label: 'Glow Grid', category: 'fill', colors: ['#0B0C10', '#3F6DF2', '#FF9550'], speed: 0.5, scale: 1, passes: 1,
    controls: [
      { name: 'cells', label: 'Cells', type: 'float', min: 4, max: 40, step: 1, default: 14 },
      { name: 'glow', label: 'Glow', type: 'float', min: 0.1, max: 2, step: 0.05, default: 0.8 },
    ],
  },
  caustics: {
    kind: 'caustics', label: 'Caustics', category: 'fill', colors: ['#04252C', '#0F8279', '#FBF3DA'], speed: 0.5, scale: 1, passes: 1,
    controls: [
      { name: 'sharpness', label: 'Sharpness', type: 'float', min: 0.5, max: 4, step: 0.1, default: 2 },
    ],
  },
  'fluted-glass': {
    kind: 'fluted-glass', label: 'Fluted Glass', category: 'effect', colors: ['#0E1430', '#C4532D', '#F6D9B4'], speed: 0.25, scale: 1, passes: 3,
    controls: [
      { name: 'flutes', label: 'Flutes', type: 'float', min: 4, max: 80, step: 1, default: 20 },
      { name: 'refract', label: 'Refract', type: 'float', min: 0, max: 1, step: 0.02, default: 0.5 },
      { name: 'frost', label: 'Frost', type: 'float', min: 0, max: 1, step: 0.02, default: 0.4 },
      { name: 'angle', label: 'Angle', type: 'float', min: -90, max: 90, step: 1, default: 0 },
      { name: 'chroma', label: 'Chroma', type: 'float', min: 0, max: 1, step: 0.02, default: 0.25 },
    ],
  },
  ascii: {
    kind: 'ascii', label: 'ASCII Dither', category: 'effect', colors: ['#090B0E', '#B4632F', '#FFE9C7'], speed: 0, scale: 1, passes: 1,
    controls: [
      { name: 'cellSize', label: 'Cell px', type: 'float', min: 4, max: 24, step: 1, default: 8 },
      { name: 'contrast', label: 'Contrast', type: 'float', min: 0.5, max: 2.5, step: 0.05, default: 1.15 },
      { name: 'dither', label: 'Dither', type: 'float', min: 0, max: 1, step: 0.05, default: 0.6 },
      { name: 'edges', label: 'Trace edges', type: 'bool', default: true },
      { name: 'colored', label: 'Keep colour', type: 'bool', default: true },
    ],
  },
  halftone: {
    kind: 'halftone', label: 'Halftone Print', category: 'effect', colors: ['#F4EEE1', '#17161C', '#F0532D'], speed: 0, scale: 1, passes: 1,
    controls: [
      { name: 'dotSize', label: 'Dot px', type: 'float', min: 3, max: 24, step: 1, default: 5 },
      { name: 'angle', label: 'Angle', type: 'float', min: 0, max: 90, step: 1, default: 0 },
      { name: 'colored', label: 'Keep colour', type: 'bool', default: true },
    ],
  },
  chromatic: {
    kind: 'chromatic', label: 'Chromatic', category: 'effect', colors: ['#0A0C14', '#33509E', '#F2E6D2'], speed: 0.2, scale: 1, passes: 1,
    controls: [
      { name: 'amount', label: 'Amount', type: 'float', min: 0, max: 1, step: 0.02, default: 0.35 },
      { name: 'angle', label: 'Angle', type: 'float', min: 0, max: 360, step: 5, default: 0 },
      { name: 'radial', label: 'Radial', type: 'bool', default: true },
    ],
  },
  ripple: {
    kind: 'ripple', label: 'Mouse Ripple', category: 'effect', colors: ['#071A22', '#1F7F86', '#F2F7F1'], speed: 1, scale: 1, passes: 2, feedback: true,
    controls: [
      { name: 'strength', label: 'Strength', type: 'float', min: 0.05, max: 2, step: 0.05, default: 0.7 },
      { name: 'damping', label: 'Damping', type: 'float', min: 0.9, max: 0.995, step: 0.005, default: 0.975 },
      { name: 'autoDrops', label: 'Auto drops', type: 'bool', default: true },
    ],
  },
  bloom: {
    kind: 'bloom', label: 'Soft Bloom', category: 'effect', colors: ['#0A0A10', '#A83A24', '#FFD9A0'], speed: 0, scale: 1, passes: 6,
    controls: [
      { name: 'threshold', label: 'Threshold', type: 'float', min: 0, max: 1, step: 0.02, default: 0.6 },
      { name: 'intensity', label: 'Intensity', type: 'float', min: 0, max: 2.5, step: 0.05, default: 0.9 },
      { name: 'radius', label: 'Radius', type: 'float', min: 0.5, max: 3, step: 0.1, default: 1.4 },
      { name: 'streak', label: 'Anamorphic', type: 'float', min: 0, max: 1, step: 0.05, default: 0.2 },
    ],
  },
  'god-rays': {
    kind: 'god-rays', label: 'God Rays', category: 'effect', colors: ['#0A1420', '#41617A', '#F0A35E', '#FFF0D2'], speed: 0.4, scale: 1, passes: 3,
    controls: [
      { name: 'exposure', label: 'Exposure', type: 'float', min: 0, max: 2.5, step: 0.05, default: 1 },
      { name: 'decay', label: 'Decay', type: 'float', min: 0.85, max: 0.99, step: 0.005, default: 0.96 },
      { name: 'density', label: 'Density', type: 'float', min: 0.2, max: 1, step: 0.02, default: 0.86 },
      { name: 'tint', label: 'Tint', type: 'color', default: '#FFD9A3' },
      { name: 'origin', label: 'Origin', type: 'vec2', min: -0.5, max: 1.5, default: [0.66, 0.16] },
    ],
  },
  'window-light': {
    kind: 'window-light', label: 'Window Light', category: 'effect', colors: ['#5F6B82', '#EBDDC6', '#FFB765'], speed: 0.6, scale: 1, passes: 2,
    controls: [
      { name: 'intensity', label: 'Intensity', type: 'float', min: 0, max: 2, step: 0.05, default: 1 },
      { name: 'softness', label: 'Softness', type: 'float', min: 0.1, max: 2.5, step: 0.05, default: 0.8 },
      { name: 'leaves', label: 'Leaves', type: 'float', min: 0, max: 1, step: 0.05, default: 0.85 },
      { name: 'angle', label: 'Angle', type: 'float', min: -60, max: 60, step: 1, default: 20 },
    ],
  },
  'light-trail': {
    kind: 'light-trail', label: 'Light Trail', category: 'effect', colors: ['#07090F', '#FF6A2B', '#1890C4', '#FFF1DC'], speed: 0.8, scale: 1, passes: 3, feedback: true,
    controls: [
      { name: 'intensity', label: 'Intensity', type: 'float', min: 0.1, max: 2.5, step: 0.05, default: 1 },
      { name: 'decay', label: 'Decay', type: 'float', min: 0.8, max: 0.99, step: 0.005, default: 0.95 },
      { name: 'turbulence', label: 'Turbulence', type: 'float', min: 0, max: 2, step: 0.05, default: 0.6 },
      { name: 'warp', label: 'Warp', type: 'float', min: 0, max: 2, step: 0.05, default: 0.8 },
    ],
  },
  'recursive-grid': {
    kind: 'recursive-grid', label: 'Recursive Grid', category: 'effect', colors: ['#0D0E12', '#F05A2A', '#F4C9A0', '#F3EEE3'], speed: 0.3, scale: 1, passes: 1,
    controls: [
      { name: 'depth', label: 'Depth', type: 'float', min: 2, max: 5, step: 1, default: 5 },
      { name: 'threshold', label: 'Threshold', type: 'float', min: 0.02, max: 0.8, step: 0.02, default: 0.14 },
      { name: 'margin', label: 'Margin', type: 'float', min: 0, max: 8, step: 0.5, default: 1 },
      { name: 'refract', label: 'Refract', type: 'float', min: 0, max: 1, step: 0.02, default: 0.5 },
      { name: 'colored', label: 'Keep colour', type: 'bool', default: true },
    ],
  },
  'glass-ribbon': {
    kind: 'glass-ribbon', label: '3D Glass Ribbon', category: 'fill', colors: ['#080C12', '#FF6B3D', '#1F7F94', '#F5F9FF'], speed: 0.5, scale: 1, passes: 1,
    controls: [
      { name: 'twist', label: 'Twist', type: 'float', min: 0, max: 2.5, step: 0.05, default: 1 },
      { name: 'width', label: 'Width', type: 'float', min: 0.3, max: 2, step: 0.05, default: 1 },
      { name: 'dispersion', label: 'Dispersion', type: 'float', min: 0, max: 2, step: 0.05, default: 1 },
      { name: 'ribbed', label: 'Ribbed', type: 'bool', default: false },
    ],
  },
  halation: {
    kind: 'halation', label: 'Film Halation', category: 'effect', colors: ['#0B1213', '#FF3B12', '#FFA04A', '#FFF3DE'], speed: 0.5, scale: 1, passes: 4,
    controls: [
      { name: 'threshold', label: 'Threshold', type: 'float', min: 0, max: 1, step: 0.02, default: 0.62 },
      { name: 'intensity', label: 'Intensity', type: 'float', min: 0, max: 2.5, step: 0.05, default: 1 },
      { name: 'spread', label: 'Spread', type: 'float', min: 0.3, max: 3, step: 0.05, default: 1 },
      { name: 'leak', label: 'Light leak', type: 'float', min: 0, max: 1, step: 0.05, default: 0.35 },
    ],
  },
  guilloche: {
    kind: 'guilloche', label: 'Guilloche', category: 'effect', colors: ['#F2EADA', '#12332E', '#7C2C1E'], speed: 0.25, scale: 1, passes: 1,
    controls: [
      { name: 'density', label: 'Density', type: 'float', min: 20, max: 200, step: 2, default: 110 },
      { name: 'wave', label: 'Wave', type: 'float', min: 0, max: 2, step: 0.05, default: 0.8 },
      { name: 'contrast', label: 'Contrast', type: 'float', min: 0.5, max: 2.5, step: 0.05, default: 1.3 },
      { name: 'mesh', label: 'Crosshatch', type: 'bool', default: false },
      { name: 'colored', label: 'Keep colour', type: 'bool', default: false },
    ],
  },
  bokeh: {
    kind: 'bokeh', label: 'Lens Bokeh', category: 'effect', colors: ['#070B14', '#FF9A3D', '#2E8C9E', '#FFE9C9'], speed: 0.6, scale: 1, passes: 3,
    controls: [
      { name: 'radius', label: 'Radius', type: 'float', min: 0, max: 2.5, step: 0.05, default: 1 },
      { name: 'focus', label: 'Focus', type: 'float', min: 0, max: 1, step: 0.01, default: 0.5 },
      { name: 'highlight', label: 'Highlight', type: 'float', min: 0, max: 2, step: 0.05, default: 1 },
      { name: 'tiltShift', label: 'Tilt-shift', type: 'bool', default: false },
    ],
  },
  'depth-relight': {
    kind: 'depth-relight', label: '3D Depth & Relight', category: 'effect', colors: ['#0E1118', '#FFF1DC', '#5CA8FF'], speed: 0.45, scale: 1, passes: 2,
    controls: [
      { name: 'parallax', label: 'Parallax', type: 'float', min: 0, max: 1, step: 0.05, default: 0.35 },
      { name: 'light', label: 'Key light', type: 'float', min: 0, max: 2, step: 0.05, default: 1.15 },
      { name: 'elevation', label: 'Light height', type: 'float', min: 0.15, max: 1.5, step: 0.05, default: 0.55 },
      { name: 'specular', label: 'Specular', type: 'float', min: 0, max: 1, step: 0.05, default: 0.45 },
      { name: 'roughness', label: 'Roughness', type: 'float', min: 0.08, max: 1, step: 0.02, default: 0.38 },
      { name: 'shadow', label: 'Depth shadow', type: 'float', min: 0, max: 1, step: 0.05, default: 0.55 },
      { name: 'ambient', label: 'Ambient', type: 'float', min: 0, max: 1, step: 0.05, default: 0.38 },
      { name: 'lightColor', label: 'Key colour', type: 'color', default: '#FFF1DC' },
      { name: 'rimColor', label: 'Rim colour', type: 'color', default: '#5CA8FF' },
    ],
  },
};

export const STARTER_CUSTOM_FRAGMENT = `vec4 shade(vec2 uv, vec2 q) {
  float wave = 0.5 + 0.5 * sin(q.x * 6.0 / u_scale + u_time + fbm(q * 2.5) * u_warp * 3.0);
  return mix(col(0), u_accent, smoothstep(0.2, 0.8, wave));
}`;

export const canHaveShader = (type: Node['type']): boolean => type === 'frame' || type === 'image' || type === 'video';
export const isShaderColor = (value: unknown): value is string => typeof value === 'string' && (SHADER_HEX.test(value) || SHADER_TOKEN.test(value));
export const controlUniformName = (name: string): string => name.startsWith('u_') ? name : `u_${name}`;

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const within = (n: unknown, [lo, hi]: readonly [number, number]) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const isDownsample = (v: unknown): v is ShaderDownsample => v === 0.25 || v === 0.5 || v === 1;
const isVec2 = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && Number.isFinite(v[0]) && typeof v[1] === 'number' && Number.isFinite(v[1]);

const PRESET_LAYER_KEYS = new Set(['kind', 'name', 'enabled', 'colors', 'speed', 'scale', 'params', 'downsample']);
const CUSTOM_LAYER_KEYS = new Set([...PRESET_LAYER_KEYS, 'passes', 'controls']);
const PASS_KEYS = new Set(['fragment', 'downsample', 'feedback']);

export function isShaderControl(value: unknown): value is ShaderControl {
  if (!record(value)) return false;
  if (typeof value.name !== 'string' || !SHADER_CONTROL_NAME.test(value.name) || SHADER_RESERVED_UNIFORMS.has(controlUniformName(value.name))) return false;
  if (value.label !== undefined && (typeof value.label !== 'string' || !value.label.length || value.label.length > 60)) return false;
  switch (value.type) {
    case 'float':
      return Object.keys(value).every(k => ['name', 'label', 'type', 'min', 'max', 'step', 'default'].includes(k))
        && typeof value.min === 'number' && Number.isFinite(value.min)
        && typeof value.max === 'number' && Number.isFinite(value.max) && value.min < value.max
        && (value.step === undefined || typeof value.step === 'number' && Number.isFinite(value.step) && value.step > 0)
        && typeof value.default === 'number' && Number.isFinite(value.default) && value.default >= value.min && value.default <= value.max;
    case 'color':
      return Object.keys(value).every(k => ['name', 'label', 'type', 'default'].includes(k)) && isShaderColor(value.default);
    case 'bool':
      return Object.keys(value).every(k => ['name', 'label', 'type', 'default'].includes(k)) && typeof value.default === 'boolean';
    case 'vec2':
      return Object.keys(value).every(k => ['name', 'label', 'type', 'min', 'max', 'default'].includes(k))
        && (value.min === undefined || typeof value.min === 'number' && Number.isFinite(value.min))
        && (value.max === undefined || typeof value.max === 'number' && Number.isFinite(value.max))
        && (value.min === undefined || value.max === undefined || (value.min as number) < (value.max as number))
        && isVec2(value.default)
        && (value.min === undefined || value.default[0] >= (value.min as number) && value.default[1] >= (value.min as number))
        && (value.max === undefined || value.default[0] <= (value.max as number) && value.default[1] <= (value.max as number));
    default:
      return false;
  }
}

function isShaderPass(value: unknown): value is ShaderPass {
  return record(value)
    && Object.keys(value).every(k => PASS_KEYS.has(k))
    && typeof value.fragment === 'string' && value.fragment.trim().length > 0 && value.fragment.length <= MAX_SHADER_FRAGMENT_CHARS
    && (value.downsample === undefined || isDownsample(value.downsample))
    && (value.feedback === undefined || typeof value.feedback === 'boolean');
}

function isShaderParamValue(v: unknown): v is ShaderParamValue {
  return typeof v === 'number' && Number.isFinite(v)
    || typeof v === 'boolean'
    || isShaderColor(v)
    || isVec2(v);
}

function isShaderParams(value: unknown): value is Record<string, ShaderParamValue> {
  if (!record(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > MAX_SHADER_CONTROLS) return false;
  const seen = new Set<string>();
  for (const [k, v] of entries) {
    if (!SHADER_CONTROL_NAME.test(k) || !isShaderParamValue(v)) return false;
    const u = controlUniformName(k);
    if (SHADER_RESERVED_UNIFORMS.has(u) || seen.has(u)) return false;
    seen.add(u);
  }
  return true;
}

export function isShaderLayer(value: unknown): value is ShaderLayer {
  if (!record(value)) return false;
  const custom = value.kind === 'custom';
  if (!custom && !SHADER_PRESET_KINDS.includes(value.kind as ShaderPresetKind)) return false;
  const allowed = custom ? CUSTOM_LAYER_KEYS : PRESET_LAYER_KEYS;
  if (!Object.keys(value).every(k => allowed.has(k))) return false;
  if (value.name !== undefined && (typeof value.name !== 'string' || !value.name.length || value.name.length > 80)) return false;
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return false;
  if (value.downsample !== undefined && !isDownsample(value.downsample)) return false;
  if (value.params !== undefined && !isShaderParams(value.params)) return false;
  if (!Array.isArray(value.colors) || value.colors.length < 2 || value.colors.length > 4 || !value.colors.every(isShaderColor)) return false;
  if (!within(value.speed, SPEED) || !within(value.scale, SCALE)) return false;
  if (custom) {
    if (!Array.isArray(value.passes) || value.passes.length < 1 || value.passes.length > MAX_SHADER_PASSES || !value.passes.every(isShaderPass)) return false;
    if (value.controls !== undefined) {
      if (!Array.isArray(value.controls) || value.controls.length > MAX_SHADER_CONTROLS || !value.controls.every(isShaderControl)) return false;
      const seen = new Set<string>();
      for (const c of value.controls) {
        const u = controlUniformName(c.name);
        if (seen.has(u)) return false;
        seen.add(u);
      }
    }
  }
  return true;
}

// Strict check: valid single ShaderLayer or ShaderStack, nothing extra.
export function isShader(value: unknown): value is Shader {
  if (!record(value)) return false;
  if (value.kind === 'stack') {
    return Object.keys(value).every(k => k === 'kind' || k === 'layers')
      && Array.isArray(value.layers) && value.layers.length >= 1 && value.layers.length <= MAX_SHADER_LAYERS
      && value.layers.every(isShaderLayer);
  }
  return isShaderLayer(value);
}

const clamp = (n: unknown, [lo, hi]: readonly [number, number], fallback: number) => typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;

// Renderer-side defence: whatever layer arrives becomes a drawable ShaderLayer.
export function clampShader(value: Partial<ShaderLayer> | undefined): ShaderLayer {
  const validPasses = value?.kind === 'custom' && Array.isArray(value.passes)
    ? value.passes.filter(isShaderPass).slice(0, MAX_SHADER_PASSES)
    : [];
  const custom = validPasses.length > 0;
  const kind: ShaderKind = custom ? 'custom' : SHADER_PRESET_KINDS.includes(value?.kind as ShaderPresetKind) ? value!.kind! : 'mesh';
  const colors = (Array.isArray(value?.colors) ? value!.colors : []).filter(isShaderColor).slice(0, 4);
  while (colors.length < 2) colors.push(colors[0] ?? '#000000');
  const out: ShaderLayer = { kind, colors, speed: clamp(value?.speed, SPEED, 0), scale: clamp(value?.scale, SCALE, 1) };
  if (typeof value?.name === 'string' && value.name.length > 0) out.name = value.name.slice(0, 80);
  if (typeof value?.enabled === 'boolean') out.enabled = value.enabled;
  if (isDownsample(value?.downsample)) out.downsample = value.downsample;
  if (record(value?.params)) {
    const clean: Record<string, ShaderParamValue> = {};
    const seen = new Set<string>();
    for (const [k, v] of Object.entries(value!.params)) {
      if (Object.keys(clean).length >= MAX_SHADER_CONTROLS) break;
      if (!SHADER_CONTROL_NAME.test(k) || !isShaderParamValue(v)) continue;
      const u = controlUniformName(k);
      if (SHADER_RESERVED_UNIFORMS.has(u) || seen.has(u)) continue;
      seen.add(u);
      clean[k] = Array.isArray(v) ? [v[0], v[1]] : v;
    }
    if (Object.keys(clean).length) out.params = clean;
  }
  if (custom) {
    out.passes = validPasses.map(p => ({ fragment: p.fragment, ...(p.downsample !== undefined ? { downsample: p.downsample } : {}), ...(p.feedback !== undefined ? { feedback: p.feedback } : {}) }));
    if (Array.isArray(value?.controls)) out.controls = value!.controls.filter(isShaderControl).slice(0, MAX_SHADER_CONTROLS).map(c => c.type === 'vec2' ? { ...c, default: [c.default[0], c.default[1]] } : { ...c });
  }
  return out;
}

function cloneParams(params: Record<string, ShaderParamValue>): Record<string, ShaderParamValue> {
  const out: Record<string, ShaderParamValue> = {};
  for (const [k, v] of Object.entries(params)) out[k] = Array.isArray(v) ? [v[0], v[1]] : v;
  return out;
}

export function cloneShaderLayer(layer: ShaderLayer): ShaderLayer {
  const out: ShaderLayer = { kind: layer.kind, colors: [...layer.colors], speed: layer.speed, scale: layer.scale };
  if (layer.name !== undefined) out.name = layer.name;
  if (layer.enabled !== undefined) out.enabled = layer.enabled;
  if (layer.downsample !== undefined) out.downsample = layer.downsample;
  if (layer.params !== undefined) out.params = cloneParams(layer.params);
  if (layer.passes !== undefined) out.passes = layer.passes.map(p => ({ fragment: p.fragment, ...(p.downsample !== undefined ? { downsample: p.downsample } : {}), ...(p.feedback !== undefined ? { feedback: p.feedback } : {}) }));
  if (layer.controls !== undefined) out.controls = layer.controls.map(c => c.type === 'vec2' ? { ...c, default: [c.default[0], c.default[1]] } : { ...c });
  return out;
}

export function cloneShader(shader: Shader): Shader {
  if (shader.kind === 'stack') return { kind: 'stack', layers: shader.layers.map(cloneShaderLayer) };
  return cloneShaderLayer(shader);
}

export function shaderLayers(shader: Shader | undefined): ShaderLayer[] {
  if (!shader) return [];
  if (shader.kind === 'stack') return shader.layers.map(clampShader);
  return [clampShader(shader)];
}

export function makeShader(layers: ShaderLayer[]): Shader | null {
  if (!layers.length) return null;
  if (layers.length === 1) return cloneShaderLayer(layers[0]);
  return { kind: 'stack', layers: layers.slice(0, MAX_SHADER_LAYERS).map(cloneShaderLayer) };
}

export function shaderControls(layer: ShaderLayer): ShaderControl[] {
  if (layer.kind === 'custom') return layer.controls ?? [];
  return SHADER_PRESETS[layer.kind]?.controls ?? [];
}

export function defaultLayer(kind: ShaderKind): ShaderLayer {
  if (kind === 'custom') {
    return {
      kind: 'custom',
      name: 'Custom GLSL',
      colors: ['#0B0E17', '#5B8CFF'],
      speed: 0.6,
      scale: 1,
      passes: [{ fragment: STARTER_CUSTOM_FRAGMENT }],
      controls: [
        { name: 'warp', label: 'Warp', type: 'float', min: 0, max: 2, step: 0.05, default: 0.8 },
        { name: 'accent', label: 'Accent', type: 'color', default: '#FF7A59' },
      ],
    };
  }
  const meta = SHADER_PRESETS[kind];
  return { kind, colors: [...meta.colors], speed: meta.speed, scale: meta.scale };
}

export function shaderStats(shader: Shader): { layers: number; passes: number; feedback: boolean; fullResPasses: number } {
  const layers = shaderLayers(shader).filter(l => l.enabled !== false);
  let passes = 0, fullResPasses = 0, feedback = false;
  for (const layer of layers) {
    if (layer.kind === 'custom') {
      for (const p of layer.passes ?? []) {
        passes++;
        if ((p.downsample ?? layer.downsample ?? 1) === 1) fullResPasses++;
        if (p.feedback) feedback = true;
      }
    } else {
      const meta = SHADER_PRESETS[layer.kind];
      passes += meta.passes;
      if (meta.feedback) feedback = true;
      if ((layer.downsample ?? 1) === 1) fullResPasses++; // every preset only draws its last pass at full size
    }
  }
  return { layers: layers.length, passes, feedback, fullResPasses };
}

const toLinear = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

// '#RRGGBB[AA]' to straight sRGB [r, g, b, a]; invalid input reads as opaque black.
export function hexToSrgb(hex: string): [number, number, number, number] {
  if (!SHADER_HEX.test(hex)) return [0, 0, 0, 1];
  const byte = (at: number) => parseInt(hex.slice(at, at + 2), 16) / 255;
  return [byte(1), byte(3), byte(5), hex.length === 9 ? byte(7) : 1];
}

// '#RRGGBB[AA]' to linear-light [r, g, b, a]; invalid input reads as opaque black.
export function hexToLinear(hex: string): [number, number, number, number] {
  const [r, g, b, a] = hexToSrgb(hex);
  return [toLinear(r), toLinear(g), toLinear(b), a];
}

// Canvas backing pixels: CSS size × dpr, long edge capped (editor) and never below 1.
export function backingSize(width: number, height: number, dpr: number, cap = Infinity): [number, number] {
  const w = Math.max(0, width) * Math.max(dpr, 0.1), h = Math.max(0, height) * Math.max(dpr, 0.1);
  const k = Math.min(1, cap / Math.max(w, h, 1));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

export function serializeShader(shader: Shader): string {
  if (shader.kind === 'stack') return JSON.stringify({ kind: 'stack', layers: shader.layers.map(clampShader) } satisfies ShaderStack);
  return JSON.stringify(clampShader(shader));
}

export function parseShader(text: string): Shader | null {
  try {
    const value: unknown = JSON.parse(text);
    return isShader(value) ? cloneShader(value) : null;
  } catch { return null; }
}

export function mapShaderColors(shader: Shader, map: (value: string) => string): Shader {
  const mapLayer = (layer: ShaderLayer): ShaderLayer => {
    const out = cloneShaderLayer(layer);
    out.colors = out.colors.map(c => SHADER_TOKEN.test(c) ? map(c) : c);
    if (out.controls) {
      out.controls = out.controls.map(c => c.type === 'color' && SHADER_TOKEN.test(c.default) ? { ...c, default: map(c.default) } : c);
    }
    if (out.params) {
      const next: Record<string, ShaderParamValue> = {};
      for (const [k, v] of Object.entries(out.params)) next[k] = typeof v === 'string' && SHADER_TOKEN.test(v) ? map(v) : v;
      out.params = next;
    }
    return out;
  };
  return shader.kind === 'stack' ? { kind: 'stack', layers: shader.layers.map(mapLayer) } : mapLayer(shader);
}

export function shaderFallback(shader: Shader): string {
  const first = shaderLayers(shader)[0] ?? clampShader(undefined);
  return `linear-gradient(135deg, ${first.colors.join(', ')})`;
}
