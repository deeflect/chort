import { expect, it } from 'vitest';
import { formatShadcnTokensCss, formatTailwindTokensCss } from '../src/shared/tokens.ts';

const entries: [string, string][] = [['--primary', '#123456'], ['--color-primary', 'var(--primary)']];
const meta = { '--primary': { type: 'color' }, '--color-primary': { type: 'color' } };
const themes = { dark: { '--primary': '#ddeeff', '--color-primary': '#ff6600' } };

for (const format of [formatTailwindTokensCss, formatShadcnTokensCss]) {
  it(format.name + ' keeps independent hover and rest colors after a theme edit', () => {
    for (const all of [entries, [...entries].reverse()]) {
      const { css, map } = format(all, meta, all, themes);
      const rest = map.get('--primary'), hover = map.get('--color-primary');
      expect(rest).not.toBe(hover);
      expect(css).toContain(hover + ': var(' + rest + ');');
      const dark = css.split('[data-theme="dark"]')[1].split('}')[0];
      expect(dark).toContain(rest + ': #ddeeff;');
      expect(dark).toContain(hover + ': #ff6600;');
      expect(format([entries[1]], meta, all, themes).map).toEqual(map);
    }
  });
}

it('still folds the standard shadcn alias when only the base changes', () => {
  const { css, map } = formatShadcnTokensCss(entries, meta, entries, { dark: { '--primary': '#ddeeff' } });
  expect(map.get('--color-primary')).toBe('--primary');
  expect(css).not.toContain('--primary: var(--primary)');
  expect(css.match(/--color-primary: var\(--primary\)/g)).toHaveLength(1);
});
