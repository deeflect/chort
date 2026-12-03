import { describe, expect, it } from 'vitest';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import type { Doc } from '../src/shared/types.ts';
import { addDividerArgs, newTokenName, pageItems, removeDividerArgs, tokenGroups, tokenName, tokenPrefix } from '../src/web/app/editor/logic.ts';

function doc(): Doc {
  const d = emptyDoc();
  d.pages.p1 = { id: 'p1', name: 'One', order: 'a' } as Doc['pages'][string];
  d.pages.p2 = { id: 'p2', name: 'Two', order: 'c' } as Doc['pages'][string];
  d.dividers.d1 = { id: 'd1', order: 'b' } as Doc['dividers'][string];
  d.tokens = { '--color-bg': '#000', '--color-fg': '#FFF', '--radius-md': '8px', '--font-weight-bold': '700', '--brand': 'x' };
  return d;
}

describe('pages and dividers', () => {
  it('orders pages and dividers, builds arrangePages args', () => {
    const d = doc();
    expect(pageItems(d).map(item => item.kind === 'page' ? item.page.id : item.id)).toEqual(['p1', 'd1', 'p2']);
    expect(addDividerArgs(d, 'p2').order).toEqual(['p1', 'd1', 'p2', { type: 'divider' }]);
    expect(removeDividerArgs(d, 'd1')).toEqual({ order: ['p1', 'p2'], removeDividerIds: ['d1'] });
  });
});

describe('tokens', () => {
  it('groups by type with short names, drops empty groups, searches', () => {
    const d = doc();
    expect(tokenGroups(d, '').map(g => [g.type, g.rows.map(r => r.short)])).toEqual([['color', ['bg', 'fg']], ['radius', ['md']], ['fontWeight', ['bold']], ['other', ['brand']]]);
    expect(tokenGroups(d, '#fff').map(g => g.rows.map(r => r.name))).toEqual([['--color-fg']]);
    expect(tokenPrefix(d, '--font-weight-bold')).toBe('--font-weight-');
  });
  it('groups shadcn semantic tokens and keeps --sidebar-width out of colors', () => {
    const d = emptyDoc();
    d.tokens = { '--background': '#fff', '--sidebar-border': '#eee', '--chart-1': '#0af', '--radius': '8px', '--sidebar-width': '16rem' };
    expect(tokenGroups(d, '').map(g => [g.type, g.rows.map(r => r.name)])).toEqual([
      ['color', ['--background', '--chart-1', '--sidebar-border']],
      ['radius', ['--radius']],
      ['other', ['--sidebar-width']],
    ]);
  });
  it('refuses invalid or taken names', () => {
    const d = doc();
    expect(tokenName(d, '--color-', 'accent')).toBe('--color-accent');
    expect(tokenName(d, '--color-', 'fg')).toBeNull();
    expect(tokenName(d, '--color-', 'fg', '--color-fg')).toBe('--color-fg');
    expect(tokenName(d, '--color-', 'a b')).toBeNull();
    expect(tokenName(d, '--color-', '')).toBeNull();
    d.tokens['--color-new'] = '#111';
    expect(newTokenName(d, '--color-')).toBe('--color-new-2');
  });
});
