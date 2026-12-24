import type { ShaderControl, ShaderLayer, ShaderPass, ShaderPresetKind } from './types.ts';
import { controlUniformName, shaderControls } from './shader.ts';

export const VERTEX_SOURCE = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`;

export const BASE_PRELUDE = `#version 300 es
precision highp float;
uniform float u_time;
uniform float u_delta;
uniform int u_frame;
uniform vec2 u_resolution;
uniform float u_dpr;
uniform vec4 u_mouse;
uniform vec2 u_scroll;
uniform sampler2D u_tex;
uniform int u_has_tex;
uniform int u_tex_media;
uniform vec2 u_tex_size;
uniform vec4 u_tex_rect;
uniform sampler2D u_orig;
uniform int u_has_orig;
uniform int u_orig_media;
uniform vec4 u_orig_rect;
uniform sampler2D u_prev;
uniform sampler2D u_depth_map;
uniform int u_has_depth_map;
uniform vec4 u_media_rect;
uniform int u_pass;
uniform vec4 u_colors[4];
uniform int u_count;
uniform float u_scale;
uniform int u_output_srgb;
out vec4 fragColor;
float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; } return v / 0.9375; }
vec4 col(int i) { if (i <= 0) return u_colors[0]; if (i == 1) return u_colors[1]; if (i == 2) return u_colors[2]; return u_colors[3]; }
vec4 ramp(float t, int first) {
  float n = float(u_count - 1 - first);
  if (n < 0.5) return col(first);
  float x = clamp(t, 0.0, 1.0) * n, i = min(floor(x), n - 1.0);
  return mix(col(first + int(i)), col(first + int(i) + 1), x - i);
}
vec3 srgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 toLinear(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec4 sampleMapped(sampler2D tex, vec2 uv, vec4 rect, int isMedia) {
  vec2 t = (uv - rect.xy) / rect.zw;
  if (t.x < 0.0 || t.x > 1.0 || t.y < 0.0 || t.y > 1.0) return vec4(0.0);
  vec2 shrink = vec2(textureSize(tex, 0)) / max(abs(rect.zw) * u_resolution, vec2(1.0));
  vec4 s = textureLod(tex, vec2(t.x, 1.0 - t.y), max(0.0, log2(max(shrink.x, shrink.y)) - 0.35));
  return isMedia != 0 ? vec4(s.rgb * s.a, s.a) : s;
}
vec4 sampleTex(vec2 uv) { return u_has_tex == 0 ? vec4(0.0) : sampleMapped(u_tex, uv, u_tex_rect, u_tex_media); }
vec4 sampleOrig(vec2 uv) { return u_has_orig == 0 ? vec4(0.0) : sampleMapped(u_orig, uv, u_orig_rect, u_orig_media); }
vec4 samplePrev(vec2 uv) { return texture(u_prev, vec2(clamp(uv.x, 0.0, 1.0), 1.0 - clamp(uv.y, 0.0, 1.0))); }
float sampleDepth(vec2 uv) {
  if (u_has_depth_map != 0) {
    vec2 t = clamp((uv - u_media_rect.xy) / max(abs(u_media_rect.zw), vec2(1e-4)), 0.0, 1.0);
    return texture(u_depth_map, vec2(t.x, 1.0 - t.y)).r;
  }
  vec2 p = (uv - 0.5) * u_resolution / min(u_resolution.x, u_resolution.y);
  // On a bare frame, raise the same disc that baseSample draws into a ball.
  if (u_has_orig == 0) { vec2 o = (p - vec2(0.12, -0.04)) / 0.31; return 0.10 + 0.85 * sqrt(max(1.0 - dot(o, o), 0.0)); }
  float r = length(p - vec2(0.08, -0.02));
  return smoothstep(0.62, 0.04, r) * 0.85 + 0.08 * (1.0 - uv.y);
}
vec3 sampleNormal(vec2 uv, float strength) {
  vec2 e = max(vec2(1.5) / u_resolution, vec2(0.0025));
  float tl = sampleDepth(uv + vec2(-e.x, -e.y)), t = sampleDepth(uv + vec2(0.0, -e.y)), tr = sampleDepth(uv + vec2(e.x, -e.y));
  float l  = sampleDepth(uv + vec2(-e.x,  0.0)),                                       r = sampleDepth(uv + vec2(e.x,  0.0));
  float bl = sampleDepth(uv + vec2(-e.x,  e.y)), b = sampleDepth(uv + vec2(0.0,  e.y)), br = sampleDepth(uv + vec2(e.x,  e.y));
  float gx = (-3.0 * tl + 3.0 * tr - 10.0 * l + 10.0 * r - 3.0 * bl + 3.0 * br) / 32.0;
  float gy = (-3.0 * tl - 10.0 * t - 3.0 * tr + 3.0 * bl + 10.0 * b + 3.0 * br) / 32.0;
  return normalize(vec3(-gx * strength, -gy * strength, 1.0));
}
// The layer below, or a lit disc on a gradient when an effect sits on a bare frame.
vec4 baseSample(vec2 uv) {
  if (u_has_orig != 0) return sampleOrig(uv);
  vec2 p = (uv - 0.5) * u_resolution / min(u_resolution.x, u_resolution.y);
  float r = length(p - vec2(0.12, -0.04)), px = 1.5 / min(u_resolution.x, u_resolution.y);
  vec4 sky = ramp(0.55 * smoothstep(-0.7, 0.8, p.y + 0.10 * sin(p.x * 4.0) + 0.25 * p.x), 0);
  vec4 disc = ramp(1.0 - 0.75 * smoothstep(-0.32, 0.34, p.y + 0.4 * p.x), 0);
  return mix(sky, disc, smoothstep(0.31 + px, 0.31 - px, r));
}
`;

export const POSTLUDE = `
void main() {
  vec2 px = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y);
  vec2 uv = px / u_resolution;
  vec2 q = (px - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);
  vec4 c = shade(uv, q);
  if (u_output_srgb == 0) {
    fragColor = c;
  } else {
    vec3 rgb = c.a > 0.0 ? srgb(c.rgb / c.a) : vec3(0.0);
    rgb += (hash(gl_FragCoord.xy + fract(u_time) * 61.0) - 0.5) / 255.0;
    fragColor = vec4(clamp(rgb, 0.0, 1.0) * c.a, clamp(c.a, 0.0, 1.0));
  }
}
`;

function controlDeclarations(controls: ShaderControl[]): string {
  if (!controls.length) return '';
  return `${controls.map(c => {
    const name = controlUniformName(c.name);
    if (c.type === 'float') return `uniform float ${name};`;
    if (c.type === 'color') return `uniform vec4 ${name};`;
    if (c.type === 'bool') return `uniform bool ${name};`;
    return `uniform vec2 ${name};`;
  }).join('\n')}\n`;
}

export function isRawGlsl(fragment: string): boolean {
  return /^\s*#version\s+300\s+es\b/.test(fragment);
}

export function buildFragmentSource(fragment: string, controls: ShaderControl[]): { source: string; preludeLines: number; raw: boolean } {
  if (isRawGlsl(fragment)) {
    return { source: fragment.trimStart(), preludeLines: 0, raw: true };
  }
  const head = `${BASE_PRELUDE}${controlDeclarations(controls)}vec4 shade(vec2 uv, vec2 q);\n`;
  const preludeLines = head.split('\n').length - 1;
  return { source: `${head}${fragment}\n${POSTLUDE}`, preludeLines, raw: false };
}

export function formatGlslLog(log: string, preludeLines: number): string {
  const clean = log.replace(/\0/g, '').trim();
  if (!preludeLines) return clean || 'Shader compilation failed';
  return clean.replace(/(ERROR|WARNING):\s*(\d+):(\d+):/g, (_, level: string, src: string, line: string) => {
    const adjusted = Math.max(1, Number(line) - preludeLines);
    return `${level}: ${src}:${adjusted}:`;
  });
}

// Shared by the presets only, so custom GLSL can define these names itself.
const LIB = `const float TAU = 6.2831853;
vec4 pick(int i) { return col(min(i, u_count - 1)); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
vec2 rand2(vec2 p) {
  uvec2 v = uvec2(ivec2(floor(p))) * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= v >> 16u;
  return vec2(v) / 4294967295.0;
}
vec2 spin(vec2 i, float t) { vec2 r = rand2(i); float a = r.x * TAU + t * (0.6 + 0.8 * r.y); return vec2(cos(a), sin(a)); }
// Gradient noise whose gradients rotate with t. Returns (value, d/dx, d/dy).
vec3 flow(vec2 p, float t) {
  vec2 i = floor(p), f = p - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0), du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = spin(i, t), gb = spin(i + vec2(1.0, 0.0), t), gc = spin(i + vec2(0.0, 1.0), t), gd = spin(i + 1.0, t);
  float a = dot(ga, f), b = dot(gb, f - vec2(1.0, 0.0)), c = dot(gc, f - vec2(0.0, 1.0)), d = dot(gd, f - 1.0);
  return vec3(a + u.x * (b - a) + u.y * (c - a) + u.x * u.y * (a - b - c + d),
    ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd) + du * (u.yx * (a - b - c + d) + vec2(b, c) - a));
}
vec2 mirror(vec2 uv) { return clamp(1.0 - abs(1.0 - abs(uv)), 0.001, 0.999); }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float bayer(vec2 p) {
  ivec2 c = ivec2(p) & 3;
  int m = ((c.x ^ c.y) & 1) << 3 | (c.y & 1) << 2 | ((c.x ^ c.y) & 2) | (c.y & 2) >> 1;
  return (float(m) + 0.5) / 16.0;
}
float grain(float amount) { return 1.0 + (hash(gl_FragCoord.xy + floor(fract(u_time) * 24.0) * 17.0) - 0.5) * 2.0 * amount; }
// Filmic shoulder: leaves the palette alone below ~0.5 and rolls highlights off to white.
vec3 film(vec3 c) {
  c = max(c, 0.0);
  float v = max(c.r, max(c.g, c.b));
  if (v <= 0.5) return c;
  float m = 0.5 + 0.5 * (1.0 - exp(-(v - 0.5) * 2.0));
  return mix(c * m / v, vec3(m), smoothstep(1.0, 6.0, v) * 0.85);
}
// Red-to-violet weights for k in 0..1, used to smear a lens across the spectrum.
vec3 spectrum(float k) { vec3 d = (vec3(k) - vec3(0.12, 0.5, 0.88)) * 4.4; return exp(-d * d); }
vec3 stars(vec2 p, float t) {
  vec2 id = floor(p), r = rand2(id), o = rand2(id + 91.0) * 0.7 + 0.15;
  float px = length(fwidth(p)), m = step(0.965, r.x), size = max(0.07, 0.7 * px);
  float d = length(p - id - o);
  return mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.9, 0.78), r.y) * m * smoothstep(size, 0.0, d) * (0.15 + 0.85 * pow(r.y, 4.0)) * (0.8 + 0.2 * sin(t * 3.0 + r.y * 40.0));
}
`;

const BLUR = `vec4 gauss(vec2 uv, vec2 dir, float sigma, bool source) {
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = -8; i <= 8; i++) {
    float x = float(i) * max(1.0, sigma * 0.36), w = exp(-x * x / (2.0 * sigma * sigma));
    vec2 at = mirror(uv + dir * x / u_resolution);
    sum += (source ? baseSample(at) : sampleTex(at)) * w; total += w;
  }
  return sum / total;
}
`;

// Gentle highlight roll-off for photos: values under 0.8 stay exactly as shot.
const SHOULDER = `vec3 shoulder(vec3 c) { c = max(c, 0.0); return mix(c, 1.0 - 0.2 * exp(-(c - 0.8) * 5.0), step(0.8, c)); }
`;

const RAYS = `vec2 lightAt() { return u_origin + (u_mouse.xy - 0.5) * 0.5; }
vec2 toQ(vec2 uv) { return (uv - 0.5) * u_resolution / min(u_resolution.x, u_resolution.y); }
float clouds(vec2 q) {
  vec2 p = q * vec2(1.7, 3.6) / u_scale + vec2(u_time * 0.05, 0.0);
  float n = fbm(p + 1.4 * fbm(p * 0.8 + 4.0) + 8.0);
  return smoothstep(0.42, 0.72, n) * smoothstep(0.24, -0.10, q.y);
}
// Three ridge lines: x = coverage, y = haze (1 far, 0 near).
vec2 ridges(vec2 q) {
  vec2 hit = vec2(0.0);
  float px = 1.2 / min(u_resolution.x, u_resolution.y);
  for (int i = 0; i < 3; i++) {
    float k = float(i), top = 0.27 + 0.085 * k - (0.26 - 0.05 * k) * (fbm(vec2(q.x * (1.3 + 0.7 * k) + k * 13.7 + 2.0, k * 5.0)) - 0.42);
    float m = smoothstep(-px, px, q.y - top);
    hit = mix(hit, vec2(1.0, (1.0 - 0.45 * k) * (0.7 + 0.3 * exp(-(q.y - top) * 12.0))), m);
  }
  return hit;
}
`;

const NEON = `vec4 scene(vec2 uv) {
  if (u_has_orig != 0) return baseSample(uv);
  vec2 q = (uv - 0.5) * u_resolution / min(u_resolution.x, u_resolution.y);
  float px = 1.5 / min(u_resolution.x, u_resolution.y), t = u_time * 0.3;
  vec2 o = q - vec2(-0.06, -0.02), shift = vec2(0.045 * cos(t + 0.6), 0.055 * sin(t + 0.9));
  float disc = smoothstep(0.29 + px, 0.29 - px, length(o)), moon = smoothstep(0.283 + 0.02, 0.283 - px, length(o - shift));
  vec3 c = col(0).rgb * (0.55 + 0.9 * uv.y) + pick(1).rgb * 0.05 * exp(-dot(o, o) * 3.0);
  return vec4(c * (1.0 - 0.75 * disc) + pick(3).rgb * disc * (1.0 - moon) * 1.6, 1.0);
}
`;

const LENS = `const float MAX_R = 0.052;
float blur(vec2 uv) {
  vec2 asp = u_resolution / min(u_resolution.x, u_resolution.y), d = (uv - vec2(u_mouse.x, u_focus + u_mouse.y - 0.5)) * asp;
  return u_tiltShift ? smoothstep(0.07, 0.42, abs(d.y)) : smoothstep(0.14, 0.62, length(d));
}
// Rounded six-blade iris.
float blade(float a) { return mix(1.0, 0.8660254 / cos(mod(a + 0.26, 1.0471976) - 0.5235988), 0.32); }
`;

// World space shared by both relight passes: q across the frame, depth raised to RELIEF, a key lamp above it.
const RELIEF = `const float RELIEF = 0.30;
vec2 unit() { return min(u_resolution.x, u_resolution.y) / u_resolution; }
vec2 vogel(float i, float n) { float a = i * 2.399963; return vec2(cos(a), sin(a)) * sqrt((i + 0.5) / n); }
float held() { return smoothstep(0.005, 0.04, length(u_mouse.xy - 0.5)); }
vec3 keyAt() {
  vec2 orbit = vec2(0.5 + 0.34 * cos(u_time * 0.65), 0.36 + 0.22 * sin(u_time * 0.48));
  return vec3((mix(orbit, u_mouse.xy, held()) - 0.5) / unit(), 0.36 + 0.62 * u_elevation);
}
`;

// 5x7 glyphs, one string per row. The tonal ramp comes first, roughly sparse to dense, then the four contour strokes.
const ASCII_GLYPHS = [
  '..... ..... ..... ..... ..... ..... .....',
  '..... ..... ..... ..... ..... ..#.. .....',
  '..... ..... ..#.. ..... ..... ..#.. .....',
  '..... ..... ..... .###. ..... ..... .....',
  '..... ..#.. ..... ..#.. ..#.. .#... .....',
  '..... ..... ..#.. .###. ..#.. ..... .....',
  '..... ..#.. ..... .##.. ..#.. ..#.. .###.',
  '..... ..... #...# .#.#. ..#.. .#.#. #...#',
  '..... ..... .###. #.... #.... #...# .###.',
  '..... ..... .###. ....# .#### #...# .####',
  '#.... #.... #.##. ##..# #...# #...# ####.',
  '.#### #.... #.... .###. ....# ....# ####.',
  '#...# #..#. #.#.. ##... #.#.. #..#. #...#',
  '.###. #...# #...# .###. #...# #...# .###.',
  '.###. #...# #..## #.#.# ##..# #...# .###.',
  '.#.#. .#.#. ##### .#.#. ##### .#.#. .#.#.',
  '#...# #...# #.#.# #.#.# #.#.# ##.## #...#',
  '.###. #...# #.### #.#.# #.### #.... .####',
  '#...# ##.## ##### #.#.# #.#.# #...# #...#',
  '####. #...# #...# ####. #...# #...# ####.',
  '..#.. ..#.. ..#.. ..#.. ..#.. ..#.. ..#..',
  '....# ....# ...#. ..#.. .#... #.... #....',
  '..... ..... ..... ##### ..... ..... .....',
  '#.... #.... .#... ..#.. ...#. ....# ....#',
].map(g => g.replaceAll(' ', ''));
const ASCII_STEPS = ASCII_GLYPHS.length - 4;
const glyphBits = (g: string) => {
  const word = (from: number) => [...g.slice(from, from + 32)].reduce((bits, c, i) => c === '#' ? bits + 2 ** i : bits, 0);
  return `uvec2(${word(0)}u, ${word(32)}u)`;
};

// 24 built-in presets: 4 original (bit-compatible), then generative fills and image/video effects.
export const PRESET_PASSES: Record<ShaderPresetKind, ShaderPass[]> = {
  // 1. Original Mesh
  mesh: [{
    fragment: `vec4 shade(vec2 uv, vec2 q) {
  vec2 ext = 0.5 * u_resolution / min(u_resolution.x, u_resolution.y);
  float t = u_time * 0.35;
  vec2 p = q / u_scale;
  p += 0.22 * (vec2(fbm(p * 1.3 + vec2(t * 0.4, -t * 0.3)), fbm(p * 1.3 + vec2(5.2 - t * 0.3, 1.7 + t * 0.4))) - 0.5);
  vec4 acc = vec4(0.0); float total = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i >= u_count) break;
    float k = float(i);
    vec2 c = ext * 0.85 / u_scale * vec2(sin(t * (0.9 + 0.23 * k) + k * 2.4), cos(t * (0.7 + 0.31 * k) + k * 1.9 + 0.6));
    vec2 d = p - c;
    float w = 1.0 / pow(dot(d, d) + 0.04, 1.6);
    acc += col(i) * w; total += w;
  }
  return acc / total;
}`,
  }],

  // 2. Original Grain
  grain: [{
    fragment: `vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 0.25;
  vec2 p = q / u_scale;
  float g = dot(uv - 0.5, normalize(vec2(1.0, 1.0))) * 1.1 + 0.5;
  g += 0.22 * (fbm(p * 1.1 + vec2(t, -t * 0.7)) - 0.5) + 0.05 * sin(t * 2.0);
  // Averaging a short run of the ramp rounds its corners, so no crease shows at a colour stop.
  vec4 c = vec4(0.0);
  for (int i = -3; i <= 3; i++) c += ramp(g + float(i) * 0.045, 0) * (4.0 - abs(float(i))) / 16.0;
  float grain = hash(floor(gl_FragCoord.xy) + floor(u_time * 24.0) * vec2(37.0, 91.0)) - 0.5;
  return vec4(max(c.rgb * (1.0 + grain * 0.22), 0.0), c.a);
}`,
  }],

  // 3. Original Waves
  waves: [{
    fragment: `vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 0.5;
  float x = q.x / u_scale;
  vec4 c = col(0);
  for (int k = 1; k < 6; k++) {
    float f = float(k);
    float edge = f / 6.0 + 0.07 * sin(x * (2.1 + 0.5 * f) + t * (0.8 + 0.15 * f) + f * 1.3) + 0.035 * sin(x * (4.3 - 0.4 * f) - t * (1.1 - 0.1 * f) + f * 2.7);
    float soft = 0.035 + 0.01 * f;
    vec4 band = ramp(f / 5.0, 0);
    band.rgb *= 0.88 + 0.12 * smoothstep(0.0, 0.1, uv.y - edge);
    c = mix(c, band, smoothstep(edge - soft, edge + soft, uv.y));
  }
  return c;
}`,
  }],

  // 4. Original Dots (keep 'mat2 r = mat2' signature tested in render.test.ts)
  dots: [{
    fragment: `vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 0.6;
  float cell = 0.055 * u_scale;
  mat2 r = mat2(0.8660, 0.5, -0.5, 0.8660);
  vec2 g = r * q / cell;
  vec2 id = floor(g), local = fract(g) - 0.5;
  vec2 centre = (id + 0.5) * cell;
  float wave = 0.5 + 0.5 * sin(dot(centre, vec2(3.1, 2.2)) * 2.2 - t * 1.6);
  float f = clamp(0.65 * wave + 0.55 * (fbm(centre * 2.2 + vec2(t * 0.25, -t * 0.2)) - 0.25), 0.0, 1.0);
  float radius = mix(0.06, 0.47, f);
  float aa = 1.0 / (cell * min(u_resolution.x, u_resolution.y));
  float m = 1.0 - smoothstep(radius - aa, radius + aa, length(local));
  vec4 ink = ramp(noise(centre * 1.7 + 3.0 + t * 0.1), 1);
  return mix(col(0), ink, m);
}`,
  }],

  // 5. Aurora — curtains extruded through a stack of sky planes, then composited over stars
  aurora: [
    {
      downsample: 0.5,
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 0.3;
  vec2 p = vec2(q.x, -q.y) / u_scale;
  vec3 rd = normalize(vec3(p.x + (u_mouse.x - 0.5) * 0.12, p.y * 0.85 + 0.6, 1.1));
  if (rd.y <= 0.10) return vec4(0.0, 0.0, 0.0, 1.0);
  float jitter = ign(gl_FragCoord.xy), freq = 0.20 + 0.085 * u_curtains;
  // Near the horizon one step crosses a whole ray, which would read as speckle.
  float near = smoothstep(0.20, 0.42, rd.y);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 40; i++) {
    float k = (float(i) + jitter) / 40.0;
    vec2 g = rd.xz * ((1.0 + 1.5 * k) / rd.y) + vec2(t * 0.12, 0.0);
    vec3 bend = flow(g * freq * 1.9 + 4.7, t * 0.8);
    vec3 n = flow(g * freq + 0.28 * bend.yz, t * 0.55);
    float sheet = abs(n.x + 0.05) / (length(n.yz) * freq + 0.05);
    float rays = 0.35 + 0.65 * smoothstep(-0.35, 0.45, near * flow(g * 5.5 + bend.yz * 0.6, t * 2.2).x);
    float glow = exp(-sheet * sheet * (14.0 + 61.0 * near)) * rays + 0.12 * exp(-sheet * 4.5);
    float profile = smoothstep(0.0, 0.07, k) * exp(-k * (2.4 + 2.2 * (1.0 - rays)));
    acc += ramp(k * 1.25, 1).rgb * glow * profile * exp(-0.16 * g.y) * smoothstep(0.10, 0.32, rd.y);
  }
  return vec4(acc * 0.19, 1.0);
}`,
    },
    {
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  // A 4x4 box of half-res texels cancels the march's ordered jitter.
  vec3 a = vec3(0.0);
  for (int i = 0; i < 16; i++) a += sampleTex(mirror(uv + (vec2(i & 3, i >> 2) - 1.5) * 2.0 / u_resolution)).rgb;
  a *= u_intensity / 16.0;
  vec3 sky = col(0).rgb * (0.55 + 0.9 * uv.y) + pick(2).rgb * 0.035 * uv.y * uv.y;
  sky += stars(q * 95.0, u_time) * (1.0 - 0.75 * uv.y) * exp(-luma(a) * 6.0);
  return vec4(film(sky + a) * grain(0.035), 1.0);
}`,
    },
  ],

  // 6. Nebula — curl-advected dust (half res), lit by a light marched through its own density
  nebula: [
    {
      downsample: 0.5,
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 0.25;
  vec2 p = q * 1.25 / u_scale + (u_mouse.xy - 0.5) * 0.12, v = p;
  float f = 0.8, amp = 0.42;
  for (int i = 0; i < 4; i++) {
    vec3 n = flow(v * f + float(i) * 7.31, t * (1.0 + 0.3 * float(i)));
    v += vec2(n.z, -n.y) * amp / f;
    f *= 1.9; amp *= 0.72;
  }
  float cloud = 0.0, veil = 0.0, a = 0.62;
  vec2 o = v * 1.05 + 3.0;
  for (int i = 0; i < 6; i++) {
    float n = flow(o, t).x;
    cloud += a * n; veil += a * (1.0 - 2.4 * abs(n));
    o = rot(0.9) * o * 2.03 + 5.7; a *= 0.52;
  }
  return vec4(smoothstep(-0.30, 0.52, cloud), clamp(veil * 0.75, 0.0, 1.0), 0.5 + flow(p * 0.7 + 11.0, t).x, 1.0);
}`,
    },
    {
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  vec2 asp = u_resolution / min(u_resolution.x, u_resolution.y);
  vec2 light = vec2(0.64 + 0.05 * sin(u_time * 0.4), 0.42 + 0.04 * cos(u_time * 0.31)) + (u_mouse.xy - 0.5) * 0.25;
  vec3 s = sampleTex(uv).rgb;
  float d = pow(s.r, u_contrast) * u_density, tau = 0.0, j = ign(gl_FragCoord.xy);
  vec2 ray = (light - uv) / 16.0;
  for (int i = 0; i < 16; i++) tau += pow(sampleTex(mirror(uv + ray * (float(i) + j))).r, u_contrast);
  float dist = length((light - uv) * asp) / u_scale;
  float lit = exp(-tau * 0.20 * u_density * smoothstep(0.0, 0.5, dist)) / (0.10 + dist * dist * 5.0);
  vec3 cool = pick(1).rgb, warm = pick(2).rgb, core = pick(3).rgb;
  vec3 c = col(0).rgb + cool * d * d * (0.22 + 1.7 * s.g * s.g) * (0.4 + 1.3 * s.b);
  c += mix(warm, core, smoothstep(1.5, 8.0, lit)) * lit * (0.012 + d * (0.20 + 0.70 * s.g * s.g));
  c *= 1.0 - 0.55 * smoothstep(0.45, 1.0, s.r) * (1.0 - s.g) * smoothstep(0.05, 0.4, dist);
  c += core * (0.9 * exp(-dist * 26.0) + 5.0 * exp(-dist * dist * 9000.0));
  c += stars(q * 80.0, u_time) * exp(-d * 4.0);
  return vec4(film(c) * grain(0.05), 1.0);
}`,
    },
  ],

  // 7. Liquid Warp — satin fluid: curl-warped height field under studio softboxes
  liquid: [{
    fragment: `${LIB}
