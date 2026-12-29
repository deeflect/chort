import { describe, expect, it } from 'vitest';
import type { Actor, Doc, Node } from '../src/shared/types.ts';
import { applyOperation } from '../src/core/doc/ops.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { formatTokensCss } from '../src/core/handoff.ts';
import { formatShadcnTokensCss, formatTailwindTokensCss, formatThemeBlocksCss, isSafeTokenValue } from '../src/shared/tokens.ts';
import { tokenUses, usesToken } from '../src/web/app/editor/layerFilter.ts';

const node = (id: string, parent: string, order: string, styles: Node['styles'] = [], extra: Partial<Node> = {}): Node =>
  ({ id, type: 'frame', name: id, parent, order, styles, ...extra });
const doc = {
  schema: 1, nextId: 1, dividers: {}, tokens: { '--color-primary': '#303ee8', '--color-primary-hover': '#1d28c1' }, tokenMeta: {}, comments: {},
  pages: { p: { id: 'p', name: 'Page', order: 'a', background: '' }, q: { id: 'q', name: 'Other', order: 'b', background: '' } },
  nodes: Object.fromEntries([
    node('board', 'p', 'a'),
    node('header', 'board', 'a'),
    node('button', 'header', 'a', [['color', 'var(--color-primary)'], ['border-color', 'var( --color-primary , red)']]), // repeated: one layer
    node('hover', 'header', 'b', [], { states: { hover: [['background-color', 'var(--color-primary)']] } }), // bound only in a state
    node('near', 'board', 'b', [['color', 'var(--color-primary-hover)']]), // a longer name, not a use
    node('defines', 'board', 'c', [['--accent', 'var(--color-primary)']]), // a definition, not a use
    node('off', 'board', 'd', [], { off: [['color', 'var(--color-primary)']] }), // disabled declaration
    node('elsewhere', 'q', 'a', [['color', 'var(--color-primary)']]), // another page
  ].map(item => [item.id, item])),
} as Doc;

