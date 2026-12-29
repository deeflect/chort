import { describe, expect, it } from 'vitest';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import type { Comment, Doc } from '../src/shared/types.ts';
import { resolveDraftAnchor, snapshotDraft } from '../src/web/app/editor/draftAnchor.ts';
import { areaBetween, attachmentName, clipboardImages, DEFAULT_PREFS, filterThreads, isCommentImage, nodeLabel, openCount, pageOfNode, panIntoView, readPrefs, replyLabel, threadAuthors, threads } from '../src/web/app/editor/logic.ts';

const you = { kind: 'human' as const, id: 'local', name: 'You' };
const comment = (id: string, at: string, status: 'open' | 'resolved' = 'open'): Comment =>
  ({ id, nodeId: 'n2', offset: { x: 0, y: 0 }, status, messages: [{ author: you, text: id, at }] });

function doc(comments: Comment[]): Doc {
  const d = emptyDoc();
  d.pages.p1 = { id: 'p1', name: 'Page', order: 'a' } as Doc['pages'][string];
  d.nodes.n1 = { id: 'n1', type: 'frame', name: 'Recipes', parent: 'p1' } as Doc['nodes'][string];
  d.nodes.n2 = { id: 'n2', type: 'frame', name: 'Card', parent: 'n1' } as Doc['nodes'][string];
  for (const c of comments) d.comments[c.id] = c;
  return d;
}

describe('threads', () => {
  it('splits open and resolved, each newest first', () => {
    const d = doc([comment('a', '2026-11-14T10:00:00Z'), comment('b', '2026-11-14T12:00:00Z', 'resolved'), comment('c', '2026-11-14T11:00:00Z'), comment('d', '2026-11-14T09:00:00Z', 'resolved')]);
    const { open, resolved } = threads(d);
    expect(open.map(c => c.id)).toEqual(['c', 'a']);
    expect(resolved.map(c => c.id)).toEqual(['b', 'd']);
    expect(openCount(d)).toBe(2);
    expect(openCount(null)).toBe(0);
  });
  it('labels a node with its parent and resolves page-anchored comments', () => {
    const d = doc([]);
    expect(nodeLabel(d, 'n2')).toBe('Recipes / Card');
    expect(nodeLabel(d, 'n1')).toBe('Recipes');
    expect(nodeLabel(d, 'p1')).toBe('Page');
    expect(pageOfNode(d, 'p1')).toBe('p1');
    expect(nodeLabel(d, 'gone')).toBe('');
    const canvasDoc = doc([{ id: 'p', nodeId: 'p1', offset: { x: -120, y: 80 }, status: 'open', messages: [{ author: you, text: 'Canvas note', at: '2026-11-14T10:00:00Z' }] }]);
    expect(filterThreads(canvasDoc, DEFAULT_PREFS.threads, 'page', 'p1').map(c => c.id)).toEqual(['p']);
    expect(filterThreads(canvasDoc, { ...DEFAULT_PREFS.threads, scope: 'page' }, '', 'p1').map(c => c.id)).toEqual(['p']);
  });
  it('counts replies after the first message', () => {
    const reply = { author: you, text: 'r', at: '2026-11-14T10:00:00Z' };
    const c = comment('a', '2026-11-14T09:00:00Z');
    expect(replyLabel(c)).toBe('');
    expect(replyLabel({ ...c, messages: [...c.messages, reply] })).toBe('1 reply');
    expect(replyLabel({ ...c, messages: [...c.messages, reply, reply, reply] })).toBe('3 replies');
    expect(replyLabel({ ...c, messages: [] })).toBe('');
  });
});

