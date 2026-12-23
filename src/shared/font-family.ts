import type { Doc } from './types.ts';

export const isSystemFontFamily = (family: string): boolean =>
  /^(?:serif|sans-serif|monospace|system-ui|cursive|fantasy|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|math|emoji|fangsong|-apple-system|BlinkMacSystemFont)$/i.test(family);
// The weight a family serves for a requested one: itself, else the closest it has.
export const nearestWeight = (weights: readonly number[], weight: number): number | undefined =>
  weights.includes(weight) ? weight : weights.reduce<number | undefined>((best, next) => best === undefined || Math.abs(next - weight) < Math.abs(best - weight) ? next : best, undefined);

// Local faces name their weight in words ("SemiBold Italic"); compound names go before the plain ones they contain.
const FACE_WEIGHTS: [RegExp, number][] = [[/thin|hairline/i, 100], [/(?:extra|ultra)[\s-]*light/i, 200], [/light/i, 300], [/medium/i, 500], [/(?:semi|demi)[\s-]*bold/i, 600], [/(?:extra|ultra)[\s-]*bold/i, 800], [/black|heavy/i, 900], [/bold/i, 700]];
export const faceWeight = (style: string): number => Number(style.match(/\b([1-9]00)\b/)?.[1] ?? FACE_WEIGHTS.find(([pattern]) => pattern.test(style))?.[1] ?? 400);
export function localFamilies(faces: { family: string; style: string }[]) {
  const families = new Map<string, { family: string; weights: number[]; styles: string[] }>();
  for (const { family, style } of faces) {
    const entry = families.get(family) ?? families.set(family, { family, weights: [], styles: [] }).get(family)!;
    const weight = faceWeight(style);
    if (!entry.weights.includes(weight)) entry.weights.push(weight);
    if (!entry.styles.includes(style)) entry.styles.push(style);
  }
  for (const entry of families.values()) entry.weights.sort((a, b) => a - b);
  return [...families.values()];
}

// Shared by the stage and editor font-sync gates: only these node fields can change which fonts a page needs.
// Parent and instance state change what a node inherits or shows; a custom property can feed font-family: var(--x).
const fontPart = (styles?: readonly (readonly [string, ...unknown[]])[]) => styles?.filter(([name]) => name.startsWith('font') || name.startsWith('--'));
export const fontKey = (node?: Doc['nodes'][string]) => node && JSON.stringify([node.type, node.tag, node.parent, node.state, node.theme, fontPart(node.styles), fontPart(node.off), node.states && Object.values(node.states).map(fontPart), /font/i.test(node.text ?? '') && node.text, /font/i.test(node.svg ?? '') && node.svg]);
