import { z } from 'zod';
import { applyOperation } from './doc/ops.ts';
import { parseOperation } from './doc/parse.ts';
import { ASSET_PATH, NOTE_MAX } from '../shared/config.ts';
import { authoredPx, FALLBACK_BOARD_HEIGHT, FALLBACK_BOARD_WIDTH, placeNextBoard, type LayoutRect } from '../shared/layout.ts';
import type { Operation } from '../shared/ops.ts';
import { firstPage } from '../shared/pages.ts';
import type { Actor, Doc, Node, Style } from '../shared/types.ts';

const SCREEN_MARKER_ALL = /^\[chort-screen:\s*([^\r\n\]]+)\]$/gm;
const SCREEN_MARKER_GLOBAL = /^\[chort-screen:\s*[^\r\n\]]+\]\r?\n?/gm;
const SCREEN_IMAGE_STYLES: Style[] = [['width', '100%'], ['height', '100%'], ['display', 'block'], ['object-fit', 'fill']];

function screenBoardStyles({ x, y, width, height }: LayoutRect): Style[] {
  return [
    ['position', 'absolute'],
    ['left', `${x}px`],
    ['top', `${y}px`],
    ['width', `${width}px`],
    ['height', `${height}px`],
    ['overflow', 'hidden'],
    ['background-color', 'transparent'],
  ];
}

function matchesScreenLayout(node: Node, styles: Style[]): boolean {
  if (node.component || node.source || node.states || node.motion || node.tag || node.styles.length !== styles.length) return false;
  const actual = new Map(node.styles);
  return styles.every(([key, value]) => actual.get(key) === value);
}

export const screenKeySchema = z.string().trim().min(1).max(300).refine(k => !/[\r\n\]]/.test(k), 'Screen key cannot contain newlines or "]"');

export const syncedScreenSchema = z.object({
  key: screenKeySchema,
  name: z.string().trim().min(1).max(200),
  src: z.string().regex(ASSET_PATH, 'Expected an ingested bundle asset path (assets/<sha256>.<ext>)'),
  width: z.number().finite().positive().max(16_000),
  height: z.number().finite().positive().max(16_000),
  note: z.string().max(NOTE_MAX).optional(),
  alt: z.string().max(1_000).optional(),
}).strict();

export const syncScreensInputSchema = z.object({
  file: z.string().trim().min(1),
  create: z.boolean().optional(),
  page: z.string().trim().min(1).max(120).optional(),
  prune: z.boolean().optional(),
  screens: z.array(syncedScreenSchema).max(256),
}).strict();

export type SyncedScreen = z.infer<typeof syncedScreenSchema>;

export type SyncScreensBoard = {
  key: string;
  id: string;
  name: string;
  status: 'added' | 'updated' | 'unchanged';
};

export type SyncScreensPlan = {
  pageId: string;
  pageName: string;
  operations: Operation[];
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  keptWithComments: { key: string; id: string; name: string }[];
  boards: SyncScreensBoard[];
};

export function extractScreenKey(note?: string): string | null {
  if (!note) return null;
  let last: string | null = null;
  for (const match of note.matchAll(SCREEN_MARKER_ALL)) last = match[1].trim();
  return last || null;
}

export function formatScreenNote(key: string, note?: string): string {
  const tag = `[chort-screen: ${key}]`;
  const clean = (note ?? '').replace(SCREEN_MARKER_GLOBAL, '').trim();
  if (!clean) return tag;
  const budget = NOTE_MAX - tag.length - 1;
  if (budget <= 0) return tag;
  const body = clean.length > budget ? clean.slice(0, budget).trimEnd() : clean;
  return body ? `${body}\n${tag}` : tag;
}

// Reads pixel dimensions directly from PNG, WebP, or JPEG headers without decoding image pixels.
export function imageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // PNG: 8-byte signature + IHDR chunk length (4) + "IHDR" (4) + width (4) + height (4)
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52) {
    const width = view.getUint32(16, false), height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  // WebP: RIFF....WEBP followed by VP8X, VP8L, or VP8
  if (bytes.length >= 30 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      const width = 1 + (bits & 0x3fff), height = 1 + ((bits >> 14) & 0x3fff);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff, height = view.getUint16(28, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }
  // JPEG: scan markers for SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 <= bytes.length) {
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const length = view.getUint16(offset, false);
      if (length < 2 || offset + length > bytes.length) break;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (offset + 7 > bytes.length) break;
        const height = view.getUint16(offset + 3, false), width = view.getUint16(offset + 5, false);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += length;
    }
  }
  return null;
}