describe('panIntoView', () => {
  const camera = { x: 100, y: 50, zoom: 2 };
  const viewport = { width: 800, height: 600 };
  it('keeps the camera when the rect is visible', () => {
    expect(panIntoView(camera, { x: 200, y: 200, width: 100, height: 100 }, viewport)).toBe(camera);
  });
  it('shifts the least to bring an off-screen rect in, without zooming', () => {
    expect(panIntoView(camera, { x: 1000, y: 200, width: 100, height: 100 }, viewport)).toEqual({ x: 100 - 348, y: 50, zoom: 2 });
    expect(panIntoView(camera, { x: -300, y: -200, width: 100, height: 100 }, viewport)).toEqual({ x: 100 + 348, y: 50 + 248, zoom: 2 });
  });
  it('aligns the top-left of a rect larger than the viewport', () => {
    expect(panIntoView(camera, { x: 10, y: 10, width: 2000, height: 100 }, viewport)).toEqual({ x: 138, y: 88, zoom: 2 });
  });
});

describe('filterThreads', () => {
  const agent = { kind: 'agent' as const, id: 'claude', name: 'Claude' };
  const d = doc([comment('a', '2026-11-14T10:00:00Z'), comment('b', '2026-11-14T12:00:00Z', 'resolved'), comment('c', '2026-11-14T11:00:00Z')]);
  d.comments.c.messages[0].author = agent;
  d.comments.c.messages[0].text = 'Tighten the spacing';
  const base = DEFAULT_PREFS.threads;
  const ids = (list: Comment[]) => list.map(c => c.id);
  it('hides resolved by default and sorts', () => {
    expect(ids(filterThreads(d, base, '', 'p1'))).toEqual(['c', 'a']);
    expect(ids(filterThreads(d, { ...base, resolved: true }, '', 'p1'))).toEqual(['b', 'c', 'a']);
    expect(ids(filterThreads(d, { ...base, resolved: true, sort: 'oldest' }, '', 'p1'))).toEqual(['a', 'c', 'b']);
    expect(ids(filterThreads(d, { ...base, resolved: true, sort: 'unresolved' }, '', 'p1'))).toEqual(['c', 'a', 'b']);
  });
  it('filters by author, page and search', () => {
    expect(threadAuthors(d).map(a => a.id)).toEqual(['local', 'claude']);
    expect(ids(filterThreads(d, { ...base, hidden: ['agent:claude'] }, '', 'p1'))).toEqual(['a']);
    expect(ids(filterThreads(d, { ...base, scope: 'page' }, '', 'other'))).toEqual([]);
    expect(ids(filterThreads(d, base, 'spacing', 'p1'))).toEqual(['c']);
    expect(ids(filterThreads(d, base, 'recipes', 'p1'))).toEqual(['c', 'a']);
  });
  it('scopes the list and the open count to the current page unless All pages was chosen', () => {
    expect(ids(filterThreads(d, base, '', 'other'))).toEqual([]);
    expect(ids(filterThreads(d, { ...base, scope: 'all' }, '', 'other'))).toEqual(['c', 'a']);
    expect(openCount(d, 'p1')).toBe(2);
    expect(openCount(d, 'other')).toBe(0);
    expect(openCount(d)).toBe(2);
    // The old allPages: true was a default saved with every view setting, so it reads as This page.
    expect(readPrefs({ threads: { allPages: true, resolved: true } }).threads).toEqual({ ...base, scope: 'page', resolved: true });
    expect(readPrefs({ threads: { scope: 'all' } }).threads.scope).toBe('all');
  });
});

describe('comment clipboard images', () => {
  const f = (name: string, type: string) => ({ name, type });
  it('extracts supported images from items without duplicating files, and falls back to files', () => {
    const png = f('image.png', 'image/png');
    const mp4 = f('clip.mp4', 'video/mp4');
    const svg = f('icon.svg', '');
    expect(clipboardImages({
      items: [{ kind: 'string', getAsFile: () => null }, { kind: 'file', getAsFile: () => png }, { kind: 'file', getAsFile: () => mp4 }],
      files: [png, mp4],
    })).toEqual([png]);
    expect(clipboardImages({ items: [], files: [png, svg, mp4] })).toEqual([png, svg]);
    expect(clipboardImages({ items: [{ kind: 'string', getAsFile: () => null }], files: [] })).toEqual([]);
    expect(clipboardImages(null)).toEqual([]);
  });
  it('checks comment image MIME types and synthesizes valid attachment names', () => {
    expect(isCommentImage(f('', 'image/png'))).toBe(true);
    expect(isCommentImage(f('photo.JPG', ''))).toBe(true);
    expect(isCommentImage(f('fav.ico', ''))).toBe(true);
    expect(isCommentImage(f('doc.pdf', 'application/pdf'))).toBe(false);
    expect(isCommentImage(f('movie.mp4', 'video/mp4'))).toBe(false);
    expect(attachmentName(f('', 'image/png'))).toBe('pasted-image.png');
    expect(attachmentName(f('   ', 'image/webp'))).toBe('pasted-image.webp');
    expect(attachmentName(f('shot.png', 'image/png'))).toBe('shot.png');
    expect(attachmentName(f('a'.repeat(250), 'image/png')).length).toBe(200);
  });
});

