// Where new things go on the Draft canvas: a drawn node, a pasted layer, a comment placed with the keyboard.
import type { Doc, Node } from '../../../shared/types.ts';
import { client } from '../store.ts';
import { getCamera } from './camera.ts';
import { isLocked, pasteTarget, type ImportWhere } from './logic.ts';
import { startComment } from './state.ts';

export type PasteWhere = ImportWhere & { room?: { width: number; height: number }; selection?: string[]; board?: string };

// Where a drawn node goes: the deepest artboard or positioned frame under the point. A component's copies take no layers of their own.
const inInstance = (doc: Doc, id: string) => { for (let node = doc.nodes[id]; node; node = doc.nodes[node.parent]) if (node.source) return true; return false; };
export const drawParent = (doc: Doc, ids: string[]) => ids.find(id => doc.nodes[id].type === 'frame' && !inInstance(doc, id) && (doc.pages[doc.nodes[id].parent] || getComputedStyle(client.mirror.renderer.element(id)!).position !== 'static')) ?? null;

// The one frame picked, when layers can go into it.
export const openFrame = (doc: Doc | null, selection: string[]) => doc && selection.length === 1 && doc.nodes[selection[0]]?.type === 'frame' && !isLocked(doc, selection[0]) ? selection[0] : undefined;

// Copied layers go into the frame you picked since; a copied board stays a board.
export function pasteInto(doc: Doc, selection: string[], list: { parent: string }[], ids: string[]): string | null {
  const target = openFrame(doc, selection);
  if (!target || inInstance(doc, target) || !list.length || list.some(item => doc.pages[item.parent] || item.parent === target)) return null;
  for (let at: Node | undefined = doc.nodes[target]; at; at = doc.nodes[at.parent]) if (ids.includes(at.id)) return null;
  return target;
}

// Enter with the comment tool: on the picked layer, else at this point of the page.
export function commentAt({ doc, page, selection }: { doc: Doc | null; page: string | null; selection: string[] }, at: { x: number; y: number }): void {
  if (doc?.nodes[selection[0]]) startComment(selection[0]);
  else if (page) startComment(page, { x: Math.round(at.x), y: Math.round(at.y) });
}

// Pasted content: after the picked layer, else in the middle of the view.
export function pasteWhere({ doc, page, selection }: { doc: Doc | null; page: string | null; selection: string[] }, view: DOMRect, toCanvas: (x: number, y: number) => { x: number; y: number }): PasteWhere {
  const target = doc && pasteTarget(doc, selection), el = target && client.mirror.renderer.element(target.parent);
  if (target) return { ...target, selection, page: false, room: el ? { width: el.clientWidth, height: el.clientHeight } : undefined };
  const zoom = getCamera()?.zoom ?? 1;
  return { parent: page!, selection, board: openFrame(doc, selection), page: true, point: toCanvas(view.left + view.width / 2, view.top + view.height / 2), center: true, room: { width: view.width / zoom, height: view.height / zoom } };
}
