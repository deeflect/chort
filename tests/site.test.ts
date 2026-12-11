import { describe, expect, it } from 'vitest';
import { render } from '../site/src/render.tsx';
import { buildOrder, stepOrder } from '../site/src/firstLoad.ts';
import { release } from '../site/src/fixtures.ts';

describe('landing page prerender', () => {
  const html = render();
  const text = html.replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'");
  it('carries the finished copy', () => {
    for (const copy of ['Direct agents on the canvas', 'Token themes and plain folders', 'What annoyed me enough to build it', 'Stop paying for', 'moving rectangles',
      'Download for Mac', `v${release.version}`, 'Apple silicon', 'AGPL-3.0', 'Kestrel.chort-code', 'chort code check', "Undo Claude's turn", `Release ${release.version}`, '2 of 3',
      '$0', '~6k', '75,953', 'Dee, design engineer', 'No account. No call limits.', 'Free beta. Open source under AGPL-3.0.', 'Articles',
      'Claude Code', 'Codex', 'Antigravity', 'Grok Build', 'OpenCode', 'Gemini CLI'])
      expect(text).toContain(copy);
  });
  it('has exactly one h1, and the selection labels stay out of its text', () => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)![1].replace(/<[^>]+>/g, '')).toBe('Agents draw.You direct');
  });
  it('links the footer name straight to the website, and renders no profile card', () => {
    expect(html).toMatch(/<a class="footer-dee" href="https:\/\/deeflect.com" target="_blank" rel="noreferrer">Dee<svg/);
    expect(html).not.toContain('profile-card');
  });
  it('hides nothing in the prerender: scroll reveal is armed by the script only', () => {
    expect(html).not.toMatch(/class="[^"]*\bis-hidden\b/);
  });
  it('marks every top-level block for the first-load build', () => {
    expect(html.match(/data-land=/g)!.length).toBeGreaterThanOrEqual(9); // nav row, hero, workbench, 2 chapters, why, close, 2 footer rows
  });
  it('has no connect command and no tool count', () => {
    expect(html).not.toContain('claude mcp add');
    expect(html).not.toContain('Agent tools over MCP');
  });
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
