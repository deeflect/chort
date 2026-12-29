import { describe, expect, it } from 'vitest';
import { coveredLabels, dropSlot, measure, resize, scaleRect, snapMove } from '../src/web/app/editor/logic.ts';

const r = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

describe('reorder slot', () => {
  const column = [{ id: 'a', rect: r(0, 0, 100, 20) }, { id: 'b', rect: r(0, 30, 100, 20) }, { id: 'c', rect: r(0, 60, 100, 20) }];
  const row = [{ id: 'a', rect: r(0, 0, 20, 100) }, { id: 'b', rect: r(30, 0, 20, 100) }, { id: 'c', rect: r(60, 0, 20, 100) }];
  // row-reverse: document order a b c sits on screen as c b a.
  const reversed = [{ id: 'a', rect: r(60, 0, 20, 100) }, { id: 'b', rect: r(30, 0, 20, 100) }, { id: 'c', rect: r(0, 0, 20, 100) }];

  it('finds the slot along a column', () => {
    expect(dropSlot(column, { x: 50, y: 5 }, 'column', ['c'])).toEqual({ before: 'a', at: 0, noop: false });
    expect(dropSlot(column, { x: 50, y: 52 }, 'column', ['a'])).toEqual({ before: 'c', at: 55, noop: false });
    expect(dropSlot(column, { x: 50, y: 95 }, 'column', ['a'])).toEqual({ before: undefined, at: 80, noop: false });
  });

  it('finds the slot along a row and a reversed row', () => {
    expect(dropSlot(row, { x: 52, y: 50 }, 'row', ['a'])).toEqual({ before: 'c', at: 55, noop: false });
    expect(dropSlot(reversed, { x: 52, y: 50 }, 'row-reverse', ['c'])).toEqual({ before: 'b', at: 55, noop: false });
    expect(dropSlot(reversed, { x: 95, y: 50 }, 'row-reverse', ['c'])).toEqual({ before: 'a', at: 80, noop: false });
    expect(dropSlot(reversed, { x: 2, y: 50 }, 'row-reverse', ['a'])).toEqual({ before: undefined, at: 0, noop: false });
  });

  it('is a no-op when the node would stay where it is', () => {
    expect(dropSlot(column, { x: 50, y: 25 }, 'column', ['b']).noop).toBe(true);
    expect(dropSlot(column, { x: 50, y: 52 }, 'column', ['b']).noop).toBe(true);
    expect(dropSlot(column, { x: 50, y: 95 }, 'column', ['c']).noop).toBe(true);
    expect(dropSlot(column, { x: 50, y: 95 }, 'column', ['x']).noop).toBe(false); // from another container
    expect(dropSlot([], { x: 0, y: 0 }, 'column', ['x'])).toEqual({ before: undefined, at: null, noop: false });
  });
});