// flow() with a septic fade. The warp follows noise gradients, so a quintic fade creases the gloss along the lattice.
vec3 silk(vec2 p, float t) {
  vec2 i = floor(p), f = p - i, g = f * (1.0 - f);
  vec2 u = f * f * f * f * (35.0 + f * (-84.0 + f * (70.0 - 20.0 * f))), du = 140.0 * g * g * g;
  vec2 ga = spin(i, t), gb = spin(i + vec2(1.0, 0.0), t), gc = spin(i + vec2(0.0, 1.0), t), gd = spin(i + 1.0, t);
  float a = dot(ga, f), b = dot(gb, f - vec2(1.0, 0.0)), c = dot(gc, f - vec2(0.0, 1.0)), d = dot(gd, f - 1.0);
  return vec3(a + u.x * (b - a) + u.y * (c - a) + u.x * u.y * (a - b - c + d),
    ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd) + du * (u.yx * (a - b - c + d) + vec2(b, c) - a));
}
float surf(vec2 p, float t) {
  vec3 a = silk(p * 0.55, t);
  p += u_warp * 0.55 * vec2(a.z, -a.y);
  vec3 b = silk(p * 0.8 + 3.7, t * 1.3);
  p += u_warp * 0.26 * vec2(b.z, -b.y);
  float h = silk(vec2(0.55, 1.15) * (rot(0.55) * p) - 5.0, t).x;
  return h * 0.9 + 0.05 * sin(h * 13.0 + a.x * 5.0);
}
vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 0.35, e = 0.006;
  vec2 p = q * 1.35 / u_scale + (u_mouse.xy - 0.5) * 0.1;
  float h = surf(p, t);
  vec3 n = normalize(vec3(-vec2(surf(p + vec2(e, 0.0), t) - h, surf(p + vec2(0.0, e), t) - h) / e * 0.9, 1.0));
  vec3 r = reflect(vec3(0.0, 0.0, -1.0), n);
  float key = dot(n, normalize(vec3(-0.45, -0.60, 0.66))), wrap = smoothstep(-0.25, 1.0, key);
  vec3 body = mix(col(0).rgb, pick(1).rgb, smoothstep(0.10, 0.62, wrap));
  body = mix(body, pick(2).rgb, smoothstep(0.50, 0.95, wrap));
  float gloss = pow(max(key, 0.0), 14.0), hot = pow(max(key, 0.0), 90.0);
  float kick = pow(max(dot(n, normalize(vec3(0.75, 0.45, 0.42))), 0.0), 7.0);
  float fres = pow(1.0 - clamp(n.z, 0.0, 1.0), 2.5);
  vec3 pearl = 0.6 + 0.4 * cos(TAU * (vec3(0.02, 0.12, 0.26) + r.x * 0.45 + h * 0.8));
  vec3 c = body * (0.12 + 0.62 * wrap * wrap);
  c += pick(3).rgb * (gloss * 0.42 + hot * 0.7) * (0.3 + 1.4 * u_sheen);
  c += pick(1).rgb * kick * 0.9 + mix(pick(1).rgb, pick(2).rgb, 0.5) * pearl * (fres * 1.6 + 0.35 * wrap) * u_sheen;
  return vec4(film(c) * grain(0.03), 1.0);
}`,
  }],

  // 8. 3D Glass Blob — entry + exit refraction with per-channel IOR over a lit backdrop, softbox reflections
  'sdf-glass': [{
    fragment: `${LIB}
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float map(vec3 p) {
  float t = u_time * 0.7;
  float d = length(p - vec3(-0.24 + 0.08 * sin(t * 0.9), 0.10 * cos(t * 0.7), 0.0)) - 0.36;
  d = smin(d, length(p - vec3(0.28 + 0.06 * cos(t * 0.8), 0.14 * sin(t * 0.6 + 0.6), 0.10 * sin(t * 0.5))) - 0.30, 0.42);
  d = smin(d, length(p - vec3(0.02 + (u_mouse.x - 0.5) * 0.4, -0.26 - (u_mouse.y - 0.5) * 0.3 + 0.05 * sin(t), 0.08)) - 0.22, 0.38);
  return d;
}
vec3 normalAt(vec3 p) {
  vec2 e = vec2(0.0015, -0.0015);
  return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
}
vec3 backdrop(vec2 p) {
  vec3 c = col(0).rgb * (0.7 + 0.5 * exp(-dot(p, p) * 0.9));
  vec2 o = p - vec2(0.42, 0.30);
  float r = length(o), px = 1.7 / min(u_resolution.x, u_resolution.y);
  vec3 orb = mix(pick(2).rgb, pick(1).rgb, smoothstep(-0.75, 0.55, o.y + o.x * 0.35));
  c += orb * 0.22 * exp(-max(r - 0.78, 0.0) * 2.6);
  return mix(c, orb, smoothstep(0.78 + px, 0.78 - px, r));
}
vec3 studio(vec3 d) {
  float top = smoothstep(0.0, 0.10, 0.42 - abs(d.x + 0.30)) * smoothstep(0.0, 0.10, 0.20 - abs(d.y - 0.66));
  float side = smoothstep(0.0, 0.05, 0.07 - abs(d.x - 0.80)) * smoothstep(0.0, 0.25, 0.62 - abs(d.y));
  return pick(3).rgb * (top * 2.6 + side * 1.7) * step(-0.35, d.z) + mix(col(0).rgb, pick(2).rgb, 0.25) * (0.35 + 0.35 * d.y);
}
vec4 shade(vec2 uv, vec2 q) {
  vec2 p = vec2(q.x, -q.y) / u_scale;
  vec3 ro = vec3(0.0, 0.0, 2.6), rd = normalize(vec3(p, -1.9));
  float px = 1.0 / (min(u_resolution.x, u_resolution.y) * u_scale * 1.9);
  float s = 1.2, near = 1e3, at = 0.0;
  for (int i = 0; i < 44; i++) {
    float d = map(ro + rd * s);
    if (d < near) { near = d; at = s; }
    if (d < 0.0008) { near = 0.0; break; } // a hit is full coverage; its leftover distance would draw contour rings
    if (s > 4.0) break;
    s += d;
  }
  vec2 wall = (ro + rd * ((ro.z + 1.0) / -rd.z)).xy;
  vec3 back = backdrop(wall);
  float cover = 1.0 - smoothstep(0.0, 1.5 * px * at, near);
  if (cover <= 0.0) return vec4(film(back) * grain(0.03), 1.0);
  vec3 pos = ro + rd * at, n = normalAt(pos), v = -rd;
  float cosT = clamp(dot(n, v), 0.0, 1.0);
  float fres = 0.04 + 0.96 * pow(1.0 - cosT, 5.0);
  vec3 through = vec3(0.0);
  vec3 inner = refract(rd, n, 1.0 / 1.45);
  float w = 0.04;
  for (int i = 0; i < 24; i++) { float d = -map(pos + inner * w); if (d < 0.0004) break; w += d * 1.15 + 0.0004; }
  vec3 outPos = pos + inner * w, m = -normalAt(outPos);
  for (int ch = 0; ch < 3; ch++) {
    float ior = 1.45 + (float(ch) - 1.0) * 0.045 * u_refract;
    vec3 bent = refract(rd, n, 1.0 / ior), o = refract(bent, m, ior);
    float cosI = dot(bent, m), pass = smoothstep(0.0, 0.22, 1.0 - ior * ior * (1.0 - cosI * cosI)) * smoothstep(-0.05, -0.30, o.z);
    vec3 seen = studio(reflect(bent, m));
    if (pass > 0.0) seen = mix(seen, backdrop((outPos + o * ((outPos.z + 1.0) / -o.z)).xy), pass);
    through[ch] = seen[ch];
  }
  through *= exp(-w * 0.55 * (1.0 - 0.75 * normalize(pick(1).rgb + 0.35)));
  vec3 thin = 0.5 + 0.5 * cos(TAU * (vec3(0.0, 0.33, 0.67) + cosT * 1.7));
  vec3 refl = studio(reflect(rd, n));
  vec3 c = through * (1.0 - fres) + refl * (fres + 0.22 * u_gloss);
  c += thin * pick(3).rgb * pow(1.0 - cosT, 2.6) * 0.34 * u_refract;
  return vec4(film(mix(back, c, cover)) * grain(0.03), 1.0);
}`,
  }],

  // 9. Glow Grid — bevelled tiles grazed by travelling lights; unlit tiles stay almost black
  'grid-glow': [{
    fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 0.6, k = u_cells / u_scale;
  vec2 g = q * k, id = floor(g), f = fract(g) - 0.5;
  vec2 rnd = rand2(id);
  float px = k / min(u_resolution.x, u_resolution.y);
  vec2 b = abs(f) - 0.33;
  float d = length(max(b, 0.0)) + min(max(b.x, b.y), 0.0) - 0.13;
  float tile = 1.0 - smoothstep(-px, px, d);
  vec2 dir = length(max(b, 0.0)) > 0.0 ? normalize(max(b, 0.0)) : (b.x > b.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  float bevel = smoothstep(-0.075, 0.0, d);
  vec3 n = normalize(vec3(sign(f) * dir * bevel * 1.5 + (rnd - 0.5) * 0.22, 1.0));
  vec2 ext = 0.5 * u_resolution / min(u_resolution.x, u_resolution.y);
  vec3 c = col(0).rgb * mix(0.25, 0.6 + 0.4 * rnd.x, tile);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    vec2 lp = i == 2 ? (u_mouse.xy - 0.5) * 2.0 * ext : ext * vec2(0.78 * sin(t * (0.43 + 0.16 * fi) + fi * 2.6 - 0.7), 0.72 * cos(t * (0.37 + 0.12 * fi) + fi * 2.1 + 0.5));
    vec3 l = vec3(lp - q, 0.15);
    float r2 = dot(l, l), power = (i == 2 ? 0.35 + 0.5 * u_mouse.z : 1.0 - 0.35 * fi) * u_glow;
    l /= sqrt(r2);
    vec3 tint = i == 1 ? pick(1).rgb : pick(2).rgb;
    float att = 0.115 / (r2 + 0.035);
    float spec = pow(max(dot(n, normalize(l + vec3(0.0, 0.0, 1.0))), 0.0), mix(60.0, 18.0, rnd.y));
    c += tint * power * att * tile * (0.16 * max(dot(n, l), 0.0) + spec * (0.45 + 3.2 * bevel));
    c += tint * power * att * att * (1.0 - tile) * 0.10;
  }
  return vec4(film(c) * grain(0.04), 1.0);
}`,
  }],

  // 10. Caustics — solves the refracted light map of a wave surface; brightness is 1 / |Jacobian|
  caustics: [{
    fragment: `${LIB}
// Distance to the nearest cell wall: refracted light piles up on the walls and flares where they meet.
float web(vec2 p, float t) {
  vec2 i = floor(p), f = p - i;
  float a = 9.0, b = 9.0, c = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y), r = rand2(i + g);
    float d = length(g + 0.5 + 0.42 * sin(t * (0.7 + 0.6 * r.y) + TAU * r) - f);
    if (d < a) { c = b; b = a; a = d; } else if (d < b) { c = b; b = d; } else c = min(c, d);
  }
  return 0.045 / (b - a + 0.045) * (0.35 + 0.65 * exp(-(c - a) * 3.0)) + 0.28 * exp(-(c - a) * 14.0) + 0.10 * a * a;
}
vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 1.1;
  vec2 p = q * 3.4 / u_scale + (u_mouse.xy - 0.5) * 0.3;
  p.y *= 1.35 - 0.35 * uv.y;
  vec3 n = flow(p * 0.75, t * 0.7), m = flow(p * 1.7 + 5.0, t);
  vec2 w = p + 0.17 * n.yz + 0.07 * m.yz;
  vec2 split = n.yz * 0.020;
  vec3 near = vec3(web(w + split, t), web(w, t), web(w - split, t));
  float far = web(w * 0.57 + 9.0, t * 0.8);
  vec3 lit = pow(near, vec3(u_sharpness * 0.8)) * (0.55 + 0.9 * smoothstep(-0.4, 0.5, m.x)) + 0.5 * pow(far, u_sharpness * 0.55);
  vec2 s = uv - vec2(0.62, 0.05);
  float sun = exp(-dot(s, s) * 1.9);
  vec3 water = mix(col(0).rgb, pick(1).rgb, 0.04 + 0.85 * sun + 0.18 * n.x);
  vec3 c = water + mix(pick(1).rgb, pick(2).rgb, clamp(lit * 1.3, 0.0, 1.0)) * lit * (0.18 + 1.0 * sun);
  return vec4(film(c) * grain(0.03), 1.0);
}`,
  }],

  // 11. Fluted Glass — frosted copy at quarter res, then cylindrical lenses with spectral dispersion
  'fluted-glass': [
    { downsample: 0.25, fragment: `${LIB}${BLUR}
vec4 shade(vec2 uv, vec2 q) { return gauss(uv, vec2(1.0, 0.0), 0.8 + 4.5 * u_frost, true); }` },
    { downsample: 0.25, fragment: `${LIB}${BLUR}
vec4 shade(vec2 uv, vec2 q) { return gauss(uv, vec2(0.0, 1.0), 0.8 + 4.5 * u_frost, false); }` },
    {
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  vec2 axis = vec2(cos(radians(u_angle)), sin(radians(u_angle)));
  float width = u_resolution.x * u_scale / max(2.0, u_flutes);
  float x = dot((uv - 0.5) * u_resolution, axis) / width + 0.5 + u_time * 0.12;
  float f = fract(x) * 2.0 - 1.0, px = 2.0 / width;
  float curve = 1.0 - 0.72 * f * f, slope = f / sqrt(curve), edge = smoothstep(0.35, 1.0, abs(f));
  vec2 lens = axis * width / u_resolution * -u_refract * 1.55;
  float frost = u_frost * (0.35 + 0.65 * edge), turn = ign(gl_FragCoord.xy);
  // Frosted taps cover the pixel's own footprint through the rib, so points of light soften instead of smearing into dashes.
  float rough = u_dpr * (0.9 + 5.0 * frost), foot = abs(1.0 - 3.1 * u_refract / (curve * sqrt(curve)));
  vec3 sum = vec3(0.0), norm = vec3(0.0), glow = vec3(0.0);
  float alpha = 0.0;
  for (int i = 0; i < 14; i++) {
    float k = (float(i) + turn) / 14.0, a = TAU * (float(i) * 0.381966 + turn), r = sqrt((float(i * 5 % 14) + 0.5) / 14.0);
    vec2 o = vec2(cos(a), sin(a)) * r * rough + axis * (fract(k * 5.0 + turn) - 0.5) * foot;
    vec2 at = mirror(uv + lens * slope * (1.0 + (k - 0.5) * 0.9 * u_chroma) + o / u_resolution);
    vec4 deep = sampleTex(at), s = mix(baseSample(at), deep, smoothstep(0.25, 1.0, frost));
    vec3 w = spectrum(k) / (1.0 + 9.0 * max(luma(s.rgb) - 2.0 * luma(deep.rgb), 0.0));
    sum += s.rgb * w; norm += w; glow += deep.rgb / 14.0; alpha += s.a / 14.0;
  }
  vec3 c = sum / norm;
  // One rounded rib: soft key on the left shoulder, falloff to the right, a contact shadow in the seam.
  float seam = smoothstep(1.0, 1.0 - max(0.16, 2.0 * px), abs(f)), lobe = (f + 0.48) / 0.30, back = (f - 0.70) / 0.16;
  c *= mix(0.70, 1.0, seam * (2.0 - seam)) * (1.04 - 0.16 * smoothstep(-0.6, 1.0, f));
  float sheen = exp(-lobe * lobe) + 0.30 * exp(-back * back);
  sheen *= 0.75 + 0.25 * sin(uv.y * 3.0 + floor(x) * 2.4);
  c += (glow * 0.26 + 0.14 * luma(glow) + 0.0015 * alpha) * sheen;
  return vec4(c * grain(0.03), alpha);
}`,
    },
  ],

  // 12. ASCII — 5x7 type ramp ordered by ink coverage, contour strokes on strong edges, ordered dither between steps
  ascii: [{
    fragment: `${LIB}
const uvec2 GLYPHS[${ASCII_GLYPHS.length}] = uvec2[](${ASCII_GLYPHS.map(glyphBits).join(', ')});
const int STEPS = ${ASCII_STEPS};
float ink(int idx, vec2 g) {
  ivec2 c = ivec2(floor(g * vec2(6.0, 8.0)));
  if (c.x < 0 || c.x > 4 || c.y < 0 || c.y > 6) return 0.0;
  int bit = c.y * 5 + c.x;
  uvec2 bits = GLYPHS[idx];
  return float((bit < 32 ? bits.x >> uint(bit) : bits.y >> uint(bit - 32)) & 1u);
}
float tone(vec4 s) { return clamp((pow(luma(s.rgb / max(s.a, 1e-3)), 0.4545) - 0.5) * u_contrast + 0.5, 0.0, 1.0); }
vec4 shade(vec2 uv, vec2 q) {
  float high = max(5.0, floor(u_cellSize * u_scale * u_dpr + 0.5));
  vec2 cell = vec2(max(3.0, floor(high * 0.7 + 0.5)), high), px = uv * u_resolution;
  vec2 id = floor(px / cell), size = cell / u_resolution, at = (id + 0.5) * size;
  vec4 src = vec4(0.0);
  for (int i = 0; i < 4; i++) src += 0.25 * baseSample(mirror(at + (vec2(i & 1, i >> 1) - 0.5) * 0.5 * size));
  float v = tone(src);
  float gx = tone(baseSample(mirror(at + vec2(size.x, 0.0)))) - tone(baseSample(mirror(at - vec2(size.x, 0.0))));
  float gy = tone(baseSample(mirror(at + vec2(0.0, size.y * 0.6)))) - tone(baseSample(mirror(at - vec2(0.0, size.y * 0.6))));
  int idx = int(clamp(floor(v * float(STEPS) + (bayer(id) - 0.5) * u_dither), 0.0, float(STEPS - 1)));
  if (u_edges && length(vec2(gx, gy)) > 0.62) {
    float a = mod(atan(gy, gx) / 3.14159265 + 1.0, 1.0);
    idx = STEPS + int(floor(a * 4.0 + 0.5)) % 4;
  }
  float mask = 0.0;
  for (int i = 0; i < 9; i++) mask += ink(idx, (fract(px / cell) * cell + (vec2(i % 3, i / 3) - 1.0) / 3.0) / cell) / 9.0;
  vec3 lin = src.rgb / max(src.a, 1e-3);
  vec3 bg = col(0).rgb + (u_colored ? lin * 0.09 : ramp(v, 1).rgb * 0.05 * v);
  vec3 hue = u_colored ? lin * 1.45 / max(1.0, luma(lin) * 1.3) + 0.03 : ramp(v, 1).rgb;
  return vec4(mix(bg, hue, mask), 1.0);
}`,
  }],

  // 13. Halftone — four process screens at press angles multiplied onto stock, or a two-ink riso print
  halftone: [{
    fragment: `${LIB}
vec3 plate(vec2 px, vec2 slip) {
  vec2 r = 0.22 * u_dotSize * u_scale * u_dpr / u_resolution, at = px / u_resolution + slip * r;
  vec4 s = 0.25 * (baseSample(mirror(at + r)) + baseSample(mirror(at - r)) + baseSample(mirror(at + r * vec2(1.0, -1.0))) + baseSample(mirror(at - r * vec2(1.0, -1.0))));
  vec3 c = srgb(s.rgb + (1.0 - s.a));
  return clamp((c - 0.5) * 1.12 + 0.5, 0.0, 1.0);
}
float screen(vec2 px, float deg, float cover, float pitch) {
  vec2 g = rot(radians(deg + u_angle)) * px / pitch;
  float spot = 0.5 + 0.25 * (cos(TAU * g.x) + cos(TAU * g.y));
  float aa = 1.3 / pitch;
  cover = clamp(cover, 0.0, 1.0);
  // Spot threshold whose dot area equals the requested ink coverage.
  float low = min(cover, 1.0 - cover), cut = 1.57 * low - 1.14 * low * low;
  cut = (cover < 0.5 ? cut : 1.0 - cut) + flow(px / (u_dpr * 1.7), 0.0).x * 0.05;
  return smoothstep(-aa, aa, cut * (1.0 + 2.0 * aa) - aa - (1.0 - spot));
}
vec4 shade(vec2 uv, vec2 q) {
  float pitch = max(2.5, u_dotSize * u_scale * u_dpr);
  vec2 px = uv * u_resolution;
  vec3 stock = col(0).rgb * (1.0 + 0.035 * flow(px / (u_dpr * 2.6), 0.0).x + 0.03 * flow(px / (u_dpr * vec2(26.0, 5.0)), 0.0).x);
  if (!u_colored) {
    float v = dot(plate(px, vec2(0.0)), vec3(0.299, 0.587, 0.114));
    float v2 = dot(plate(px, vec2(1.6, 0.9)), vec3(0.299, 0.587, 0.114));
    vec3 c = stock * mix(vec3(1.0), pick(2).rgb, 0.94 * screen(px, 30.0, clamp(1.05 - v2 * 1.15, 0.0, 1.0), pitch));
    return vec4(c * mix(vec3(1.0), col(1).rgb, 0.95 * screen(px, 0.0, clamp(0.86 - v * 1.5, 0.0, 1.0), pitch)), 1.0);
  }
  vec3 cC = plate(px, vec2(0.7, -0.4)), cM = plate(px, vec2(-0.6, 0.5)), cY = plate(px, vec2(0.0)), cK = cY;
  float kC = 1.0 - max(cC.r, max(cC.g, cC.b)), kM = 1.0 - max(cM.r, max(cM.g, cM.b)), kY = 1.0 - max(cY.r, max(cY.g, cY.b));
  float cyan = (1.0 - cC.r - kC * 0.6), mag = (1.0 - cM.g - kM * 0.6), yel = (1.0 - cY.b - kY * 0.6);
  vec3 c = stock;
  c *= mix(vec3(1.0), vec3(1.0, 0.80, 0.02), screen(px, 0.0, yel, pitch));
  c *= mix(vec3(1.0), vec3(0.01, 0.36, 0.76), screen(px, 15.0, cyan, pitch));
  c *= mix(vec3(1.0), vec3(0.80, 0.02, 0.21), screen(px, 75.0, mag, pitch));
  c *= mix(vec3(1.0), col(1).rgb, 0.96 * screen(px, 45.0, smoothstep(0.22, 1.02, kY), pitch));
  return vec4(c, 1.0);
}`,
  }],

  // 14. Chromatic — barrel lens with a 16-tap spectral smear that grows toward the edge
  chromatic: [{
    fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  vec2 asp = u_resolution / min(u_resolution.x, u_resolution.y), d = (uv - 0.5) * asp;
  float corner = 0.25 * dot(asp, asp), r2 = dot(d, d) / corner;
  float amount = u_amount * u_scale * (1.0 + 0.08 * sin(u_time * 2.0));
  vec2 dir = u_radial ? d * r2 * 0.26 : vec2(cos(radians(u_angle)), sin(radians(u_angle))) * 0.11;
  float barrel = u_radial ? 0.30 * u_amount : 0.0;
  vec2 base = d * (1.0 + barrel * r2) / (1.0 + barrel);
  float j = ign(gl_FragCoord.xy) - 0.5;
  vec3 sum = vec3(0.0), norm = vec3(0.0);
  float alpha = 0.0;
  for (int i = 0; i < 16; i++) {
    float k = (float(i) + 0.5 + j * 0.8) / 16.0;
    vec3 w = spectrum(k);
    vec4 s = baseSample(mirror((base - dir * amount * (k - 0.5) * 2.0) / asp + 0.5));
    sum += s.rgb * w; norm += w; alpha += s.a / 16.0;
  }
  float vig = 1.0 - 0.45 * u_amount * r2 * r2;
  return vec4(sum / norm * vig, alpha);
}`,
  }],

  // 15. Ripple — ping-pong wave equation for the pointer; closed-form drops keep any single exported frame complete
  ripple: [
    {
      downsample: 0.5,
      feedback: true,
      fragment: `vec4 shade(vec2 uv, vec2 q) {
  vec2 e = 1.0 / u_resolution, asp = u_resolution / min(u_resolution.x, u_resolution.y);
  vec4 was = samplePrev(uv);
  float h = was.r * 2.0 - 1.0, before = was.g * 2.0 - 1.0;
  vec2 last = was.ba;
  if (u_frame == 0) { h = 0.0; before = 0.0; last = u_mouse.xy; }
  float near = 0.0;
  for (int i = 0; i < 9; i++) {
    ivec2 o = ivec2(i % 3, i / 3) - 1;
    if (i != 4) near += (samplePrev(uv + vec2(o) * e).r * 2.0 - 1.0) * (o.x == 0 || o.y == 0 ? 4.0 : 1.0);
  }
  if (u_frame == 0) near = 0.0;
  float next = (2.0 * h - before + 0.5 * (near - 20.0 * h) / 6.0) * u_damping;
  vec2 a = (uv - last) * asp, b = (u_mouse.xy - last) * asp;
  float along = clamp(dot(a, b) / max(dot(b, b), 1e-6), 0.0, 1.0), d = length(a - b * along);
  float push = min(length(b) * 2.5, 0.10) + (u_mouse.w >= 0.0 && u_mouse.w < 0.12 ? 0.16 : 0.0);
  float x = d * d * 620.0 / max(u_scale, 0.25);
  next -= push * (1.0 - x) * exp(-x);
  return vec4(clamp(next, -1.0, 1.0) * 0.5 + 0.5, h * 0.5 + 0.5, u_mouse.xy);
}`,
    },
    {
      fragment: `${LIB}
float packet(float r, float age) {
  if (age <= 0.0) return 0.0;
  float front = age * 0.42, x = (r - front) / u_scale;
  float width = 0.055 + 0.045 * age;
  return cos(x * (92.0 - 14.0 * age)) * exp(-x * x / (width * width)) * exp(-age * 0.7) * smoothstep(0.0, 0.15, age) / (1.0 + 3.5 * r);
}
float height(vec2 uv, vec2 asp) {
  float h = (sampleTex(mirror(uv)).r * 2.0 - 1.0) * 0.8;
  if (u_autoDrops) {
    float beat = u_time * 1.1 + 2.3;
    for (int i = 0; i < 5; i++) {
      float n = floor(beat) - float(i);
      vec2 at = 0.14 + 0.72 * rand2(vec2(n, 17.0));
      h += packet(length((uv - at) * asp), (beat - n) * 0.95);
    }
  }
  if (u_mouse.z > 0.5) { float r = length((uv - u_mouse.xy) * asp); h += 0.5 * sin(r * 70.0 / u_scale - u_time * 7.0) * exp(-r * 6.0); }
  return h;
}
vec4 shade(vec2 uv, vec2 q) {
  vec2 asp = u_resolution / min(u_resolution.x, u_resolution.y);
  float e = 2.0 / min(u_resolution.x, u_resolution.y);
  vec2 ex = vec2(e, 0.0) / asp, ey = vec2(0.0, e) / asp;
  float c0 = height(uv, asp), l = height(uv - ex, asp), r = height(uv + ex, asp), u = height(uv - ey, asp), d = height(uv + ey, asp);
  vec2 g = vec2(r - l, d - u) / (2.0 * e) * 0.055 * u_strength;
  float focus = (l + r + u + d - 4.0 * c0) / (e * e) * 0.00042 * u_strength;
  vec3 n = normalize(vec3(-g, 1.0));
  vec4 s;
  s.r = baseSample(mirror(uv - g * 0.041 / asp)).r;
  s.ga = baseSample(mirror(uv - g * 0.045 / asp)).ga;
  s.b = baseSample(mirror(uv - g * 0.049 / asp)).b;
  float spec = pow(max(dot(n, normalize(vec3(-0.42, -0.55, 1.35))), 0.0), 90.0) - pow(1.35 / 1.518, 90.0);
  s.rgb *= 1.0 + clamp(-focus, -0.35, 0.9);
  s.rgb += pick(2).rgb * (max(spec, 0.0) * 0.55 + 0.35 * (1.0 - n.z)) * s.a;
  return s;
}`,
    },
  ],

  // 16. Bloom — soft-knee bright pass, then widening à-trous blurs that each keep part of the tighter one
  bloom: [
    {
      downsample: 0.25,
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  vec3 sum = vec3(0.0);
  float total = 0.0, edge = pow(u_threshold, 2.2), knee = 0.12 + 0.4 * edge;
  for (int i = 0; i < 9; i++) {
    vec3 c = baseSample(mirror(uv + (vec2(i % 3, i / 3) - 1.0) * 0.75 / u_resolution)).rgb;
    float v = max(c.r, max(c.g, c.b)), soft = clamp(v - edge + knee, 0.0, 2.0 * knee);
    soft = soft * soft / (4.0 * knee);
    float w = 1.0 / (1.0 + v);
    sum += c * max(soft, v - edge) / max(v, 1e-3) * w; total += w;
  }
  return vec4(sum / total, 1.0);
}`,
    },
    ...[1, 2, 4, 8].map(step => ({
      downsample: 0.25 as const,
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  vec2 e = ${step}.0 * u_radius * u_dpr * vec2(1.0 + 1.6 * u_streak, 1.0 - 0.45 * u_streak) / u_resolution;
  vec3 keep = sampleTex(uv).rgb, wide = keep * 0.16;
  for (int i = 0; i < 8; i++) {
    float a = (float(i) + ${(step % 3 / 2).toFixed(2)}) * TAU / 8.0;
    wide += sampleTex(mirror(uv + vec2(cos(a), sin(a)) * e * (i % 2 == 0 ? 1.0 : 1.9))).rgb * (i % 2 == 0 ? 0.125 : 0.085);
  }
  return vec4(mix(keep, wide * vec3(1.03, 1.0, 0.97), 0.72), 1.0);
}`,
    })),
    {
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  vec4 s = baseSample(uv);
  vec3 glow = sampleTex(uv).rgb * u_intensity * 1.6;
  vec3 c = s.rgb + glow * (1.0 - 0.55 * clamp(s.rgb, 0.0, 1.0));
  c = mix(c, 0.8 + 0.2 * (1.0 - exp(-(c - 0.8) * 5.0)), step(0.8, c));
  return vec4(c * grain(0.02), max(s.a, clamp(luma(glow), 0.0, 1.0)));
}`,
    },
  ],

  // 17. God Rays — highlights (or a cloud-broken sun over ridges) smeared away from the light, cut by angular shafts
  'god-rays': [
    {
      downsample: 0.25,
      fragment: `${LIB}${RAYS}
