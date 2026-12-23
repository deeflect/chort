import type { Board, Manifest } from './code.ts';
import type { Doc, FileInfo, Page } from './types.ts';

export type ProjectPage = Pick<Page, 'id' | 'name' | 'icon' | 'archive'> | { divider: string };
export type ProjectIndex = { pages: ProjectPage[]; flows: [string, number][]; system: number; origins?: string[] };

export function projectPages(doc: Doc): ProjectPage[] {
  const rows = [
    ...Object.values(doc.pages).map(({ id, name, icon, archive, order }) => ({ order, last: !!archive, item: { id, name, icon, archive } })),
    ...Object.values(doc.dividers).map(({ id, order }) => ({ order, last: false, item: { divider: id } })),
  ];
  return rows.sort((a, b) => Number(a.last) - Number(b.last) || (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .map(row => row.item);
}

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

// Reusable Astro components: promoted shared files (src/components/chort/<Name>.astro)
// or hand-authored components under src/components/ (excluding page-local chort/<boardId>/, screens/ and system/).
export const isAstroSystemComponent = (path: string) =>
  /^src\/components\/(?:chort\/[^/]+\.astro|(?!chort\/|screens\/|system\/)(?:[^/]+\/)*[^/]+\.astro)$/.test(path);

export function sharedElements(manifest: Manifest) {
  const { elements = [], components = [] } = manifest.system ?? {};
  const paths = new Set([...elements, ...components].map(e => e.source ?? e.module));
  const pages = new Set(manifest.boards.filter(b => b.module.endsWith('.astro')).map(b => b.id));
  return (manifest.shared ?? []).flatMap(({ path, boards }) => {
    if (!isAstroSystemComponent(path) || paths.has(path)) return [];
    paths.add(path);
    const usedBy = boards.filter(b => pages.has(b));
    return usedBy.length ? [{ path, usedBy }] : [];
  });
}
export const ALL_FLOWS = '__all__';

export function projectLinks(files: FileInfo[]) {
  const drafts = new Map<string, string>();
  for (const item of files) if (!item.archived && item.kind !== 'code') {
    drafts.set(item.file, item.file);
    if (item.legacyFile) drafts.set(item.legacyFile, item.file);
  }
  const codes = new Map<string, string | null>();
  for (const item of files) {
    const draft = item.draftFile && drafts.get(item.draftFile);
    if (draft && !item.archived && item.kind === 'code') codes.set(draft, codes.has(draft) ? null : item.file);
  }
  const links = new Map<string, { draft: string; code: string }>();
  for (const [draft, code] of codes) if (code) {
    const link = { draft, code };
    links.set(draft, link);
    links.set(code, link);
  }
  return links;
}
