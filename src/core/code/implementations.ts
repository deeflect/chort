import type { createFiles } from '../workspace/files.ts';
import type { createOpenDocuments } from '../workspace/open.ts';
import type { HandoffContext, Implementation } from '../../shared/code.ts';
import { isCodePath } from '../../shared/document-path.ts';
import { buildByParent } from '../handoff.ts';
import { readManifest } from './manifest.ts';

type Files = ReturnType<typeof createFiles>;
type Screen = { file: string; boardId: string };
export const explorationNote = (file: string, boardId: string) => `Explored from ${file}#${boardId}`;

// Read-only: every Code entry in the workspace seeded from this Canvas file. A project that cannot be read is skipped.
export async function implementationsOf(files: Files, sourceFile: string, screens?: Map<string, Screen>): Promise<Implementation[]> {
  const out: Implementation[] = [];
  for (const info of await files.list()) {
    if (info.kind !== 'code' || info.archived) continue;
    const manifest = await files.located(info.file).then(at => readManifest(at.docPath)).catch(() => undefined);
    if (!manifest) continue;
    if (screens) for (const board of manifest.boards) {
      screens.set(explorationNote(info.file, board.id), { file: info.file, boardId: board.id });
    }
    const groups = { board: manifest.boards, element: manifest.system?.elements ?? [], component: manifest.system?.components ?? [] };
    for (const kind of ['board', 'element', 'component'] as const) {
      for (const item of groups[kind]) {
        if (item.origin?.file === sourceFile) out.push({ file: info.file, id: item.id, name: item.name, kind, module: item.module, nodeId: item.origin.nodeId, rev: item.origin.rev });
      }
    }
  }
  return out;
}

// What a handoff dialog needs before anything is chosen: the drafts that can be picked and what is already implemented.
export async function handoffContext(deps: { files: Files; open: ReturnType<typeof createOpenDocuments> }, source: string): Promise<HandoffContext> {
  const sourceFile = await deps.files.resolveFileId(source);
  if (isCodePath(sourceFile)) throw Error('Source must be a Canvas (.chort) file');
  const entry = await deps.open.get(sourceFile);
  const screens = new Map<string, Screen>();
  const implementations = await implementationsOf(deps.files, sourceFile, screens);
  const doc = entry.store.snapshot(), byParent = buildByParent(doc);
  const pages = Object.values(doc.pages).filter(page => !page.archive).sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0);
  return {
    sourceFile,
    rev: entry.store.rev,
    drafts: pages.flatMap(page => (byParent.get(page.id) ?? []).map(node => {
      const returnTo = node.note && screens.get(node.note);
      return { nodeId: node.id, name: node.name, page: page.name, ...(returnTo && { returnTo }) };
    })),
    implementations,
  };
}