vec4 shade(vec2 uv, vec2 q) {
  if (u_has_orig == 0) {
    float d = length(q - toQ(lightAt()));
    float open = exp(-clouds(q) * 6.0) * (1.0 - ridges(q).x);
    return vec4(vec3(open * (1.5 * exp(-d * d * 16.0) + 0.12 * exp(-d * 2.4))), 1.0);
  }
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 9; i++) sum += baseSample(mirror(uv + (vec2(i % 3, i / 3) - 1.0) * 0.7 / u_resolution)).rgb / 9.0;
  return vec4(sum * smoothstep(0.10, 0.75, luma(sum)), 1.0);
}`,
    },
    {
      downsample: 0.5,
      fragment: `${LIB}${RAYS}
vec4 shade(vec2 uv, vec2 q) {
  vec2 light = lightAt(), ray = (light - uv) * u_density / 48.0;
  float w = 1.0, total = 0.0, j = ign(gl_FragCoord.xy);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 48; i++) {
    sum += sampleTex(clamp(uv + ray * (float(i) + j), 0.002, 0.998)).rgb * w;
    total += w; w *= u_decay;
  }
  vec2 to = q - toQ(light), dir = to / max(length(to), 1e-4);
  float t = u_time * 0.35;
  float broad = flow(dir * 2.3 / u_scale + 4.0, t).x, mid = flow(dir * 6.5 / u_scale - 9.0, t * 1.4).x, fine = flow(dir * 19.0 / u_scale + 2.0, t * 1.8).x;
  float shaft = smoothstep(-0.42, 0.62, broad + 0.55 * mid + 0.22 * fine);
  // Shafts dissolve into even haze near the source and fade above it, so they fall instead of starring.
  shaft = mix(shaft, 0.45, exp(-length(to) * 5.0)) * smoothstep(-0.75, 0.50, dir.y);
  return vec4(sum / total, shaft);
}`,
    },
    {
      fragment: `${LIB}${SHOULDER}${RAYS}