describe('snapping', () => {
  it('snaps the nearest line within the threshold and draws its guide', () => {
    const snap = snapMove(r(103, 0, 50, 20), [r(0, 100, 100, 40)], 6);
    expect(snap.dx).toBe(-3);
    expect(snap.dy).toBe(0);
    expect(snap.guides).toContainEqual({ x1: 100, y1: 0, x2: 100, y2: 140 });
  });

  it('matches centres and leaves far lines alone', () => {
    expect(snapMove(r(27, 0, 50, 20), [r(0, 100, 100, 40)], 6).dx).toBe(-2); // centre 52 to 50
    expect(snapMove(r(120, 300, 50, 20), [r(0, 100, 100, 40)], 6)).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it('snaps only the lines asked for (resize edges)', () => {
    const snap = snapMove(r(0, 0, 97, 20), [r(100, 50, 10, 10)], 6, { x: [2], y: [] });
    expect(snap).toMatchObject({ dx: 3, dy: 0 });
    expect(snap.guides.every(line => line.x1 === line.x2)).toBe(true);
  });
});

describe('resize and scale', () => {
  it('resizes from the centre with ⌥', () => {
    expect(resize(r(0, 0, 100, 50), 'e', 10, 0, false, true, true)).toEqual(r(-10, 0, 120, 50));
    expect(resize(r(0, 0, 100, 50), 'nw', 10, 5, false, true, true)).toEqual(r(10, 5, 80, 40));
  });

  it('scales a member with the union box', () => {
    expect(scaleRect(r(50, 10, 50, 40), r(0, 0, 100, 50), r(0, 0, 200, 100))).toEqual(r(100, 20, 100, 80));
    expect(scaleRect(r(0, 0, 10, 10), r(0, 0, 10, 10), r(5, 5, 20, 10))).toEqual(r(5, 5, 20, 10));
  });
});

describe('measure', () => {
  it('measures the gaps between separate boxes', () => {
    expect(measure(r(0, 0, 100, 50), r(130, 0, 50, 50))).toEqual([{ x1: 100, y1: 25, x2: 130, y2: 25, value: 30 }]);
    expect(measure(r(0, 100, 100, 50), r(0, 0, 100, 60)).map(line => line.value)).toEqual([40]);
  });

  it('measures to the inner edges of a containing box', () => {
    expect(measure(r(16, 24, 100, 50), r(0, 0, 200, 100)).map(line => line.value)).toEqual([16, 84, 24, 26]);
  });

  it('measures edge to edge for overlapping boxes', () => {
    expect(measure(r(0, 0, 100, 100), r(50, 20, 100, 100)).map(line => line.value)).toEqual([50, 50, 20, 20]);
  });
});

describe('board labels', () => {
  it('hides a label that overlaps one before it, the first wins', () => {
    const box = (id: string, x: number, y: number, label: number) => ({ id, x, y, label, width: label, height: 0 });
    expect([...coveredLabels([box('hover', 80, 0, 120), box('a', 0, 0, 100), box('b', 0, 0, 60), box('c', 0, 30, 100), box('d', 300, 0, 50)])]).toEqual(['a']);
    expect([...coveredLabels([box('a', 0, 0, 100), box('b', 40, 5, 100)])]).toEqual(['b']);
  });

  it('hides a label that would lie on another board, even the hovered one', () => {
    const board = (id: string, x: number, y: number, height: number) => ({ id, x, y, width: 200, height, label: 120 });
    // Upper ends at 100: a lower board 10px below has its label on Upper's artwork; one 24px below just clears it.
    expect([...coveredLabels([board('lower', 0, 110, 100), board('upper', 0, 0, 100), board('clear', 300, 124, 100), board('beside', 300, 0, 100)])]).toEqual(['lower']);
    expect([...coveredLabels([board('a', 0, 0, 100), board('b', 50, 50, 100)])]).toEqual(['b']);
  });

  it('matches brute-force coveredLabels across dense multi-row, overlapping and negative-coordinate boards', () => {
    const reference = (boards: { id: string; x: number; y: number; width: number; height: number; label: number }[]) => {
      const kept: typeof boards = [], hidden = new Set<string>();
      for (const box of boards) {
        const across = (x: number, width: number) => box.x < x + width && x < box.x + box.label;
        if (boards.some(other => other !== box && across(other.x, other.width) && box.y - 24 < other.y + other.height && other.y < box.y - 4)
          || kept.some(other => across(other.x, other.label) && Math.abs(box.y - other.y) < 20)) hidden.add(box.id);
        else kept.push(box);
      }
      return hidden;
    };
    let seed = 0x12345678;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    for (let trial = 0; trial < 30; trial++) {
      const boards = Array.from({ length: 80 }, (_, i) => ({
        id: `b${i}`,
        x: Math.round((rand() - 0.3) * 600),
        y: Math.round((rand() - 0.3) * 200),
        width: Math.round(rand() * 180),
        height: Math.round(rand() * 140),
        label: Math.round(rand() * 160),
      }));
      expect([...coveredLabels(boards)]).toEqual([...reference(boards)]);
    }
  });
});
