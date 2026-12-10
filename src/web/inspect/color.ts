// Colour picker maths: #RRGGBB to hue 0..360, saturation and value 0..1, and back.
export type Hsv = { h: number; s: number; v: number };
// Gamma-encoded channels 0..1. As a colour value it is extended sRGB: out-of-gamut colours (P3, wide oklch) go below 0 or above 1.
export type Rgb = [number, number, number];
export type Format = 'hex' | 'rgb' | 'hsl' | 'oklch';
export type Gamut = 'srgb' | 'p3';
export type Colour = { rgb: Rgb; alpha: number; format: Format; gamut: Gamut };

export function rgbToHsv([r, g, b]: Rgb): Hsv {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: max ? d / max : 0, v: max };
}
export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const f = (k: number) => { const x = (k + h / 60) % 6; return v - v * s * Math.max(0, Math.min(x, 4 - x, 1)); };
  return [f(5), f(3), f(1)];
}
const hexToRgb = (hex: string): Rgb => { const n = Number.parseInt(hex.replace('#', '').slice(0, 6), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255].map(c => c / 255) as Rgb; };
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
export const rgbToHex = (rgb: Rgb) => `#${rgb.map(c => Math.round(clamp01(c) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
export const hexToHsv = (hex: string): Hsv => rgbToHsv(hexToRgb(hex));
export const hsvToHex = (hsv: Hsv): string => rgbToHex(hsvToRgb(hsv));

// sRGB, display-p3 (same transfer curve), OKLab/OKLCH. Matrices from CSS Color 4.
const toLinear = (c: number) => { const a = Math.abs(c); return Math.sign(c) * (a <= 0.04045 ? a / 12.92 : ((a + 0.055) / 1.055) ** 2.4); };
const toGamma = (c: number) => { const a = Math.abs(c); return Math.sign(c) * (a <= 0.0031308 ? a * 12.92 : 1.055 * a ** (1 / 2.4) - 0.055); };
const mul = (m: number[][], v: number[]): Rgb => m.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) as Rgb;
const SRGB_XYZ = [[0.4123907992659595, 0.357584339383878, 0.1804807884018343], [0.21263900587151036, 0.715168678767756, 0.07219231536073371], [0.01933081871559185, 0.11919477979462599, 0.9505321522496606]];
const XYZ_SRGB = [[3.2409699419045213, -1.5373831775700935, -0.4986107602930033], [-0.9692436362808798, 1.8759675015077206, 0.04155505740717561], [0.05563007969699361, -0.20397695888897657, 1.0569715142428786]];
const P3_XYZ = [[0.4865709486482162, 0.26566769316909306, 0.1982172852343625], [0.2289745640697488, 0.6917385218365064, 0.079286914093745], [0, 0.04511338185890264, 1.043944368900976]];
const XYZ_P3 = [[2.493496911941425, -0.9313836179191239, -0.40271078445071684], [-0.8294889695615747, 1.7626640603183463, 0.023624685841943577], [0.03584583024378447, -0.07617238926804182, 0.9568845240076872]];
export const toP3 = (rgb: Rgb): Rgb => mul(XYZ_P3, mul(SRGB_XYZ, rgb.map(toLinear))).map(toGamma) as Rgb;
export const fromP3 = (p3: Rgb): Rgb => mul(XYZ_SRGB, mul(P3_XYZ, p3.map(toLinear))).map(toGamma) as Rgb;

// OKLCH as [L 0..1, C, H degrees].
export function toOklch(rgb: Rgb): Rgb {
  const [r, g, b] = rgb.map(toLinear);
  const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map(Math.cbrt);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.hypot(A, B);
  return [L, C, C < 1e-4 ? 0 : (Math.atan2(B, A) * 180 / Math.PI + 360) % 360];
}
export function fromOklch([L, C, H]: Rgb): Rgb {
  const A = C * Math.cos(H * Math.PI / 180), B = C * Math.sin(H * Math.PI / 180);
  const [l, m, s] = [L + 0.3963377774 * A + 0.2158037573 * B, L - 0.1055613458 * A - 0.0638541728 * B, L - 0.0894841775 * A - 1.291485548 * B].map(x => x ** 3);
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(toGamma) as Rgb;
}

export function toHsl([r, g, b]: Rgb): Rgb {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, !d ? 0 : d / (1 - Math.abs(2 * l - 1)), l];
}
export function fromHsl([h, s, l]: Rgb): Rgb {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)];
}

export const inGamut = (rgb: Rgb, gamut: Gamut) => (gamut === 'p3' ? toP3(rgb) : rgb).every(c => c >= -1e-4 && c <= 1 + 1e-4);
// Lowers chroma at the same lightness and hue until the colour fits the gamut.
export function clampChroma(lch: Rgb, gamut: Gamut): Rgb {
  const [L, C, H] = lch;
  if (inGamut(fromOklch(lch), gamut)) return lch;
  let lo = 0, hi = C;
  for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (inGamut(fromOklch([L, mid, H]), gamut)) lo = mid; else hi = mid; }
  return [L, lo, H];
}

const NUM = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
const num = (text: string, scale = 1) => text.endsWith('%') ? Number.parseFloat(text) / 100 * scale : Number.parseFloat(text);
const alphaOf = (text: string | undefined) => text === undefined ? 1 : clamp01(num(text));
const fn = (name: string, args: string) => new RegExp(`^${name}\\(\\s*${args}\\s*(?:\\/\\s*(${NUM}%?)\\s*)?\\)$`, 'i');
const RGB_FN = new RegExp(`^rgba?\\(\\s*(${NUM}%?)[\\s,]+(${NUM}%?)[\\s,]+(${NUM}%?)\\s*(?:[,/]\\s*(${NUM}%?)\\s*)?\\)$`, 'i');
const HSL_FN = new RegExp(`^hsla?\\(\\s*(${NUM})(?:deg)?[\\s,]+(${NUM})%[\\s,]+(${NUM})%\\s*(?:[,/]\\s*(${NUM}%?)\\s*)?\\)$`, 'i');
const OKLCH_FN = fn('oklch', `(${NUM}%?)\\s+(${NUM}%?)\\s+(${NUM})(?:deg)?`);
const P3_FN = fn('color', `display-p3\\s+(${NUM}%?)\\s+(${NUM}%?)\\s+(${NUM}%?)`);

// Hex, rgb(), hsl(), oklch() and color(display-p3 …) to extended sRGB, with the format and gamut it was written in.
// A P3 value opens in Hex (the P3 Hex, RGB and HSL fields all write it); an oklch() outside sRGB is P3.
export function parseCss(value: string): Colour | null {
  const text = value.trim();
  let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text);
  if (m) {
    const hex = m[1].length <= 4 ? [...m[1]].map(c => c + c).join('') : m[1];
    return { rgb: hexToRgb(hex), alpha: hex.length === 8 ? Number.parseInt(hex.slice(6), 16) / 255 : 1, format: 'hex', gamut: 'srgb' };
  }
  if ((m = RGB_FN.exec(text))) return { rgb: [m[1], m[2], m[3]].map(c => clamp01(num(c, 255) / 255)) as Rgb, alpha: alphaOf(m[4]), format: 'rgb', gamut: 'srgb' };
  if ((m = HSL_FN.exec(text))) return { rgb: fromHsl([((Number(m[1]) % 360) + 360) % 360, clamp01(Number(m[2]) / 100), clamp01(Number(m[3]) / 100)]), alpha: alphaOf(m[4]), format: 'hsl', gamut: 'srgb' };
  if ((m = OKLCH_FN.exec(text))) {
    const rgb = fromOklch([clamp01(num(m[1])), Math.max(0, num(m[2], 0.4)), Number(m[3])]);
    return { rgb, alpha: alphaOf(m[4]), format: 'oklch', gamut: inGamut(rgb, 'srgb') ? 'srgb' : 'p3' };
  }
  if ((m = P3_FN.exec(text))) return { rgb: fromP3([m[1], m[2], m[3]].map(c => clamp01(num(c))) as Rgb), alpha: alphaOf(m[4]), format: 'hex', gamut: 'p3' };
  return null;
}

const round = (n: number, digits: number) => String(Math.round(n * 10 ** digits) / 10 ** digits);
const alphaText = (alpha: number) => alpha >= 1 ? '' : ` / ${round(Math.max(0, alpha), 2)}`;

// One colour written in a format. In P3, Hex, RGB and HSL all write color(display-p3 …); OKLCH always writes oklch(),
// its chroma clamped to the gamut. Alpha is left out at 100%.
export function formatCss(rgb: Rgb, alpha: number, format: Format, gamut: Gamut): string {
  if (format === 'oklch') {
    const [L, C, H] = clampChroma(toOklch(rgb), gamut);
    return `oklch(${round(L * 100, 2)}% ${round(C, 4)} ${round(C < 1e-4 ? 0 : H, 2)}${alphaText(alpha)})`;
  }
  if (gamut === 'p3') return `color(display-p3 ${toP3(rgb).map(c => round(clamp01(c), 4)).join(' ')}${alphaText(alpha)})`;
  const srgb = rgb.map(clamp01) as Rgb;
  if (format === 'rgb') return `rgb(${srgb.map(c => Math.round(c * 255)).join(' ')}${alphaText(alpha)})`;
  if (format === 'hsl') { const [h, s, l] = toHsl(srgb); return `hsl(${round(h, 1)} ${round(s * 100, 1)}% ${round(l * 100, 1)}%${alphaText(alpha)})`; }
  return rgbToHex(srgb) + (alpha >= 1 ? '' : Math.round(Math.max(0, alpha) * 255).toString(16).padStart(2, '0').toUpperCase());
}

// The colour row's text: #RRGGBB for hex and rgb(), "P3 RRGGBB" for P3 coordinates, rounded hsl() and oklch() otherwise.
export function shortCss(colour: Colour): string {
  if (colour.gamut === 'p3' && colour.format !== 'oklch') return `P3 ${rgbToHex(toP3(colour.rgb)).slice(1)}`;
  if (colour.format === 'hsl') { const [h, s, l] = toHsl(colour.rgb); return `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`; }
  if (colour.format === 'oklch') { const [L, C, H] = toOklch(colour.rgb); return `oklch(${Math.round(L * 100)}% ${round(C, 2)} ${Math.round(H)})`; }
  return rgbToHex(colour.rgb);
}

// Typed into a colour row: any parseCss value, or the "P3 RRGGBB" short form.
export function parseTyped(text: string): Colour | null {
  const p3 = /^p3\s+#?([0-9a-f]{6})$/i.exec(text.trim());
  return p3 ? { rgb: fromP3(hexToRgb(p3[1])), alpha: 1, format: 'hex', gamut: 'p3' } : parseCss(text);
}

// Loose colour input: "red", "f00", "#f00a", "hsl(0 100% 50%)". The platform normalises it (canvas fillStyle gives
// #rrggbb or rgba()); null when it is not a colour. Bare 3/4/6/8 hex digits get a "#".
export function looseColor(text: string, normalise: (css: string) => string | null = canvasColor): string | null {
  const css = text.trim();
  return css ? normalise(/^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(css) ? `#${css}` : css) : null;
}

let context: CanvasRenderingContext2D | null | undefined;
function canvasColor(css: string): string | null {
  context ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!context) return null;
  // An invalid value leaves fillStyle as it was, so two different starting colours tell it apart.
  context.fillStyle = '#000'; context.fillStyle = css;
  const first = context.fillStyle;
  context.fillStyle = '#fff'; context.fillStyle = css;
  return first === context.fillStyle ? String(first) : null;
}