vec4 shade(vec2 uv, vec2 q) {
  vec2 e = 1.2 / u_resolution;
  vec4 r = 0.25 * (sampleTex(uv + e) + sampleTex(uv - e) + sampleTex(uv + vec2(e.x, -e.y)) + sampleTex(uv + vec2(-e.x, e.y)));
  float dist = length(q - toQ(lightAt())), fall = exp(-dist * (0.55 + (1.0 - u_decay) * 9.0));
  vec3 tint = u_tint.rgb;
  if (u_has_orig != 0) {
    vec4 s = baseSample(uv);
    vec3 glow = (r.rgb * 0.8 + 0.10 * luma(r.rgb) + 0.05) * tint * r.a * (0.35 + 1.2 * fall);
    glow += tint * (0.16 * exp(-dist * dist * 9.0) + 0.10 * exp(-dist * 3.0));
    vec3 c = s.rgb * mix(1.0, mix(0.56, 1.06, r.a), min(u_exposure, 1.0) * 0.8);
    c += glow * u_exposure * 1.35 * (1.0 - 0.62 * clamp(s.rgb, 0.0, 1.0));
    return vec4(shoulder(c) * grain(0.02) * s.a, s.a);
  }
  float d = clouds(q), sun = exp(-dist * dist * 7.0);
  vec2 hill = ridges(q);
  vec3 sky = mix(pick(1).rgb, col(0).rgb, smoothstep(0.0, 0.85, dist)) * 0.42;
  sky = mix(sky, pick(2).rgb, 0.7 * exp(-dist * 4.2));
  vec3 cloud = mix(col(0).rgb * 0.9, pick(1).rgb * 0.35, exp(-dist * 2.4)) + mix(pick(2).rgb, pick(3).rgb, 0.5) * exp(-dist * 4.5) * exp(-d * 2.6) * 1.3;
  vec3 c = mix(sky + pick(3).rgb * (sun * 0.6 + 3.0 * exp(-dist * dist * 420.0)), cloud, 1.0 - exp(-d * 5.0));
  c = mix(c, mix(col(0).rgb * 0.30, mix(pick(1).rgb, pick(2).rgb, 0.8 * exp(-dist * 2.6)) * 0.26, hill.y * hill.y), hill.x);
  c += mix(pick(1).rgb * 1.5, tint, clamp(1.5 * exp(-dist * 2.4), 0.0, 1.0)) * r.r * (0.10 + 1.5 * r.a) * u_exposure * 1.7;
  vec2 g = q * 34.0 + vec2(u_time * 0.25, -u_time * 0.12), id = floor(g), o = rand2(id);
  float mote = smoothstep(0.10 * o.y + 0.02, 0.0, length(g - id - 0.2 - 0.6 * rand2(id + 7.0))) * step(0.82, o.x);
  c += tint * mote * r.r * r.a * 1.4 * u_exposure;
  return vec4(film(c) * grain(0.035), 1.0);
}`,
    },
  ],

  // 18. Window Light — paned window gobo and swaying branches with a penumbra that widens along the beam
  'window-light': [
    {
      downsample: 0.5,
      fragment: `${LIB}