const byCanonicalOrder = (a: Node, b: Node) =>
  a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function nodesWithOpenComments(doc: Doc): Set<string> {
  const marked = new Set<string>();
  for (const comment of Object.values(doc.comments)) {
    if (comment.status !== 'open') continue;
    let cur: string | undefined = comment.nodeId;
    while (cur && !marked.has(cur) && Object.hasOwn(doc.nodes, cur)) {
      marked.add(cur);
      cur = doc.nodes[cur].parent;
    }
  }
  return marked;
}

export function planScreenSync(doc: Doc, screens: SyncedScreen[], options: { page?: string; prune?: boolean; actor: Actor }): SyncScreensPlan {
  const seenKeys = new Set<string>();
  for (const screen of screens) {
    if (seenKeys.has(screen.key)) throw Error(`Duplicate screen key: ${screen.key}`);
    seenKeys.add(screen.key);
  }

  let working = doc;
  let cloned = false;
  const operations: Operation[] = [];
  const push = (op: Operation) => {
    if (!cloned) { working = structuredClone(doc); cloned = true; }
    const res = applyOperation(working, op);
    operations.push(op);
    return res;
  };

  const livePages = Object.values(working.pages).filter(p => !p.archive);
  let targetPage = options.page
    ? livePages.find(p => p.name.toLowerCase() === options.page!.trim().toLowerCase())
    : firstPage(working);

  if (!targetPage && options.page) {
    const wanted = options.page.trim();
    const sole = livePages.length === 1 ? livePages[0] : undefined;
    const soleEmpty = sole && sole.name === 'Page 1' && !Object.values(working.nodes).some(n => n.parent === sole.id);
    if (soleEmpty) {
      push(parseOperation('updatePage', { id: sole.id, name: wanted }, options.actor));
      targetPage = working.pages[sole.id];
    } else {
      const before = new Set(Object.keys(working.pages));
      push(parseOperation('addPage', { name: wanted }, options.actor));
      const createdId = Object.keys(working.pages).find(id => !before.has(id))!;
      targetPage = working.pages[createdId];
    }
  }
  if (!targetPage) throw Error('Document has no live page');

  const pageId = targetPage.id;
  const allNodes = Object.values(working.nodes);
  const pageBoards = allNodes.filter(n => n.parent === pageId && n.type === 'frame').sort(byCanonicalOrder);
  const imageByBoard = new Map<string, Node>();
  const childCount = new Map<string, number>();
  for (const node of allNodes) {
    childCount.set(node.parent, (childCount.get(node.parent) ?? 0) + 1);
    if (node.type !== 'image') continue;
    const prev = imageByBoard.get(node.parent);
    if (!prev || byCanonicalOrder(node, prev) < 0) imageByBoard.set(node.parent, node);
  }
  const byKey = new Map<string, Node>();
  const markedBoards: { key: string; board: Node }[] = [];
  const rects: LayoutRect[] = [];
  for (const board of pageBoards) {
    const key = extractScreenKey(board.note);
    if (key) {
      markedBoards.push({ key, board });
      if (!byKey.has(key)) byKey.set(key, board);
    }
    rects.push({
      x: authoredPx(board.styles, 'left') ?? 0,
      y: authoredPx(board.styles, 'top') ?? 0,
      width: authoredPx(board.styles, 'width') ?? FALLBACK_BOARD_WIDTH,
      height: authoredPx(board.styles, 'height') ?? FALLBACK_BOARD_HEIGHT,
    });
  }

  let added = 0, updated = 0, unchanged = 0;
  const boards: SyncScreensBoard[] = [];
  const matchedBoardIds = new Set<string>();

  for (const screen of screens) {
    const width = Math.max(1, Math.round(screen.width));
    const height = Math.max(1, Math.round(screen.height));
    const nextNote = formatScreenNote(screen.key, screen.note);
    const existing = byKey.get(screen.key);

    if (existing) {
      matchedBoardIds.add(existing.id);
      const startOps = operations.length;
      if (existing.name !== screen.name) {
        push(parseOperation('renameNodes', { ids: [existing.id], name: screen.name }, options.actor));
      }
      const imageChild = imageByBoard.get(existing.id);
      const oldWidth = authoredPx(existing.styles, 'width'), oldHeight = authoredPx(existing.styles, 'height');
      if (oldWidth !== width || oldHeight !== height) {
        const resize = parseOperation('setStyles', { ids: [existing.id], set: [['width', `${width}px`], ['height', `${height}px`]] }, options.actor);
        const x = authoredPx(existing.styles, 'left'), y = authoredPx(existing.styles, 'top');
        // Only a generated full-board image gives both anchors the same known pixel mapping.
        if (resize.name === 'setStyles' && childCount.get(existing.id) === 1 && imageChild?.src === screen.src
          && oldWidth && oldWidth > 0 && oldHeight && oldHeight > 0 && x !== null && y !== null
          && matchesScreenLayout(existing, screenBoardStyles({ x, y, width: oldWidth, height: oldHeight }))
          && matchesScreenLayout(imageChild, SCREEN_IMAGE_STYLES)) {
          resize.screenPins = { board: existing.id, image: imageChild.id, sx: width / oldWidth, sy: height / oldHeight };
        }
        push(resize);
      }
      if ((existing.note ?? '') !== nextNote) {
        push(parseOperation('setNote', { id: existing.id, note: nextNote }, options.actor));
      }
      if (!imageChild) {
        push({
          name: 'insertNodes',
          args: {
            parent: existing.id,
            nodes: [{ type: 'image', name: 'Screen', src: screen.src, ...(screen.alt ? { alt: screen.alt } : {}), styles: SCREEN_IMAGE_STYLES }],
          },
        });
      } else if (imageChild.src !== screen.src || (screen.alt !== undefined && imageChild.alt !== screen.alt)) {
        push(parseOperation('setImage', { updates: [{ id: imageChild.id, src: screen.src, ...(screen.alt !== undefined ? { alt: screen.alt } : {}) }] }, options.actor));
      }
      const changed = operations.length > startOps;
      if (changed) updated++; else unchanged++;
      boards.push({ key: screen.key, id: existing.id, name: screen.name, status: changed ? 'updated' : 'unchanged' });
    } else {
      const pos = placeNextBoard(rects, { width, height });
      rects.push({ x: pos.x, y: pos.y, width, height });
      const res = push({
        name: 'insertNodes',
        args: {
          parent: pageId,
          nodes: [{
            type: 'frame',
            name: screen.name,
            styles: screenBoardStyles({ ...pos, width, height }),
            children: [{
              type: 'image',
              name: 'Screen',
              src: screen.src,
              ...(screen.alt ? { alt: screen.alt } : {}),
              styles: SCREEN_IMAGE_STYLES,
            }],
          }],
        },
      });
      const boardId = res.created[0];
      push(parseOperation('setNote', { id: boardId, note: nextNote }, options.actor));
      added++;
      boards.push({ key: screen.key, id: boardId, name: screen.name, status: 'added' });
    }
  }

  let removed = 0;
  const keptWithComments: { key: string; id: string; name: string }[] = [];
  if (options.prune) {
    const openCommentNodes = nodesWithOpenComments(working);
    const toRemove: string[] = [];
    for (const { key, board } of markedBoards) {
      if (matchedBoardIds.has(board.id)) continue;
      if (openCommentNodes.has(board.id)) keptWithComments.push({ key, id: board.id, name: board.name });
      else toRemove.push(board.id);
    }
    if (toRemove.length) {
      push(parseOperation('removeNodes', { ids: toRemove }, options.actor));
      removed = toRemove.length;
    }
  }

  return { pageId, pageName: working.pages[pageId].name, operations, added, updated, unchanged, removed, keptWithComments, boards };
}
