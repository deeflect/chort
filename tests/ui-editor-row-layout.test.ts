import { describe, expect, it } from 'vitest';
import { authoredPx, placeNextBoard, tidyBoards } from '../src/shared/layout.ts';

describe('board rows and reflow', () => {
  it('uses only the last declaration of the requested property, even when it is not pixels', () => {
    expect(authoredPx([['width', '12px'], ['width', '  -.5px  '], ['height', '9px']], 'width')).toBe(-0.5);
    for (const value of ['50%', 'calc(100% - 10px)']) {
      expect(authoredPx([['width', '12px'], ['width', value]], 'width')).toBeNull();
    }
  });

  it('places beside the last row when vertical intervals touch without overlapping', () => {
    expect(placeNextBoard([
      { x: 40, y: 10, width: 35, height: 10 },
      { x: 200, y: 0, width: 90, height: 10 },
    ], { width: 20 }, { gapX: 5 })).toEqual({ x: 80, y: 10 });
  });

  it('orders an entire chain of overlapping intervals by X', () => {
    expect(tidyBoards([
      { id: 'top', rect: { x: 80, y: 0, width: 30, height: 10 } },
      { id: 'bottom', rect: { x: 0, y: 19, width: 10, height: 11 } },
      { id: 'bridge', rect: { x: 40, y: 9, width: 20, height: 11 } },
    ], { gapX: 5 })).toEqual([
      { id: 'bottom', x: 0, y: 0 },
      { id: 'bridge', x: 15, y: 0 },
      { id: 'top', x: 40, y: 0 },
    ]);
  });

  it('breaks equal-X ties by input order without changing the list or its rectangles', () => {
    const boards = [
      { id: 'z', rect: { x: 40, y: 8, width: 15, height: 10 } },
      { id: 'a', rect: { x: 40, y: 0, width: 20, height: 10 } },
      { id: 'left', rect: { x: 5, y: 3, width: 10, height: 10 } },
    ];
    const original = structuredClone(boards);
    expect(tidyBoards(boards, { gapX: 4 })).toEqual([
      { id: 'left', x: 0, y: 0 },
      { id: 'z', x: 14, y: 0 },
      { id: 'a', x: 33, y: 0 },
    ]);
    expect(boards).toEqual(original);
  });

  it('allows an exact fit relative to a negative origin and wraps one pixel beyond it', () => {
    const boards = [{ x: -200, y: 30, width: 400, height: 50 }];
    const options = { gapX: 100, gapY: 15, maxRowWidth: 800 };
    expect(placeNextBoard(boards, { width: 300 }, options)).toEqual({ x: 300, y: 30 });
    expect(placeNextBoard(boards, { width: 301 }, options)).toEqual({ x: -200, y: 95 });
  });

  it('wraps at the count limit below the deepest bottom despite spare width', () => {
    expect(placeNextBoard([
      { x: 10, y: 25, width: 30, height: 80 },
      { x: 50, y: 30, width: 40, height: 20 },
    ], { width: 50, height: 15 }, { maxPerRow: 2, maxRowWidth: 800, gapY: 7 })).toEqual({ x: 10, y: 112 });
  });

  it('starts with an oversized board in its own row and respects both zero gaps', () => {
    expect(tidyBoards([
      { id: 'wide', rect: { x: 0, y: 0, width: 101, height: 25 } },
      { id: 'left', rect: { x: 110, y: 0, width: 40, height: 10 } },
      { id: 'right', rect: { x: 160, y: 0, width: 60, height: 15 } },
    ], { gapX: 0, gapY: 0, maxRowWidth: 100 })).toEqual([
      { id: 'wide', x: 0, y: 0 },
      { id: 'left', x: 0, y: 25 },
      { id: 'right', x: 40, y: 25 },
    ]);
  });

  it('rounds the origin and each horizontal advance before placing the next board', () => {
    expect(tidyBoards([
      { id: 'a', rect: { x: 0, y: 0, width: 10.6, height: 10 } },
      { id: 'b', rect: { x: 20, y: 0, width: 10.6, height: 10 } },
      { id: 'c', rect: { x: 40, y: 0, width: 10.6, height: 10 } },
    ], { startX: 10.6, startY: 20.4, gapX: 0 })).toEqual([
      { id: 'a', x: 11, y: 20 },
      { id: 'b', x: 22, y: 20 },
      { id: 'c', x: 33, y: 20 },
    ]);
  });

  it('wraps below the tallest board and stays stable when reflowed with the same sizes', () => {
    const boards = [
      { id: 'tall', rect: { x: 0, y: 0, width: 30, height: 70 } },
      { id: 'short', rect: { x: 50, y: 0, width: 40, height: 20 } },
      { id: 'next', rect: { x: 100, y: 0, width: 10, height: 30 } },
    ];
    const options = { startX: 15, startY: 25, gapX: 10, gapY: 5, maxPerRow: 2 };
    const placed = tidyBoards(boards, options);
    expect(placed).toEqual([
      { id: 'tall', x: 15, y: 25 },
      { id: 'short', x: 55, y: 25 },
      { id: 'next', x: 15, y: 100 },
    ]);
    const reflowed = placed.map(({ id, x, y }, i) => ({ id, rect: { ...boards[i].rect, x, y } }));
    expect(tidyBoards(reflowed, options)).toEqual(placed);
  });
});