describe('token uses', () => {
  it('counts each bound layer on the page once, including states, but not definitions, longer names, disabled values or other pages', () => {
    const { matches, rows } = tokenUses(doc, 'p', '--color-primary');
    expect(matches).toEqual(['button', 'hover']);
    expect(rows.map(row => [row.node.id, row.depth, row.expanded])).toEqual([['board', 0, true], ['header', 1, true], ['button', 2, false], ['hover', 2, false]]);
    expect(tokenUses(doc, 'p', '--color-primary-hover').matches).toEqual(['near']);
    expect(tokenUses(doc, 'q', '--color-primary').matches).toEqual(['elsewhere']);
  });
  it('escapes token names and matches fallbacks', () => {
    expect(usesToken(node('a', 'p', 'a', [['width', 'var(--size\\.5, 4px)']]), '--size\\.5')).toBe(true);
    expect(usesToken(node('a', 'p', 'a', [['width', 'var(--sizeX5)']]), '--size.5')).toBe(false);
  });

  it('rejects CSS injection in setTokens and strips unsafe token declarations across all CSS export formats', () => {
    const actor: Actor = { kind: 'human', id: 'local', name: 'You' };
    const badNames = ['color', '--bad name', '--bad; } body { background: red', '--bad:red'];
    const badValues = [
      '#fff; } body { background: url(https://evil.test/pwn)',
      '#fff } @import "https://evil.test/a.css"; :root {',
      '#fff { color: red }',
      'red /* comment',
      '12px */ body { color: red }',
      'red \\69 mport',
      'u\\72 l(https://evil.test/a.png)',
      '#fff</style><script>alert(1)</script>',
      '10px < 20px',
      '20px > 10px',
      '"Inter, sans-serif',
      "'Inter, sans-serif",
      '"Inter", "Geist, sans-serif',
      '"\'"\'',
      'url(https://evil.test/a.png)',
      'url("https://evil.test/a.png")',
      'image-set("https://evil.test/a.png" 1x)',
      '-webkit-image-set("https://evil.test/a.png" 1x)',
      'image("https://evil.test/a.png")',
      'src("https://evil.test/a.png")',
      'paint(worklet)',
      'expression(alert(1))',
      '@import "https://evil.test/a.css"',
      'javascript:alert(1)',
      'red\n@import "https://evil.test/a.css"',
      'red\x00',
      'red\x7f',
      '   ',
    ];

    for (const badName of badNames) {
      expect(() => parseOperation('setTokens', { set: { [badName]: '#ffffff' } }, actor)).toThrow();
      expect(() => parseOperation('setTokens', { themes: { dark: { [badName]: '#000000' } } }, actor)).toThrow();
      expect(() => applyOperation(structuredClone(doc), { name: 'setTokens', args: { set: { [badName]: '#ffffff' } } })).toThrow();
    }
    for (const badValue of badValues) {
      expect(isSafeTokenValue(badValue), badValue).toBe(false);
      expect(() => parseOperation('setTokens', { set: { '--color-primary': badValue } }, actor), badValue).toThrow();
      expect(() => parseOperation('setTokens', { themes: { dark: { '--color-primary': badValue } } }, actor), badValue).toThrow();
      expect(() => applyOperation(structuredClone(doc), { name: 'setTokens', args: { set: { '--color-primary': badValue } } }), badValue).toThrow();
      expect(() => applyOperation(structuredClone(doc), { name: 'setTokens', args: { themes: { dark: { '--color-primary': badValue } } } }), badValue).toThrow();
    }

    // Valid setTokens, balanced quoted font stacks, local content-addressed media URLs, and theme overrides (including null reset) still succeed.
    const validFontStacks = [
      '"Inter", sans-serif',
      "'Geist Mono', 'SF Mono', monospace",
      '"Playfair Display", "Times New Roman", serif',
      '"Builder\'s Sans", sans-serif',
    ];
    for (const stack of validFontStacks) {
      expect(isSafeTokenValue(stack), stack).toBe(true);
    }
    const localAssetUrl = `url(assets/${'a'.repeat(64)}.png)`;
    expect(isSafeTokenValue(localAssetUrl)).toBe(true);

    const clean = structuredClone(doc);
    applyOperation(clean, parseOperation('setTokens', {
      set: {
        '--shadow-card': '0 10px 25px -5px rgba(0, 0, 0, 0.2)',
        '--font-sans': '"Inter", sans-serif',
        '--font-mono': "'Geist Mono', monospace",
        '--hero-bg': localAssetUrl,
      },
      meta: { '--font-sans': { type: 'fontFamily' }, '--font-mono': { type: 'fontFamily' } },
      themes: { dark: { '--color-primary': '#93c5fd', '--color-primary-hover': null } },
    }, actor));
    expect(clean.tokens['--shadow-card']).toBe('0 10px 25px -5px rgba(0, 0, 0, 0.2)');
    expect(clean.tokens['--font-sans']).toBe('"Inter", sans-serif');
    expect(clean.tokens['--font-mono']).toBe("'Geist Mono', monospace");
    expect(clean.themes?.dark?.['--color-primary']).toBe('#93c5fd');
    for (const format of [undefined, 'tailwind', 'shadcn'] as const) {
      const cleanCss = formatTokensCss(clean, format) ?? '';
      expect(cleanCss).toContain('"Inter", sans-serif');
      expect(cleanCss).toContain("'Geist Mono', monospace");
    }

    // Guard emission when formatting a tampered/legacy document loaded from disk.
    const tampered: Doc = {
      ...structuredClone(doc),
      tokens: {
        '--color-primary': '#303ee8',
        '--font-sans': '"Inter", sans-serif',
        '--evil-val': '#fff; } body { background: url(https://evil.test/x)',
        '--evil-name; } body { color: red': '#000000',
        '--evil-comment': '12px /* open',
        '--evil-close-comment': '12px */',
        '--evil-html': '#fff</style><script>alert(1)</script>',
        '--evil-quote': '"Inter, sans-serif',
        '--evil-url': 'url(https://evil.test/track.png)',
        '--evil-escape': 'u\\72 l(https://evil.test/esc.png)',
        '--evil-import': '@import "https://evil.test/a.css"',
        '--evil-del': '#fff\x7f',
      },
      tokenMeta: { '--color-primary': { type: 'color' }, '--font-sans': { type: 'fontFamily' }, '--evil-val': { type: 'color' } },
      themes: {
        dark: {
          '--color-primary': '#93c5fd',
          '--evil-val': '#111; } html { display: none',
          '--evil-url': 'url(https://evil.test/dark.png)',
        },
        'bad"] { } body { color: red } [data-theme="x': {
          '--color-primary': '#ff0000',
        },
      },
    };
    for (const format of [undefined, 'tailwind', 'shadcn'] as const) {
      const css = formatTokensCss(tampered, format) ?? '';
      expect(css).toContain('#303ee8');
      expect(css).toContain('#93c5fd');
      expect(css).toContain('"Inter", sans-serif');
      expect(css).not.toContain('evil.test');
      expect(css).not.toContain('display: none');
      expect(css).not.toContain('body {');
      expect(css).not.toContain('/* open');
      expect(css).not.toContain('</style>');
      expect(css).not.toContain('"Inter, sans-serif');
      expect(css).not.toContain('\x7f');
    }
    const entries = Object.entries(tampered.tokens);
    expect(formatThemeBlocksCss(tampered.themes, undefined, { entries }).join('\n')).not.toContain('body {');
    expect(formatTailwindTokensCss(entries, tampered.tokenMeta, entries, tampered.themes).css).not.toContain('evil.test');
    expect(formatShadcnTokensCss(entries, tampered.tokenMeta, entries, tampered.themes).css).not.toContain('evil.test');

    const allUnsafe: Doc = {
      ...structuredClone(doc),
      tokens: { '--evil': 'red; } body { color: red' },
    };
    expect(formatTokensCss(allUnsafe)).toBeUndefined();
  });
});
