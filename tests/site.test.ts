import { describe, expect, it } from 'vitest';
import { render } from '../site/src/render.tsx';
import { buildOrder, stepOrder } from '../site/src/firstLoad.ts';
import { pick } from '../site/src/agent.ts';
import { placeCard } from '../site/src/Pin.tsx';
import { inertPress } from '../site/src/AppPreview.tsx';

describe('landing page prerender', () => {
  const html = render();
  const text = html.replace(/<[^>]+>/g, ''); // the bento numbers wrap each digit for the hover roll
  it('carries the finished copy', () => {
    for (const copy of ['Agents draw. You direct', 'Nobody pays', '$0', '~6k', 'Tokens for the whole tool list', '75,953', 'Agent calls from my own design sessions with similar MCP tools',
      'Give your agent', 'No account. No call limits.', 'Articles'])
      expect(text).toContain(copy);
  });
  it('links the footer name straight to the website, with no card', () => {
    expect(html).toMatch(/<a class="text-link footer-dee interactive" href="https:\/\/deeflect.com" target="_blank" rel="noreferrer">Dee<svg/);
    expect(html).not.toContain('profile-card');
  });
  it('has no connect command and no tool count', () => {
    expect(html).not.toContain('claude mcp add');
    expect(html).not.toContain('Agent tools over MCP');
  });
  it('has exactly one h1', () => { expect(html.match(/<h1[\s>]/g)).toHaveLength(1); });
});

describe('arrival step order', () => {
  it('groups rows by key and puts pass 2 after the text of its own section only', () => {
    const items = [
      { key: '', section: 0, pass: 1 }, // nav
      { key: 'b1', section: 1, pass: 1 }, { key: 'b1', section: 1, pass: 1 },
      { key: 'b2a', section: 1, pass: 2 }, { key: 'b2t', section: 1, pass: 1 },
      { key: 'b3a', section: 1, pass: 2 }, { key: 'b3t', section: 1, pass: 1 },
      { key: '', section: 2, pass: 1 }, { key: '', section: 2, pass: 1 },
    ];
    expect(stepOrder(items)).toEqual([[0], [1, 2], [4], [6], [3], [5], [7], [8]]);
  });
  it('keeps bare data-land rows (rendered as "true") apart', () => {
    const items = [{ key: 'true', section: 0, pass: 1 }, { key: 'h1', section: 1, pass: 1 }, { key: 'true', section: 1, pass: 1 }, { key: 'true', section: 1, pass: 1 }];
    expect(stepOrder(items)).toEqual([[0], [1], [2], [3]]);
  });
});

describe('first-load build order', () => {
  it('one call per section, the numbers row split off, then each graphic on its own', () => {
    const items = [
      { key: 'true', section: 0, pass: 1 }, // nav
      { key: 'h1', section: 1, pass: 1 }, { key: 'true', section: 1, pass: 1 }, // hero
      { key: 'b1', section: 2, pass: 1, build: 'numbers' }, { key: 'b1', section: 2, pass: 1, build: 'numbers' },
      { key: 'b2a', section: 2, pass: 2 }, { key: 'b2t', section: 2, pass: 1 }, { key: 'b2a', section: 2, pass: 2 }, { key: 'b2t', section: 2, pass: 1 },
      { key: 'footer', section: 3, pass: 1 }, { key: 'footer', section: 3, pass: 1 },
    ];
    expect(buildOrder(items)).toEqual([[0], [1, 2], [3, 4], [6, 8], [5], [7], [9, 10]]);
  });
});

describe('mischief picker', () => {
  const seq = (...values: number[]) => () => values.shift() ?? 0;
  it('never repeats the last spot and returns null when nothing else is in view', () => {
    expect(pick([{ id: 'plan', swapped: false }], 'plan')).toBeNull();
    expect(pick([{ id: 'plan', swapped: false }, { id: 'undo', swapped: false }], 'plan', seq(0.9, 0.9))).toBe('undo');
  });
  it('puts a swapped one back now and then, else edits a fresh one', () => {
    const spots = [{ id: 'plan' as const, swapped: true }, { id: 'undo' as const, swapped: false }];
    expect(pick(spots, null, seq(0.1, 0))).toBe('plan');
    expect(pick(spots, null, seq(0.9, 0))).toBe('undo');
  });
});

describe('pin card placement', () => {
  const pin = { left: 500, top: 300, right: 524, bottom: 324 }, area = { left: 0, top: 0, right: 1440, bottom: 900 };
  it('goes right of the pin, top-aligned', () => {
    expect(placeCard(pin, 240, 80, area)).toEqual({ x: 532, y: 300 });
  });
  it('flips left when the right side has no room and stays inside the area', () => {
    expect(placeCard(pin, 240, 80, { ...area, right: 700 })).toEqual({ x: 252, y: 300 });
    expect(placeCard(pin, 240, 80, { ...area, bottom: 350 })).toEqual({ x: 532, y: 270 });
  });
});

describe('inert press', () => {
  it('restarts the dip on the nearest inert piece and ignores the rest', () => {
    const log: string[] = [];
    const piece = { offsetWidth: 0, classList: { remove: (c: string) => log.push(`-${c}`), add: (c: string) => log.push(`+${c}`) } };
    expect(inertPress({ target: { closest: () => piece } as unknown as EventTarget })).toBe(piece);
    expect(log).toEqual(['-is-pressed-inert', '+is-pressed-inert']);
    expect(inertPress({ target: { closest: () => null } as unknown as EventTarget })).toBeNull();
    expect(inertPress({ target: null })).toBeNull();
  });
});
