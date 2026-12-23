import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { create } from 'fontkitten';
import type { createFonts } from '../fonts.ts';
import { isSystemFontFamily } from '../../shared/font-family.ts';

type Fonts = Pick<ReturnType<typeof createFonts>, 'info' | 'read'>;
type Used = { family: string; weights: string[]; styles: string[]; source?: string };

// Bundle only faces for which we ship the full licence and can identify the copyright owner.
function copyright(data: Uint8Array) {
  try {
    const face = create(Buffer.from(data));
    return face.isCollection ? undefined : face.copyright?.trim();
  } catch { return undefined; }
}

const GENERIC = /^(?:serif|sans-serif|monospace|system-ui|cursive|fantasy|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|math|emoji|fangsong)$/i;

// Without a generic family a missing font renders in the browser default (Times), not a font of the same kind.
export function genericFor(family: string, category?: string) {
  if (category === 'monospace' || /\bmono\b|code|courier|consolas|menlo/i.test(family)) return 'monospace';
  if (category === 'serif' || /\bserif\b/i.test(family) && !/\bsans\b/i.test(family) || /^(?:georgia|times(?: new roman)?|garamond|baskerville|palatino|cambria|merriweather|lora|playfair display)$/i.test(family)) return 'serif';
  if (category === 'handwriting') return 'cursive';
  return 'sans-serif';
}

export function portableFamily(value: string, categories: ReadonlyMap<string, string | undefined>, tokens: Record<string, string>) {
  const stack = value.replace(/\s*!important\s*$/i, '');
  let resolved = stack;
  for (let i = 0; i < 6 && resolved.includes('var('); i++) {
    const token = /^var\(\s*(--[\w-]+)\s*\)$/.exec(resolved.trim());
    if (!token || !tokens[token[1]]) return value;
    resolved = tokens[token[1]];
  }
  if (/var\(|^(?:inherit|initial|unset|revert(?:-layer)?)$/i.test(resolved)) return value;
  const families = resolved.split(',').map(part => part.trim().replace(/^["']|["']$/g, ''));
  if (families.some(family => GENERIC.test(family))) return value;
  const first = families.find(family => !isSystemFontFamily(family)) ?? families[0];
  return stack + ', ' + genericFor(first, categories.get(first.toLowerCase())) + value.slice(stack.length);
}

const face = (family: string, weight: number | string, style: string, url: string) =>
  `@font-face {\n  font-family: ${JSON.stringify(family)};\n  font-style: ${style};\n  font-weight: ${weight};\n  font-display: swap;\n  src: url(${JSON.stringify(url)}) format("woff2");\n}\n`;

// The app ships Fontsource's variable Inter (Latin, 100–900, normal and italic) for its own UI; packaging copies these files.
export const BUNDLED_INTER = 'node_modules/@fontsource-variable/inter/files';
const interFile = (style: string) => `inter-latin-wght-${style}.woff2`;

// Self-hosts the Fontsource files the Draft already cached for the faces it uses, and Inter from the app itself.
// Never downloads, so the site needs no font network; anything not embedded exactly as drawn is reported.
export async function astroFonts(used: Used[], fonts?: Fonts, appRoot?: string) {
  const css: string[] = [], files = new Map<string, Uint8Array>(), notices: string[] = [], missing: string[] = [], substituted: string[] = [];
  const categories = new Map<string, string | undefined>();
  for (const font of used) {
    if (isSystemFontFamily(font.family)) continue;
    const styles = [...new Set(font.styles.map(style => style === 'normal' ? 'normal' : 'italic'))];
    if (appRoot && font.family.toLowerCase() === 'inter') {
      const bundled = await Promise.all(styles.map(style => readFile(join(appRoot, BUNDLED_INTER, interFile(style))).catch(() => undefined)));
      const owner = bundled.every(Boolean) ? copyright(bundled[0]!) : undefined;
      if (owner) {
        categories.set('inter', 'sans-serif');
        styles.forEach((style, i) => {
          files.set('public/fonts/' + interFile(style), bundled[i]!);
          css.push(face('Inter', '100 900', style, '/fonts/' + interFile(style)));
        });
        notices.push(`Inter: OFL-1.1 (https://openfontlicense.org). ${owner}`);
        continue;
      }
    }
    const info = fonts ? await fonts.info(font.family).catch(() => undefined) : undefined;
    categories.set(font.family.toLowerCase(), info?.category);
    if (info?.source === 'local') { missing.push(`${font.family} (installed on this computer only)`); continue; }
    if (!info || info.source !== 'catalogue') { missing.push(font.family); continue; }
    if (info.license?.type !== 'OFL-1.1') { missing.push(`${font.family} (licence ${info.license?.type ?? 'unknown'})`); continue; }
    const owners = new Set<string>(), absent: string[] = [];
    let skipped = false;
    // shortcut: Used keeps weights and styles apart, so every weight × style pair is checked and may over-report; pair them in handoff.ts if that misleads.
    for (const style of styles) for (const wanted of new Set(font.weights.map(Number).filter(Number.isFinite))) {
      const candidates = info.files.filter(file => file.style === style);
      // The Draft renders the nearest cached weight, so the site ships that same file.
      const best = candidates.reduce<typeof candidates[number] | undefined>((at, file) => !at || Math.abs(file.weight - wanted) < Math.abs(at.weight - wanted) || file.weight === at.weight && file.subset === 'latin' ? file : at, undefined);
      const label = `${wanted}${style === 'italic' ? ' italic' : ''}`;
      if (!best) { absent.push(label); continue; }
      if (best.weight !== wanted) substituted.push(`${font.family} ${label} uses the cached ${best.weight} file`);
      const name = best.url.slice('/fonts/'.length);
      if (files.has('public/fonts/' + name)) continue;
      const data = await fonts!.read(name).catch(() => undefined);
      if (!data) { absent.push(label); continue; }
      const owner = info.license.attribution || copyright(data);
      if (!owner) { skipped = true; continue; }
      owners.add(owner);
      files.set('public/fonts/' + name, data);
      css.push(face(info.family, best.weight, best.style, best.url));
    }
    if (skipped) missing.push(`${font.family} (missing copyright notice)`);
    if (!owners.size) { if (!skipped) missing.push(`${font.family} (no cached files)`); continue; }
    if (absent.length) missing.push(`${font.family} ${absent.join(', ')} (not cached)`);
    notices.push(`${info.family}: ${info.license.type}${info.license.url ? ` (${info.license.url})` : ''}. ${[...owners].join('; ')}`);
  }
  if (notices.length) files.set('public/fonts/LICENSES.txt', new TextEncoder().encode(`Fonts from Fontsource, redistributed under their licences:\n${notices.map(line => `- ${line}`).join('\n')}\n`));
  return { css: css.join('\n'), files, categories, missing, substituted };
}
