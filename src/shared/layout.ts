import type { Style } from './types.ts';

export type LayoutRect = { x: number; y: number; width: number; height: number };

export const BOARD_GAP_X = 100;
export const BOARD_GAP_Y = 120;
export const MAX_ROW_WIDTH = 4800;
export const MAX_PER_ROW = 5;
export const FALLBACK_BOARD_WIDTH = 800;
export const FALLBACK_BOARD_HEIGHT = 900;

export function authoredPx(styles: Style[], prop: string): number | null {
  const value = [...styles].reverse().find(([name]) => name === prop)?.[1]?.trim();
  return value && /^-?\d*\.?\d+px$/.test(value) ? Number.parseFloat(value) : null;
}

function groupRows<T>(items: { item: T; rect: LayoutRect; index: number }[]): { item: T; rect: LayoutRect; index: number }[][] {
  const sorted = [...items].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || a.index - b.index);
  const rows: typeof sorted[] = [];
  let rowBottom = -Infinity;
  for (const entry of sorted) {
    const height = Math.max(entry.rect.height, 1);
    if (!rows.length || entry.rect.y >= rowBottom) {
      rows.push([entry]);
      rowBottom = entry.rect.y + height;
    } else {
      rows[rows.length - 1].push(entry);
      rowBottom = Math.max(rowBottom, entry.rect.y + height);
    }
  }
  return rows;
}

// Places a new board to the right of the last visual row, wrapping to a new row when width or count exceeds the cap.
export function placeNextBoard(
  existing: LayoutRect[],
  size?: { width?: number; height?: number },
  options?: { gapX?: number; gapY?: number; maxRowWidth?: number; maxPerRow?: number },
): { x: number; y: number } {
  if (!existing.length) return { x: 0, y: 0 };
  const gapX = options?.gapX ?? BOARD_GAP_X;
  const gapY = options?.gapY ?? BOARD_GAP_Y;
  const maxRowWidth = options?.maxRowWidth ?? MAX_ROW_WIDTH;
  const maxPerRow = options?.maxPerRow ?? MAX_PER_ROW;

  const rows = groupRows(existing.map((rect, index) => ({ item: rect, rect, index })));
  const lastRow = rows[rows.length - 1].map(entry => entry.rect);
  const originX = Math.min(...existing.map(rect => rect.x));
  const rowRight = Math.max(...lastRow.map(rect => rect.x + rect.width));
  const rowTop = Math.min(...lastRow.map(rect => rect.y));
  const nextX = Math.round(rowRight + gapX);

  const exceedsWidth = size?.width !== undefined && nextX - originX + size.width > maxRowWidth;
  const exceedsCount = size !== undefined && lastRow.length >= maxPerRow;
  if (exceedsWidth || exceedsCount) {
    const maxBottom = Math.max(...existing.map(rect => rect.y + rect.height));
    return { x: Math.round(originX), y: Math.round(maxBottom + gapY) };
  }
  return { x: nextX, y: Math.round(rowTop) };
}

// Re-flows boards into clean rows in visual reading order (top-to-bottom, left-to-right).
export function tidyBoards(
  boards: { id: string; rect: LayoutRect }[],
  options?: { startX?: number; startY?: number; gapX?: number; gapY?: number; maxRowWidth?: number; maxPerRow?: number },
): { id: string; x: number; y: number }[] {
  if (!boards.length) return [];
  const startX = Math.round(options?.startX ?? 0);
  const startY = Math.round(options?.startY ?? 0);
  const gapX = options?.gapX ?? BOARD_GAP_X;
  const gapY = options?.gapY ?? BOARD_GAP_Y;
  const maxRowWidth = options?.maxRowWidth ?? MAX_ROW_WIDTH;
  const maxPerRow = options?.maxPerRow ?? MAX_PER_ROW;

  const rows = groupRows(boards.map((board, index) => ({ item: board, rect: board.rect, index })));
  const ordered = rows.flatMap(row => [...row].sort((a, b) => a.rect.x - b.rect.x || a.index - b.index).map(entry => entry.item));

  const placed: { id: string; x: number; y: number }[] = [];
  let cursorX = startX, cursorY = startY, rowHeight = 0, rowCount = 0;
  for (const board of ordered) {
    const width = Math.max(board.rect.width, 0), height = Math.max(board.rect.height, 0);
    if (rowCount > 0 && (cursorX - startX + width > maxRowWidth || rowCount >= maxPerRow)) {
      cursorX = startX;
      cursorY = Math.round(cursorY + rowHeight + gapY);
      rowHeight = 0;
      rowCount = 0;
    }
    placed.push({ id: board.id, x: Math.round(cursorX), y: Math.round(cursorY) });
    cursorX = Math.round(cursorX + width + gapX);
    rowHeight = Math.max(rowHeight, height);
    rowCount++;
  }
  return placed;
}
