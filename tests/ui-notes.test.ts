import { describe, expect, it } from 'vitest';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import type { Doc } from '../src/shared/types.ts';
import { notesMarkdown, pageItems, pageNotes } from '../src/web/app/editor/logic.ts';

const node = (id: string, name: string, parent: string, order: string, extra: Partial<Doc['nodes'][string]> = {}) =>
  ({ id, type: 'frame', name, parent, order, styles: [], ...extra }) as Doc['nodes'][string];

function doc(): Doc {
  const d = emptyDoc();
  d.pages = { p1: { id: 'p1', name: 'Home', order: 'b', background: '', note: 'Dark only.' }, ar: { id: 'ar', name: 'Archive', order: 'a', background: '', archive: true } };
  d.nodes = {
    right: node('right', 'Settings', 'p1', 'a', { styles: [['left', '900px'], ['top', '0px']], note: 'Modal on mobile.' }),
    left: node('left', 'Feed', 'p1', 'b', { styles: [['left', '0px'], ['top', '0px']] }),
    card: node('card', 'Card', 'left', 'a', { note: 'Hover lifts 2px.\nPress scales 0.98.' }),
    title: node('title', 'Title', 'card', 'a', { type: 'text', note: 'Clamp to 2 lines.' }),
    plain: node('plain', 'Empty', 'p1', 'c', { styles: [['left', '400px']] }),
  };
  return d;
}

describe('notes', () => {
  it('lists noted boards left to right with noted descendants in tree order', () => {
    expect(pageNotes(doc(), 'p1').map(board => [board.node.id, board.layers.map(layer => layer.id)])).toEqual([['left', ['card', 'title']], ['right', []]]);
  });
  it('indexes the document nodes only once to collect page notes', () => {
    const d = doc();
    let scans = 0;
    d.nodes = new Proxy(d.nodes, { ownKeys: nodes => { scans++; return Reflect.ownKeys(nodes); } });
    expect(pageNotes(d, 'p1')).toHaveLength(2);
    expect(scans).toBe(1);
  });
  it('builds the Markdown handoff', () => {
    expect(notesMarkdown(doc(), 'p1')).toBe([
      '# Home', '', 'Dark only.', '',
      '## Feed', '- **Card:** Hover lifts 2px.', '  Press scales 0.98.', '- **Title:** Clamp to 2 lines.', '',
      '## Settings', 'Modal on mobile.', '',
    ].join('\n'));
  });
  it('keeps the Archive page last in the pages list', () => {
    expect(pageItems(doc()).map(item => item.kind === 'page' && item.page.id)).toEqual(['p1', 'ar']);
  });
});