describe('areaBetween', () => {
  it('normalises a drag in any direction to whole px with at least 1px sides', () => {
    expect(areaBetween({ x: 80.4, y: 40.6 }, { x: 20.2, y: 10 })).toEqual({ x: 20, y: 10, width: 60, height: 31 });
    expect(areaBetween({ x: 5, y: 5 }, { x: 5.2, y: 5 })).toEqual({ x: 5, y: 5, width: 1, height: 1 });
  });
});

describe('draft comment reanchoring', () => {
  const tree = () => {
    const d = emptyDoc();
    d.pages.p1 = { id: 'p1', name: 'Page', order: 'a' } as Doc['pages'][string];
    d.pages.p2 = { id: 'p2', name: 'Other', order: 'b' } as Doc['pages'][string];
    d.nodes.n1 = { id: 'n1', type: 'frame', name: 'Pulse dark', parent: 'p1', order: 'a', styles: [['left', '100px'], ['top', '50px']] };
    d.nodes.n2 = { id: 'n2', type: 'frame', name: 'Card', parent: 'n1', order: 'a', styles: [['left', '20px'], ['top', '40px']] };
    d.nodes.n3 = { id: 'n3', type: 'text', name: 'Label', parent: 'n2', order: 'a', styles: [['left', '10px'], ['top', '5px']] };
    return d;
  };

  it('reanchors a replaced child onto its surviving ancestor using measured DOM offsets', () => {
    const before = tree();
    const rects: Record<string, { left: number; top: number; world?: { x: number; y: number } }> = {
      n1: { left: 400, top: 200, world: { x: 100, y: 50 } },
      n2: { left: 440, top: 360 },
      n3: { left: 500, top: 440 },
    };
    const snap = snapshotDraft(before, 'p1', 'n3', id => rects[id] ?? null, 2)!;
    const after = structuredClone(before);
    delete after.nodes.n3;
    delete after.nodes.n2;
    expect(resolveDraftAnchor(snap, after, { x: 5, y: 5 })).toEqual({ nodeId: 'n1', offset: { x: 55, y: 125 } });

    delete after.nodes.n1;
    expect(resolveDraftAnchor(snap, after, { x: 5, y: 5 }, { x: 2, y: 3, width: 40, height: 20 })).toEqual({
      nodeId: 'p1', offset: { x: 155, y: 175 }, region: { x: 152, y: 173, width: 40, height: 20 },
    });
  });

  it('falls back to authored left/top when unmounted and handles hidden or moved nodes', () => {
    const before = tree();
    const snap = snapshotDraft(before, 'p1', 'n3')!;
    expect(resolveDraftAnchor(snap, before, { x: 5, y: 5 })).toBeNull();

    const hidden = structuredClone(before);
    hidden.nodes.n2.styles.push(['display', 'none']);
    expect(resolveDraftAnchor(snap, hidden, { x: 5, y: 5 })).toEqual({ nodeId: 'n1', offset: { x: 35, y: 50 } });

    const moved = structuredClone(before);
    moved.nodes.n3.parent = 'p2';
    expect(resolveDraftAnchor(snap, moved, { x: 5, y: 5 })).toEqual({ nodeId: 'n2', offset: { x: 15, y: 10 } });
  });
});
