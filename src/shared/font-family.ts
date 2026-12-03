import type { Doc } from './types.ts';

export const isSystemFontFamily = (family: string): boolean =>
  /^(?:serif|sans-serif|monospace|system-ui|cursive|fantasy|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|math|emoji|fangsong|-apple-system|BlinkMacSystemFont)$/i.test(family);

// Shared by the stage and editor font-sync gates: only these node fields can change which fonts a page needs.
// Parent and instance state change what a node inherits or shows; a custom property can feed font-family: var(--x).
const fontPart = (styles?: readonly (readonly [string, ...unknown[]])[]) => styles?.filter(([name]) => name.startsWith('font') || name.startsWith('--'));
export const fontKey = (node?: Doc['nodes'][string]) => node && JSON.stringify([node.type, node.tag, node.parent, node.state, fontPart(node.styles), fontPart(node.off), node.states && Object.values(node.states).map(fontPart), /font/i.test(node.text ?? '') && node.text, /font/i.test(node.svg ?? '') && node.svg]);