float leaf(vec2 p, float len, float wide) {
  p = abs(p);
  float r = (len * len + wide * wide) / (2.0 * wide), d = r - wide;
  return (p.y - len) * d > p.x * len ? length(p - vec2(0.0, len)) : length(p + vec2(d, 0.0)) - r;
}
// Alternating leaves on a drooping stem; each one flutters on its own phase.
float branch(vec2 p, vec2 root, float aim, float size, float bend, float seed, float t) {
  aim += 0.045 * sin(t * 0.9 + seed) + 0.02 * sin(t * 2.1 + seed * 3.0);
  p = rot(-aim) * (p - root) / size;
  float best = max(abs(p.x - bend * p.y * p.y) - 0.006 * (1.3 - p.y), abs(p.y - 0.5) - 0.5);
  for (int i = 0; i < 12; i++) {
    float s = (float(i) + 1.0) / 12.5, side = i % 2 == 0 ? 1.0 : -1.0;
    vec2 r = rand2(vec2(i, seed * 13.0));
    float a = side * mix(1.05, 0.45, s) + atan(2.0 * bend * s) + 0.35 * (r.x - 0.5) + 0.07 * sin(t * (1.6 + r.y) + float(i) * 1.7 + seed);
    float len = 0.115 * (1.15 - 0.5 * s) * (0.8 + 0.4 * r.y);
    vec2 axis = vec2(sin(a), cos(a)), l = p - vec2(bend * s * s, s) - axis * len * 1.05;
    best = min(best, leaf(vec2(dot(l, vec2(axis.y, -axis.x)), dot(l, axis)), len, len * 0.27));
  }
  return best * size;
}
vec4 shade(vec2 uv, vec2 q) {
  float t = u_time;
  vec2 p = q / u_scale, sun = u_mouse.xy - 0.5;
  vec2 g = rot(radians(u_angle) + sun.x * 0.5) * (p - sun * 0.25 - vec2(0.03, 0.0));
  g.x += g.y * (0.38 + sun.x * 0.4);
  g /= max(1.0 + 0.22 * g.y, 0.25);
  float soft = u_softness * mix(0.006, 0.034, smoothstep(-0.7, 0.8, g.y));
  vec2 cell = vec2(0.42, 0.40), half_ = cell * 0.5 - 0.013, n = vec2(1.5, 2.0);
  vec2 local = abs(g - cell * (clamp(floor(g / cell + n), vec2(0.0), 2.0 * n - 1.0) - n + 0.5));
  vec2 pane = smoothstep(-soft, soft, half_ - local);
  float light = pane.x * pane.y;
  float d = branch(g, vec2(-0.72, -0.42), 1.25, 1.15, 0.20, 1.0, t);
  d = min(d, branch(g, vec2(0.62, -0.72), -0.50, 1.10, -0.22, 2.0, t));
  float far = branch(g, vec2(-0.62, 0.90), 2.50, 1.05, -0.25, 3.0, t * 0.8);
  far = min(far, branch(g, vec2(0.80, 0.50), -1.80, 0.90, 0.18, 4.0, t * 0.8));
  float shadow = 1.0 - (1.0 - smoothstep(soft, -soft, d)) * (1.0 - 0.75 * smoothstep(soft * 2.2, -soft * 1.6, far));
  float open = light * (1.0 - shadow * u_leaves);
  vec2 reach = abs(g) - vec2(0.6, 0.72);
  return vec4(open, exp(-max(max(reach.x, reach.y), 0.0) * 3.2), 0.0, 1.0);
}`,
    },
    {
      fragment: `${LIB}${SHOULDER}
