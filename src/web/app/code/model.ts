import type { Board, FramePick, FrameRect, Target } from '../../../shared/code.ts';

export type Pick = FramePick & { boardId: string };
export type Draft = { pick: Pick; kind: 'comment'; text?: string } | { pick: Pick; kind: 'text'; text: string; hash: string };
export type Position = Required<Omit<Target, 'boardId'>> & { rect: FrameRect };
export const sameAnchor = (a: Omit<Target, 'boardId'>, b: Omit<Target, 'boardId'>) =>
  a.source === b.source && (a.instanceHint ?? 0) === (b.instanceHint ?? 0);
export const sourceLabel = (source: string) => source.split('/').at(-1) ?? source;
export const flowName = (b: Board) => b.group?.trim() || 'Boards';
export function flows(boards: Board[]) {
  const groups = new Map<string, Board[]>();
  for (const board of boards) {
    const name = flowName(board);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(board);
  }
  return groups;
}
export function viewports(board: Board) {
  const views = [...new Map(board.viewports.map((v) => [v.width + '×' + v.height, v])).values()];
  if (views.length === 1) {
    for (const [width, height] of [
      [1440, 900],
      [768, 1024],
      [390, 844],
    ]) {
      if (width !== views[0].width) views.push({ width, height });
    }
  }
  return views.map((v) => ({
    ...v,
    label: views.some((other) => other.width === v.width && other.height !== v.height) ? v.width + '×' + v.height : String(v.width),
  }));
}
export function directEdit(pick: Pick, message: { editable: boolean; text: string; hash?: string }): Draft {
  return message.editable && message.hash ? { kind: 'text', pick, text: message.text, hash: message.hash } : { kind: 'comment', pick };
}
export type Camera = { x: number; y: number; scale: number };
export function zoomAt(camera: Camera, x: number, y: number, scale: number): Camera {
  scale = Math.min(2, Math.max(0.1, scale));
  const ratio = scale / camera.scale;
  return { scale, x: x - (x - camera.x) * ratio, y: y - (y - camera.y) * ratio };
}
export function layout(boards: Board[], resolutions: Record<string, string>, scale: number, heights?: Record<string, number>) {
  let y = 0;
  const worldWidth = Math.max(1, ...boards.map((b) => Math.max(...viewports(b).map((v) => v.width))));
  return boards.map((board) => {
    const views = viewports(board);
    const base = views.find((v) => v.label === resolutions[board.id]) ?? views[0];
    const override = heights?.[board.id];
    const size = override && override > base.height ? { ...base, height: override } : base;
    const row = {
      board,
      views,
      size,
      x: ((worldWidth - size.width) * scale) / 2,
      y,
      width: size.width * scale,
      height: size.height * scale,
    };
    y += row.height + 76;
    return row;
  });
}
export function warmBoards(rows: ReturnType<typeof layout>, camera: Camera, width: number, height: number, active: string | null) {
  if (camera.scale < 0.35) return [];
  const visible = rows
    .filter((r) => r.y + camera.y + r.height + 32 > 0 && r.y + camera.y < height && r.x + camera.x + r.width > 0 && r.x + camera.x < width)
    .map((r) => r.board.id);
  return [...new Set([...(active ? [active] : []), ...visible])].slice(0, 3);
}