vec4 shade(vec2 uv, vec2 q) {
  vec4 m = sampleTex(uv);
  float lit = m.r, edge = 4.0 * lit * (1.0 - lit);
  vec3 sun = pick(2).rgb / max(luma(pick(2).rgb), 1e-4), shadow = col(0).rgb / max(luma(col(0).rgb), 1e-4);
  vec3 ambient = mix(shadow, vec3(1.0), 0.35) * mix(1.0, 0.33 + 0.10 * m.g, min(u_intensity, 1.4) * 0.8);
  vec3 key = mix(vec3(1.0), sun, 0.5) * lit + vec3(0.50, 0.17, 0.02) * edge * 0.22;
  if (u_has_orig != 0) {
    vec4 s = baseSample(uv);
    float v = luma(s.rgb);
    vec3 c = s.rgb * (ambient + key * 0.95 * u_intensity) + key * u_intensity * (0.022 + 0.16 * smoothstep(0.25, 0.9, v) * v);
    return vec4(shoulder(c) * grain(0.02), s.a);
  }
  vec3 a = flow(q * 5.0, 0.0), b = flow(q * vec2(16.0, 30.0) + a.yz * 0.7, 0.0), c3 = flow(q * 90.0, 0.0);
  vec2 slope = a.yz * 0.05 + b.yz * 0.05 + c3.yz * 0.05;
  float graze = dot(slope, vec2(-0.75, -0.66));
  vec3 wall = pick(1).rgb * (0.93 + 0.10 * a.x + 0.04 * b.x);
  vec3 c = wall * ambient * (0.80 - 0.18 * uv.y + 0.25 * graze) + wall * key * 0.50 * u_intensity * (1.0 + 1.6 * graze);
  c += wall * sun * 0.07 * m.g * u_intensity * smoothstep(-0.2, 1.0, uv.y);
  c *= 1.0 - 0.50 * dot(uv - 0.5, uv - 0.5);
  return vec4(film(c) * grain(0.025), 1.0);
}`,
    },
  ],

  // 19. Light Trail — advected pointer wake; when idle, a closed-form figure-8 ribbon so any single frame is complete
  'light-trail': [
    {
      downsample: 0.5,
      feedback: true,
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  if (u_frame == 0) return vec4(0.0, 0.0, u_mouse.xy);
  vec2 asp = u_resolution / min(u_resolution.x, u_resolution.y);
  vec3 n = flow(q * 3.5 / u_scale, u_time * 1.5);
  vec2 drift = vec2(n.z, -n.y) * 0.0022 * u_turbulence, e = 1.0 / u_resolution;
  vec4 was = samplePrev(uv);
  vec2 last = was.ba, at = uv - drift / asp;
  float heat = 0.84 * samplePrev(at).r;
  heat += 0.04 * (samplePrev(at + vec2(e.x, 0.0)).r + samplePrev(at - vec2(e.x, 0.0)).r + samplePrev(at + vec2(0.0, e.y)).r + samplePrev(at - vec2(0.0, e.y)).r);
  vec2 a = (uv - last) * asp, b = (u_mouse.xy - last) * asp;
  float moved = length(b), along = clamp(dot(a, b) / max(dot(b, b), 1e-6), 0.0, 1.0), d = length(a - b * along) / u_scale;
  // A long jump is the cursor entering elsewhere, not a stroke.
  float push = smoothstep(0.0, 0.012, moved) * step(moved, 0.4);
  heat = heat * mix(0.90, 1.0, smoothstep(0.8, 0.99, u_decay)) * 0.985 + push * exp(-d * d * 9000.0);
  return vec4(clamp(heat - 0.0006, 0.0, 1.0), clamp(was.g * 0.985 + push * 0.12, 0.0, 1.0), u_mouse.xy);
}`,
    },
    {
      downsample: 0.5,
      fragment: `${LIB}
// Exact line integral of 1 / (d^2 + w^2)^1.5 along four segments at once: no beads at the joints.
vec4 strand(vec2 p, vec4 ax, vec4 ay, vec4 bx, vec4 by, float w) {
  vec4 dx = bx - ax, dy = by - ay, len = sqrt(dx * dx + dy * dy) + 1e-5, rx = p.x - ax, ry = p.y - ay;
  vec4 s = (rx * dx + ry * dy) / len, h = (rx * dy - ry * dx) / len, k = h * h + w * w, f = len - s;
  return (f * inversesqrt(f * f + k) + s * inversesqrt(s * s + k)) * w * w / k;
}
vec2 path(float a) { return vec2(0.74 * sin(a), 0.62 * sin(2.0 * a + 0.35) * 0.72 + 0.10 * cos(a * 0.7)); }
vec4 shade(vec2 uv, vec2 q) {
  vec2 ext = 0.5 * u_resolution / min(u_resolution.x, u_resolution.y);
  vec4 wake = sampleTex(uv);
  float idle = 1.0 - smoothstep(0.02, 0.35, wake.g), t = u_time * 0.9 + 1.15;
  vec3 c = vec3(0.0);
  if (idle > 0.0) {
    vec3 n = flow(q * 2.6 / u_scale, u_time * 0.6);
    vec2 p = q + vec2(n.z, -n.y) * 0.020 * u_turbulence;
    float span = mix(1.6, 5.6, smoothstep(0.8, 0.99, u_decay));
    vec4 phase = vec4(0.0, 1.3, 2.9, 4.4), ax, ay, cx, cy;
    for (int i = 0; i <= 56; i++) {
      float age = float(i) / 56.0, a = t - age * span;
      vec2 at = path(a) * ext, side = normalize((path(a + 0.02) - path(a - 0.02)) * ext).yx * vec2(-1.0, 1.0);
      float loose = (0.004 + 0.095 * age * (0.4 + 0.6 * u_turbulence)) * u_scale;
      vec4 off = sin(a * 1.7 + phase) * loose, thin = sin(a * 2.3 + phase * 1.7 + 0.8) * loose * 1.35;
      vec4 bx = at.x + side.x * off, by = at.y + side.y * off, ex = at.x + side.x * thin, ey = at.y + side.y * thin;
      if (i > 0) {
        vec4 g = strand(p, ax, ay, bx, by, (0.0036 + 0.006 * age) * u_scale), f = strand(p, cx, cy, ex, ey, (0.0018 + 0.0022 * age) * u_scale);
        float fade = pow(max(1.0 - age, 0.0), 1.6);
        vec3 hue = mix(mix(pick(3).rgb, pick(1).rgb, smoothstep(0.0, 0.22, age)), pick(2).rgb, smoothstep(0.22, 0.75, age));
        c += (hue * (g.x + g.y * 0.6 + g.w * 0.4) + mix(hue, pick(2).rgb, 0.5) * (g.z + g.y * 0.4) + mix(hue, pick(3).rgb, 0.25) * dot(f, vec4(0.55))) * fade;
      }
      ax = bx; ay = by; cx = ex; cy = ey;
    }
    vec2 head = p - path(t) * ext;
    c += pick(3).rgb * 0.0009 / (dot(head, head) + 0.0007);
    c *= idle * 0.55;
  }
  float wide = 0.0;
  for (int i = 0; i < 40; i++) { float a = float(i) * 2.399963, r = sqrt(float(i) + 0.5) * 3.6; wide += sampleTex(mirror(uv + vec2(cos(a), sin(a)) * r * u_dpr / u_resolution)).r / 40.0; }
  c += mix(pick(2).rgb, pick(1).rgb, smoothstep(0.08, 0.50, wake.r)) * wake.r * 1.1 + pick(3).rgb * wake.r * wake.r * wake.r * 1.5 + mix(pick(2).rgb, pick(1).rgb, smoothstep(0.0, 0.3, wide)) * wide * 0.8;
  return vec4(c * u_intensity, 1.0);
}`,
    },
    {
      fragment: `${LIB}${SHOULDER}
vec4 shade(vec2 uv, vec2 q) {
  vec2 e = 3.0 * u_dpr / u_resolution;
  vec3 t = sampleTex(uv).rgb;
  float l = luma(sampleTex(uv - vec2(e.x, 0.0)).rgb), r = luma(sampleTex(uv + vec2(e.x, 0.0)).rgb), u = luma(sampleTex(uv - vec2(0.0, e.y)).rgb), d = luma(sampleTex(uv + vec2(0.0, e.y)).rgb);
  vec2 g = vec2(r - l, d - u) / (1.0 + 2.0 * luma(t));
  float px = min(u_resolution.x, u_resolution.y);
  if (u_has_orig != 0) {
    vec2 bend = g * u_warp * 0.055 * px / u_resolution;
    vec4 s = baseSample(mirror(uv - bend));
    s.r = baseSample(mirror(uv - bend * 0.8)).r; s.b = baseSample(mirror(uv - bend * 1.2)).b;
    float cover = 1.0 - exp(-luma(t) * 2.2);
    vec3 c = s.rgb * (0.66 - 0.50 * cover) + s.rgb * t * 0.9 + t;
    return vec4(film(c) * grain(0.02) * s.a, s.a);
  }
  vec3 c = col(0).rgb * (1.25 - 0.8 * dot(q, q)) + pick(2).rgb * 0.012 * (1.0 - uv.y);
  return vec4(film(c + t) * grain(0.03), 1.0);
}`,
    },
  ],

  // 20. Recursive Grid — quadtree split on local tonal range; every split cross-fades instead of popping
  'recursive-grid': [{
    fragment: `${LIB}
vec3 scene(vec2 uv) {
  if (u_has_orig != 0) { vec4 s = baseSample(mirror(uv)); return s.rgb + col(0).rgb * (1.0 - s.a); }
  vec2 p = (uv - 0.5) * u_resolution / min(u_resolution.x, u_resolution.y);
  float t = u_time * 0.5, sweep = p.y + 0.35 * p.x + 0.10 * sin(p.x * 3.0 + t);
  vec3 c = mix(col(0).rgb, pick(1).rgb, 0.85 * smoothstep(0.05, 0.75, sweep));
  vec2 o = p - vec2(0.22 + 0.05 * sin(t), -0.05 + 0.04 * cos(t * 0.8));
  float r = length(o), lit = smoothstep(0.30, -0.34, dot(o, vec2(0.45, 0.89)));
  return mix(c, mix(pick(1).rgb * 0.35, mix(pick(1).rgb, pick(2).rgb, lit), 0.55 + 0.45 * lit), smoothstep(0.345, 0.335, r));
}
vec4 shade(vec2 uv, vec2 q) {
  float dpr = max(1.0, floor(u_dpr + 0.5));
  float size = 32.0 * max(1.0, floor(min(u_resolution.x, u_resolution.y) * 0.5 * u_scale / 32.0 + 0.5));
  vec2 px = uv * u_resolution - floor(0.5 * u_resolution), rest;
  vec3 result = vec3(0.0), ground = col(0).rgb;
  float weight = 1.0;
  int levels = int(u_depth + 0.5);
  for (int k = 0; k < levels; k++) {
    vec2 id = floor(px / size), at = px - id * size, mid = (id + 0.5) * size + floor(0.5 * u_resolution);
    vec2 rnd = rand2(id + float(k) * 57.0);
    vec3 mean = vec3(0.0);
    float lo = 1.0, hi = 0.0;
    for (int i = 0; i < 16; i++) {
      vec3 s = scene((mid + (vec2(i % 4, i / 4) - 1.5) * 0.29 * size) / u_resolution);
      float v = sqrt(luma(s));
      mean += s / 16.0; lo = min(lo, v); hi = max(hi, v);
    }
    float urge = hi - lo + 0.30 * (rnd.x - 0.5) * u_threshold + 0.05 * sin(u_time * 0.8 + rnd.y * TAU);
    float cut = u_threshold * (1.0 + 0.22 * float(k)), split = k == levels - 1 ? 0.0 : smoothstep(cut - 0.012, cut + 0.012, urge);
    if (split < 1.0) {
      vec2 f = at / size - 0.5;
      float gap = min(floor(u_margin * dpr + 0.5), size * 0.4), pad = floor(gap * 0.5), rim = min(min(at.x, at.y) - ceil(gap * 0.5), min(size - at.x, size - at.y) - pad);
      float r2 = 4.0 * max(f.x * f.x, f.y * f.y);
      vec2 lens = f * (1.0 - u_refract * 0.7 * max(1.0 - r2, 0.0));
      vec3 seen = u_refract > 0.0 ? mix(mean, scene((mid + lens * size) / u_resolution), smoothstep(6.0, 20.0, size / dpr)) : mean;
      float v = sqrt(luma(seen));
      if (!u_colored) seen = mix(ground, pick(u_count - 1).rgb, smoothstep(0.04, 0.95, v));
      // Bevel light from the top left, so cells read as glass tiles.
      seen *= 1.0 - (f.x + f.y) * 0.22 * u_refract;
      seen += 0.10 * u_refract * smoothstep(0.62, 0.0, length(f + 0.36)) * (0.15 + v);
      vec3 line = mix(pick(u_count - 1).rgb, ground, step(0.55, v));
      seen = mix(seen, line, 0.22 * step(0.0, rim) * step(rim, dpr) * step(24.0 * dpr, size));
      if (size >= 24.0 * dpr) {
        vec2 c = min(at, size - at) - pad - 4.0 * dpr;
        float arm = 4.0 * dpr;
        float tick = step(0.0, min(c.x, c.y)) * step(max(c.x, c.y), arm) * step(min(c.x, c.y), dpr);
        vec2 pip = at - pad - vec2(5.0, 5.0) * dpr;
        if (rnd.x < 0.34) seen = mix(seen, line, 0.75 * tick);
        else if (rnd.x > 0.72) seen = mix(seen, pick(1).rgb, step(0.0, min(pip.x, pip.y)) * step(max(pip.x, pip.y), 4.0 * dpr));
      }
      seen = mix(ground, seen, step(0.0, rim));
      result += seen * weight * (1.0 - split);
    }
    weight *= split;
    if (weight < 0.004) break;
    size *= 0.5;
  }
  float a = u_has_orig != 0 ? baseSample(uv).a : 1.0;
  return vec4(result * a, a);
}`,
  }],

  // 21. 3D Glass Ribbon — twisting strip SDF, entry + exit refraction smeared across the spectrum, softbox reflections
  'glass-ribbon': [{
    fragment: `${LIB}${SHOULDER}
vec2 across(vec3 p, out float along) {
  float t = u_time * 0.5;
  p.xy = rot(-0.42 + 0.12 * (u_mouse.y - 0.5)) * p.xy;
  along = p.x;
  p.y -= 0.20 * sin(p.x * 1.75 + t) + 0.05 * sin(p.x * 3.3 - t * 0.7);
  p.z -= 0.20 * cos(p.x * 1.4 + t * 0.8);
  vec2 c = rot(u_twist * (1.45 * p.x + 0.55 * sin(p.x * 1.2 + t * 0.6)) + 0.75 + (u_mouse.x - 0.5) * 0.9 + 0.35 * sin(t * 0.5)) * p.yz;
  c.y += 0.55 * c.x * c.x - 0.03;
  return c;
}
float map(vec3 p) {
  float along;
  vec2 c = across(p, along), b = abs(c) - vec2(0.27 * u_width, 0.016);
  if (u_ribbed) b.y += 0.0050 * (1.0 + cos(c.x * 64.0));
  return (length(max(b, 0.0)) + min(max(b.x, b.y), 0.0) - 0.034) * 0.62;
}
vec3 normalAt(vec3 p) {
  vec2 e = vec2(0.0015, -0.0015);
  return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
}
vec3 backdrop(vec2 p) {
  if (u_has_orig != 0) {
    vec2 at = vec2(p.x, -p.y) * (1.9 / 3.6) * u_scale * min(u_resolution.x, u_resolution.y) / u_resolution + 0.5;
    return baseSample(mirror(at)).rgb;
  }
  vec2 o = p - vec2(0.30, 0.10);
  float r = length(o), px = 1.7 / min(u_resolution.x, u_resolution.y);
  vec3 c = col(0).rgb * (0.8 + 0.8 * smoothstep(1.2, -1.2, p.y)) + pick(2).rgb * 0.16 * exp(-dot(p + vec2(1.1, 0.5), p + vec2(1.1, 0.5)) * 0.9);
  vec3 orb = mix(mix(col(0).rgb, pick(1).rgb, 0.10), mix(pick(1).rgb, pick(3).rgb, 0.35 * smoothstep(0.1, 0.8, o.y)) * 1.1, smoothstep(-0.60, 0.42, o.y - o.x * 0.25));
  c += pick(1).rgb * 0.22 * exp(-max(r - 0.62, 0.0) * 3.0);
  return mix(c, orb, smoothstep(0.62 + px, 0.62 - px, r));
}
vec3 studio(vec3 d) {
  float top = smoothstep(0.0, 0.22, 0.50 - abs(d.x + 0.20)) * smoothstep(0.0, 0.07, 0.15 - abs(d.y - 0.62));
  float side = smoothstep(0.0, 0.04, 0.06 - abs(d.x - 0.74)) * smoothstep(0.0, 0.25, 0.70 - abs(d.y));
  float low = smoothstep(0.0, 0.25, 0.30 - abs(d.y + 0.70)) * 0.25;
  return pick(3).rgb * (top * 2.8 + side * 2.0) * step(-0.4, d.z) + pick(2).rgb * low + mix(col(0).rgb, pick(2).rgb, 0.3) * (0.30 + 0.30 * d.y);
}
vec3 tone(vec3 c) { return u_has_orig != 0 ? shoulder(c) : film(c); }
vec3 trace(vec2 q) {
  vec2 p = vec2(q.x, -q.y) / u_scale;
  vec3 ro = vec3(0.0, 0.0, 2.6), rd = normalize(vec3(p, -1.9));
  float px = 1.0 / (min(u_resolution.x, u_resolution.y) * u_scale * 1.9);
  float s = 1.7, near = 1e3, at = 0.0;
  for (int i = 0; i < 64; i++) {
    float d = map(ro + rd * s);
    if (d < near) { near = d; at = s; }
    if (d < 0.0006) { near = 0.0; break; } // a hit is full coverage; its leftover distance would draw contour rings
    if (s > 3.9) break;
    s += d;
  }
  vec2 wall = (ro + rd * (3.6 / -rd.z)).xy;
  vec3 back = backdrop(wall);
  float shade_ = max(map(vec3(wall * 0.72 + vec2(-0.05, 0.10), -0.05)), 0.0);
  back *= 1.0 - 0.38 * exp(-shade_ * 11.0);
  float cover = 1.0 - smoothstep(0.0, 1.5 * px * at, near / 0.62);
  if (cover <= 0.0) return tone(back);
  vec3 pos = ro + rd * at, n = normalAt(pos), v = -rd;
  float cosT = clamp(dot(n, v), 0.0, 1.0), fres = 0.04 + 0.96 * pow(1.0 - cosT, 5.0);
  vec3 inner = refract(rd, n, 1.0 / 1.48);
  float w = 0.02;
  for (int i = 0; i < 40; i++) { float d = -map(pos + inner * w); if (d < 0.0002) break; w += d * 1.6 + 0.0002; }
  vec3 outPos = pos + inner * w, m = -normalAt(outPos), sum = vec3(0.0), norm = vec3(0.0);
  for (int i = 0; i < 9; i++) {
    float k = (float(i) + 0.5) / 9.0, ior = 1.48 + (k - 0.5) * 0.17 * u_dispersion;
    vec3 bent = refract(rd, n, 1.0 / ior), o = refract(bent, m, ior), hue = spectrum(k);
    float cosI = dot(bent, m), pass = smoothstep(0.0, 0.20, 1.0 - ior * ior * (1.0 - cosI * cosI)) * smoothstep(-0.05, -0.30, o.z);
    vec3 seen = studio(reflect(bent, m));
    if (pass > 0.0) seen = mix(seen, backdrop((outPos + o * ((outPos.z + 1.0) / -o.z)).xy), pass);
    sum += seen * hue; norm += hue;
  }
  vec3 through = sum / norm * exp(-w * 0.9 * (1.0 - 0.8 * normalize(pick(2).rgb + 0.4)));
  float along; vec2 c2 = across(pos, along);
  float rim = smoothstep(0.23, 0.30, abs(c2.x) / u_width);
  vec3 thin = 0.5 + 0.5 * cos(TAU * (vec3(0.0, 0.33, 0.67) + cosT * 1.5 + along * 0.6));
  vec3 c = through * (1.0 - fres) + studio(reflect(rd, n)) * (fres + 0.24);
  c += thin * pick(3).rgb * (pow(1.0 - cosT, 2.4) * 0.38 + rim * 0.10) * u_dispersion;
  return mix(tone(back), tone(c), cover);
}
// Two samples, tone-mapped before averaging, so thin glass edges and ribs do not sparkle.
vec4 shade(vec2 uv, vec2 q) {
  vec2 o = vec2(0.25, 0.25) / min(u_resolution.x, u_resolution.y);
  return vec4(0.5 * (trace(q + o) + trace(q - o)) * grain(0.025), 1.0) * (u_has_orig != 0 ? baseSample(uv).a : 1.0);
}`,
  }],

  // 22. Film Halation — highlight energy blurred at two radii (r tight, g wide), added back as red-layer scatter
  halation: [
    {
      downsample: 0.25,
      fragment: `${LIB}${NEON}
vec4 shade(vec2 uv, vec2 q) {
  float sum = 0.0, edge = pow(u_threshold, 2.2);
  for (int i = 0; i < 16; i++) {
    vec3 c = scene(mirror(uv + (vec2(i % 4, i / 4) - 1.5) * 0.25 / u_resolution)).rgb;
    float v = max(c.r, max(c.g, c.b));
    sum += v * smoothstep(edge * 0.7, edge * 1.35 + 0.05, v) / 16.0;
  }
  return vec4(sum, sum, 0.0, 1.0);
}`,
    },
    ...['vec2(1.0, 0.0)', 'vec2(0.0, 1.0)'].map(dir => ({
      downsample: 0.25 as const,
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  float unit = min(u_resolution.x, u_resolution.y) * u_spread * u_scale, tight = max(0.8, unit * 0.013), wide = unit * 0.085;
  vec2 sum = vec2(0.0), total = vec2(0.0), dir = ${dir} / u_resolution;
  for (int i = -20; i <= 20; i++) {
    float x = float(i) / 20.0 * 2.6, w = exp(-0.5 * x * x);
    sum += vec2(sampleTex(mirror(uv + dir * x * tight)).r, sampleTex(mirror(uv + dir * x * wide)).g) * w; total += w;
  }
  return vec4(sum / total, 0.0, 1.0);
}`,
    })),
    {
      fragment: `${LIB}${SHOULDER}${NEON}
vec4 shade(vec2 uv, vec2 q) {
  vec4 s = scene(uv);
  vec2 halo = sampleTex(uv).rg;
  float v = max(s.r, max(s.g, s.b)), open = 1.0 - 0.85 * smoothstep(0.15, 0.95, v);
  vec3 red = pick(1).rgb, amber = pick(2).rgb;
  float own = v * smoothstep(0.25, 0.7, v), adapt = 1.0 / (1.0 + 2.5 * halo.y * halo.y);
  float tight = max(halo.x - 0.75 * own, 0.0) * open, veil = max(halo.y - 0.6 * own, 0.0) * adapt;
  vec3 c = s.rgb * (1.0 - 0.10 * u_intensity * tight) + (red * tight * 1.05 + amber * tight * tight * 0.55 + mix(red, amber, 0.45) * veil * 0.32) * u_intensity;
  float t = u_time * 0.4;
  vec2 l = rot(0.38) * q;
  float n = flow(vec2(l.y * 1.1, 3.0) + t * 0.5, t).x, x = l.x - 0.5 * u_resolution.x / min(u_resolution.x, u_resolution.y) + 0.10 - 0.22 * n;
  float leak = exp(-max(-x, 0.0) * 4.6) * (0.75 + 0.6 * n), core = exp(-max(0.10 - x, 0.0) * 9.0);
  c += (red * leak * 0.55 + amber * core * 0.75) * u_leak * (1.0 - 0.5 * clamp(c, 0.0, 1.0));
  c = mix(c, c * c * (3.0 - 2.0 * min(c, 1.0)), 0.22) + vec3(0.0022, 0.0030, 0.0034);
  c = shoulder(c) * vec3(1.0, 0.985, 0.955);
  float beat = floor(u_time * 24.0) * 7.0;
  vec2 g = gl_FragCoord.xy / (1.15 * u_dpr);
  vec3 speck = vec3(noise(g + beat), noise(g + beat + 31.0), noise(g + beat + 67.0)) - 0.5;
  float y = sqrt(clamp(luma(c), 0.0, 1.0));
  c *= 1.0 + mix(vec3(speck.g), speck, 0.35) * (0.34 - 0.24 * y);
  return vec4(max(c, 0.0) * s.a, s.a);
}`,
    },
  ],

  // 23. Guilloche — engraved lines whose weight carries tone and whose path rides the relief of the picture
  guilloche: [{
    fragment: `${LIB}
vec4 scene(vec2 uv) {
  if (u_has_orig != 0) { vec4 s = baseSample(mirror(uv)); return vec4(s.rgb + col(0).rgb * (1.0 - s.a), 1.0); }
  vec2 p = (uv - 0.5) * u_resolution / min(u_resolution.x, u_resolution.y);
  vec2 o = (p - vec2(0.10, 0.0)) / 0.36;
  float r = length(o), t = u_time * 0.4;
  float ground = 0.62 + 0.20 * flow(p * 1.1 + 2.0, t).x + 0.16 * p.y;
  float shadow = 0.42 * exp(-6.0 * pow(length((p - vec2(0.24, 0.30)) * vec2(1.0, 2.4)), 2.0));
  float height = sqrt(max(1.0 - r * r, 0.0));
  float lit = dot(vec3(o, height), normalize(vec3(-0.55 + 0.2 * sin(t), -0.62, 0.62)));
  float ball = 0.03 + 0.95 * smoothstep(-0.25, 0.95, lit) + 0.10 * pow(1.0 - height, 3.0);
  return vec4(vec3(mix(ground - shadow, ball, smoothstep(1.005, 0.995, r))), 1.0);
}
float relief(vec2 uv) {
  if (u_has_orig != 0) {
    float sum = 0.0;
    for (int i = 0; i < 20; i++) { float a = float(i) * 2.399963; sum += sqrt(luma(scene(uv + vec2(cos(a), sin(a)) * sqrt(float(i) + 0.5) * 0.012 * min(u_resolution.x, u_resolution.y) / u_resolution).rgb)); }
    return sum / 20.0 * 0.6;
  }
  vec2 o = ((uv - 0.5) * u_resolution / min(u_resolution.x, u_resolution.y) - vec2(0.10, 0.0)) / 0.36;
  return 1.5 * sqrt(max(1.0 - dot(o, o), 0.0));
}
// Coverage of one line family: weight 0..1 of the pitch, never thinner than a hairline.
float engrave(float phase, float weight) {
  float px = max(fwidth(phase), 1e-4), d = abs(fract(phase) - 0.5) * 2.0;
  float w = max(weight, 1.1 * px * smoothstep(0.0, 0.05, weight));
  return clamp((w - d) / (2.0 * px) + 0.5, 0.0, 1.0) * min(1.0, 1.0 / (px * 1.4));
}
vec4 shade(vec2 uv, vec2 q) {
  // Lines never get finer than 4.5 CSS px, where they would moire into a flat grey.
  float t = u_time, k = min(u_density / u_scale, min(u_resolution.x, u_resolution.y) / (4.5 * u_dpr));
  vec4 s = scene(uv);
  if (u_has_orig != 0) for (int i = 0; i < 4; i++) s.rgb += (scene(uv + (vec2(i & 1, i >> 1) - 0.5) * 0.45 / k * min(u_resolution.x, u_resolution.y) / u_resolution).rgb - s.rgb) / float(i + 2);
  bool dark = luma(col(0).rgb) < luma(pick(1).rgb);
  float v = clamp((sqrt(luma(s.rgb)) - 0.5) * u_contrast + 0.5, 0.0, 1.0), ink = dark ? v : 1.0 - v;
  float lift = relief(uv);
  vec2 p = rot(-0.16) * q;
  float wave = 0.020 * sin(p.x * 7.0 + t) + 0.010 * sin(p.x * 17.0 - t * 1.3 + p.y * 5.0) + 0.028 * flow(p * 1.7, t * 0.5).x;
  float y = p.y + u_wave * wave - u_wave * 0.055 * lift;
  if (u_colored && !dark) { float top = max(s.r, max(s.g, s.b)); ink = max(ink, 0.75 * (top - min(s.r, min(s.g, s.b))) / max(top, 0.05)); }
  float full = dark ? 0.62 : 0.83;
  float m = engrave(y * k, 0.05 + full * pow(ink, dark ? 1.5 : 1.1));
  if (u_mesh) {
    vec2 r = rot(1.12) * p;
    float cross_ = r.y + u_wave * (0.020 * sin(r.x * 7.0 - t) + 0.05 * lift);
    m = max(m, engrave(cross_ * k, (full - 0.1) * smoothstep(0.35, 1.0, ink)));
  }
  // Iris printing: two inks blended across the sheet.
  vec3 tone = mix(pick(1).rgb, pick(2).rgb, smoothstep(-0.35, 0.55, q.x + 0.35 * q.y + 0.15 * sin(q.y * 3.0)));
  if (u_colored) { vec3 hue = s.rgb / max(luma(s.rgb), 0.02); tone = dark ? clamp(hue * max(luma(s.rgb), 0.35), 0.0, 1.0) : clamp(hue * min(luma(s.rgb), 0.24), 0.0, 0.85); }
  vec2 f = uv * u_resolution / u_dpr;
  vec3 paper = col(0).rgb * (1.0 + (dark ? 0.12 : 0.028) * (flow(f / 2.4, 0.0).x + flow(f / vec2(22.0, 5.0), 0.0).x));
  float a = u_has_orig != 0 ? baseSample(uv).a : 1.0;
  return vec4(mix(paper, tone, m * 0.96), 1.0) * a;
}`,
  }],

  // 24. Lens Bokeh — aperture gather with a point-light boost; the bare frame draws its night lights as exact discs
  bokeh: [
    {
      downsample: 0.5,
      fragment: `${LIB}
vec4 shade(vec2 uv, vec2 q) {
  if (u_has_orig == 0) return vec4(0.0);
  vec4 s = vec4(0.0);
  float around = 0.0, top = 0.0;
  for (int i = 0; i < 4; i++) s += 0.25 * baseSample(mirror(uv + (vec2(i & 1, i >> 1) - 0.5) * 0.5 / u_resolution));
  for (int i = 0; i < 12; i++) { float a = float(i) * TAU / 12.0, y = luma(baseSample(mirror(uv + vec2(cos(a), sin(a)) * (i % 2 == 0 ? 0.020 : 0.034) * min(u_resolution.x, u_resolution.y) / u_resolution)).rgb); around += y / 12.0; top = max(top, y); }
  around = mix(around, top, 0.6);
  float v = luma(s.rgb), spark = smoothstep(0.05, 0.30, v - around) * smoothstep(0.10, 0.5, v);
  return vec4(s.rgb * (1.0 + 10.0 * u_highlight * spark), s.a);
}`,
    },
    {
      downsample: 0.5,
      fragment: `${LIB}${LENS}
vec4 shade(vec2 uv, vec2 q) {
  if (u_has_orig == 0) return vec4(0.0);
  vec2 unit = min(u_resolution.x, u_resolution.y) / u_resolution;
  float radius = blur(uv) * MAX_R * u_radius * u_scale;
  if (radius < 0.001) return sampleTex(uv);
  vec4 sum = sampleTex(uv);
  float total = 1.0;
  for (int i = 0; i < 128; i++) {
    float r = sqrt((float(i) + 0.5) / 128.0), a = float(i) * 2.399963;
    vec2 at = mirror(uv + vec2(cos(a), sin(a)) * r * blade(a) * radius * unit);
    // A sharper sample must not leak into the blur around it.
    float w = smoothstep(0.0, 1.0, (blur(at) * MAX_R * u_radius * u_scale + 0.002) / max(r * radius, 1e-4)) * (0.8 + 0.5 * r * r);
    sum += sampleTex(at) * w; total += w;
  }
  return sum / total;
}`,
    },
    {
      fragment: `${LIB}${SHOULDER}${LENS}
// A street at night: strings of lights along a horizon, each an exact aperture disc sized by its own defocus.
vec3 lights(vec2 q) {
  vec3 c = vec3(0.0);
  float mpx = 1.5 / min(u_resolution.x, u_resolution.y), t = u_time;
  for (int layer = 0; layer < 5; layer++) {
    float k = float(layer), cell = (0.085 + 0.040 * k) * u_scale;
    vec2 slide = vec2(t * 0.010 * (k + 1.0), 0.0) + k * 3.7, p = q + slide, base = floor(p / cell);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 id = base + vec2(x, y), r = rand2(id + k * 71.0), o = rand2(id + k * 71.0 + 33.0);
      vec2 at = (id + 0.15 + 0.7 * r) * cell, scr = at - slide;
      float cy = (scr.y - 0.03 + 0.05 * sin(scr.x * 3.0)) * 4.6;
      float crowd = exp(-(cy * cy));
      if (o.x > 0.04 + 0.62 * crowd) continue;
      float coc = blur(scr * min(u_resolution.x, u_resolution.y) / u_resolution + 0.5);
      float size = 0.0032 + min(coc * (0.026 + 0.017 * k) * u_radius * u_scale * (0.75 + 0.5 * r.y), 0.9 * cell);
      vec2 d = p - at;
      float e = length(d) / blade(atan(d.y, d.x)) / size, soft = mpx / size + 0.05;
      float disc = smoothstep(1.0 + soft, 1.0 - soft, e) * (0.50 + 0.22 * e * e + 0.28 * smoothstep(0.80, 0.97, e));
      vec3 hue = o.y < 0.58 ? mix(pick(1).rgb, pick(3).rgb, r.x * 0.6) : o.y < 0.78 ? pick(2).rgb * 1.5 : o.y < 0.90 ? pick(3).rgb : pick(1).rgb * vec3(1.0, 0.25, 0.15);
      float power = (0.10 + 0.55 * pow(r.x, 3.0)) * (1.0 + 0.12 * sin(t * 5.0 * r.x + o.y * 40.0)) * mix(5.0, 1.0, smoothstep(0.003, 0.022, size));
      c += hue * (disc * power + 0.02 * exp(-e * e * 0.35)) * (0.55 + 0.65 * u_highlight);
    }
  }
  return c;
}
vec4 shade(vec2 uv, vec2 q) {
  if (u_has_orig == 0) {
    float hy = (q.y - 0.03) * 3.4;
    float haze = exp(-(hy * hy)), street = smoothstep(0.10, 0.5, q.y);
    vec3 c = col(0).rgb * (0.9 - 0.3 * uv.y) + mix(pick(2).rgb, pick(1).rgb, 0.5 + 0.5 * sin(q.x * 2.1 + 0.6)) * 0.055 * haze;
    c += lights(q);
    // Wet asphalt: the same lights mirrored under the horizon and smeared down.
    if (street > 0.0) c += street * 0.30 * (lights(vec2(q.x, 0.20 - q.y * 0.55)) + 0.5 * pick(1).rgb * 0.05);
    return vec4(film(c) * grain(0.035), 1.0);
  }
  vec4 s = baseSample(uv), b = vec4(0.0);
  float radius = blur(uv) * MAX_R * u_radius * u_scale * min(u_resolution.x, u_resolution.y);
  float spread = 0.5 + 0.06 * radius;
  for (int i = 0; i < 9; i++) b += sampleTex(mirror(uv + (vec2(i % 3, i / 3) - 1.0) * spread / u_resolution)) / 9.0;
  vec4 c = mix(s, b, smoothstep(0.6, 2.4, radius / u_dpr));
  return vec4(shoulder(c.rgb) * grain(0.015), c.a);
}`,
    },
  ],
  // 25. Depth Relight — half-res relief (area-lamp shadow, occlusion, smoothed depth), then edge-aware studio shading
  'depth-relight': [
    {
      downsample: 0.5,
      fragment: `${LIB}${RELIEF}
// Four jittered rays to a round lamp. Each one stops where it clears the tallest relief, so no step is wasted.
float shadowAt(vec2 q, float d) {
  vec3 key = keyAt(), from = vec3(q, d * RELIEF + 0.006);
  float j = ign(gl_FragCoord.xy), occ = 0.0;
  for (int l = 0; l < 4; l++) {
    float a = (float(l) + j) * TAU / 4.0, turn = fract(j * 7.0 + float(l) * 0.25);
    vec3 to = key + vec3(cos(a), sin(a), 0.0) * 0.11 * sqrt(turn) - from;
    float reach = min((RELIEF - from.z) / max(to.z, 0.02), 1.0), hit = 0.0;
    for (int i = 0; i < 12; i++) {
      vec3 at = from + to * reach * (float(i) + turn) / 12.0;
      vec2 uv = at.xy * unit() + 0.5;
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
      hit = max(hit, smoothstep(0.0, 0.03, sampleDepth(uv) * RELIEF - at.z));
    }
    occ += hit * 0.25;
  }
  return occ;
}
vec4 shade(vec2 uv, vec2 q) {
  float raw = sampleDepth(uv), smooth_ = 0.0, total = 0.0, open = 0.0;
  for (int i = 0; i < 16; i++) {
    vec2 o = vogel(float(i), 16.0);
    float w = exp(-2.0 * dot(o, o));
    smooth_ += sampleDepth(uv + o * 0.012 * unit()) * w; total += w;
    open += clamp((sampleDepth(uv + o * 0.09 * unit()) - raw) * 1.6, 0.0, 1.0) * (1.0 - dot(o, o)) / 8.0;
  }
  return vec4(u_shadow > 0.001 ? shadowAt(q, raw) : 0.0, open, smooth_ / total, raw);
}`,
    },
    {
      fragment: `${LIB}${RELIEF}
float relief(vec2 uv) { return sampleTex(clamp(uv, 0.001, 0.999)).b; }
// March the smoothed relief front to back, then land between the last two steps, so edges stretch instead of tearing.
vec2 parallax(vec2 uv, vec2 shift) {
  vec2 border = min(uv, 1.0 - uv);
  shift *= smoothstep(0.0, 0.09, border.x) * smoothstep(0.0, 0.09, border.y);
  if (length(shift) < 0.0001) return uv;
  float z = 1.0, gap = 0.0, was = 1.0;
  for (int i = 0; i < 12; i++) {
    gap = z - relief(uv - shift * (z - 0.45));
    if (gap <= 0.0) break;
    was = gap; z -= 1.0 / 12.0;
  }
  z += clamp(-gap / max(was - gap, 1e-4), 0.0, 1.0) / 12.0;
  return clamp(uv - shift * (z - 0.45), 0.001, 0.999);
}
// Gradient under one round kernel. A tap counts at most a little above this surface, so the wall behind a cliff stays
// flat while the subject still rolls off into a bevel.
vec3 normalAt(vec2 uv, float d) {
  vec2 slope = vec2(0.0);
  float total = 0.0;
  for (int i = 0; i < 24; i++) {
    vec2 o = vogel(float(i), 24.0);
    float w = exp(-3.0 * dot(o, o));
    slope += o * min(relief(uv + o * 0.032 * unit()), d + 0.018) * w; total += dot(o, o) * w;
  }
  slope *= 2.0 / (total * 0.032) * RELIEF * 1.9;
  // Depth cliffs saturate instead of spiking.
  return normalize(vec3(-slope / (1.0 + length(slope) / 1.5), 1.0));
}
vec4 shade(vec2 uv, vec2 q) {
  vec2 idle = vec2(sin(u_time * 0.72), cos(u_time * 0.51) * 0.55) * 0.42, look = mix(idle, (u_mouse.xy - 0.5) * 2.0, held());
  vec2 at = parallax(uv, look * u_parallax * 0.044 * u_scale);
  vec4 src = baseSample(at);
  float d = sampleDepth(at);
  // Blur the shadow within one surface only: taps across a depth cliff do not count.
  vec2 soft = vec2(0.0), spread = max(vec2(0.013) * unit(), 5.0 / u_resolution);
  float total = 1e-4;
  for (int i = 0; i < 16; i++) {
    vec4 s = sampleTex(clamp(at + vogel(float(i), 16.0) * spread, 0.001, 0.999));
    float w = exp(-abs(s.a - d) * 16.0) + 1e-4;
    soft += s.rg * w; total += w;
  }
  soft /= total;
  float vis = 1.0 - u_shadow * 0.92 * smoothstep(0.0, 1.0, soft.x), open = 1.0 - 0.75 * u_shadow * smoothstep(0.0, 0.7, soft.y);

  vec3 n = normalAt(at, d), toKey = keyAt() - vec3((at - 0.5) / unit(), d * RELIEF);
  float dist2 = dot(toKey, toKey);
  vec3 l = toKey / sqrt(dist2), v = normalize(vec3(look * 0.2, 1.0)), h = normalize(l + v);
  float ndl = dot(n, l), ndh = max(dot(n, h), 0.0), ndv = max(dot(n, v), 0.05), lit = max(ndl, 0.0);
  float power = u_light * 1.6 / (1.0 + 1.5 * dist2);

  vec3 keyCol = u_lightColor.a > 0.0 ? u_lightColor.rgb / u_lightColor.a : vec3(1.0);
  vec3 rimCol = u_rimColor.a > 0.0 ? u_rimColor.rgb / u_rimColor.a : vec3(0.4, 0.7, 1.0);
  vec3 albedo = src.a > 0.0 ? src.rgb / src.a : vec3(0.0);

  float wrap = clamp((ndl + 0.22) / 1.22, 0.0, 1.0);
  vec3 fill = u_ambient * mix(vec3(1.0), rimCol, 0.10) * (0.82 - 0.22 * n.y) * open;
  vec3 c = albedo * (keyCol * wrap * wrap * power * vis + fill);

  // GGX key highlight with a softer coat under it, so matte photos still catch the lamp.
  float a2 = pow(max(u_roughness, 0.12), 4.0), k = ndh * ndh * (a2 - 1.0) + 1.0;
  float gloss = a2 / (k * k) / (4.0 * mix(ndv * max(lit, 0.05), 1.0, 0.5 * u_roughness + 0.25));
  float fres = 0.04 + 0.96 * pow(1.0 - max(dot(h, v), 0.0), 5.0);
  c += keyCol * min(gloss * fres, 0.8) * lit * power * vis * u_specular * (0.35 + 0.65 * albedo) * mix(0.2, 1.0, smoothstep(0.15, 0.55, d));

  // Cool kicker from behind the subject; it only finds surfaces that turn away from the key.
  float kick = max(dot(n, normalize(vec3(-l.xy, 0.30))) - 0.55, 0.0) / 0.45;
  c += rimCol * kick * kick * (0.10 + 0.16 * u_light) * open * (0.05 + 0.8 * albedo) * smoothstep(0.15, 0.6, d);
  c /= 1.0 + 0.22 * max(c, 0.0);
  return vec4(c * src.a, src.a);
}`,
    },
  ],
};

export function passesOf(layer: ShaderLayer): ShaderPass[] {
  if (layer.kind === 'custom') return layer.passes ?? [];
  return PRESET_PASSES[layer.kind];
}

export function compiledSpecs(layer: ShaderLayer): { pass: ShaderPass; source: string; preludeLines: number; raw: boolean; controls: ShaderControl[] }[] {
  const controls = shaderControls(layer);
  return passesOf(layer).map(pass => {
    const built = buildFragmentSource(pass.fragment, controls);
    return { pass, ...built, controls };
  });
}
