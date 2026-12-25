import type { Doc, Style } from '../shared/types.ts';
import type { NewNode } from '../shared/ops.ts';
import type { Normalized, NormalizeTarget } from '../shared/worker.ts';
import { MEDIA_ASSET_PATH } from '../shared/config.ts';
import { ingestStyleUrls, type createAssets } from './assets.ts';
import type { createFiles } from './workspace/files.ts';
import type { createOpenDocuments } from './workspace/open.ts';
import type { BoardSnapshot } from './worker/snapshot.ts';
import type { createWorkerManager } from './worker/bridge.ts';
import { cloneTree } from './doc/components.ts';
import { foreignId } from './doc/ops.ts';
import { childrenIndex } from './doc/order.ts';
import { localOrigin } from './network.ts';

type Assets = ReturnType<typeof createAssets>;
type Options = { normalize: (html: string, target: NormalizeTarget) => Promise<Normalized>; assets: Assets; fileDir: string; signal?: AbortSignal; lenient?: boolean; localOrigin?: string };

// HTML to insertable nodes: the worker's sanitising normalizer, clones copied from the doc, images ingested as assets.
// Lenient (pasted or snapshotted pages): keep explicitly sized boxes when the media cannot be fetched.
const URL_STYLE_PROPS = new Set(['background-image', 'background', 'mask-image', 'mask']);

export async function importHtml(doc: Doc, html: string, target: NormalizeTarget, options: Options): Promise<Normalized> {
  const normalized = await options.normalize(html, target);
  if (!normalized.nodes.length) throw Error('HTML produced no nodes (check for empty markup, <style>-only input, or stripped tags)');
  const warnings = [...normalized.warnings];
  const handledUnresolved = new Set<string>();
  const kids = childrenIndex(doc);
  const descendants = new Set<string>();
  const queue = [target.parent];
  for (let i = 0; i < queue.length; i++) for (const node of kids.get(queue[i]) ?? []) { descendants.add(node.id); queue.push(node.id); }
  const prepare = async (nodes: NewNode[]): Promise<NewNode[]> => (await Promise.all(nodes.map(async (node): Promise<NewNode | null> => {
    if (node.tag === 'x-clone' || node.tag === 'x-paper-clone') {
      const source = node.id && doc.nodes[node.id];
      if (!source) throw Error('Unknown clone source');
      const copy = cloneTree(doc, source.id, false, false, kids);
      return { ...copy, name: node.name, styles: [...copy.styles, ...node.styles] };
    }
    if (node.id && (target.mode !== 'replace' || Object.hasOwn(doc.nodes, node.id) && node.id !== target.parent && !descendants.has(node.id))) throw Error(foreignId(node.id));
    const styles: Style[] = [];
    for (const [prop, val] of node.styles) {
      if (URL_STYLE_PROPS.has(prop) && /data:image\//i.test(val)) {
        try {
          const rewritten = await ingestStyleUrls(val, url => options.assets.ingest(url, options.fileDir, options.signal, options.localOrigin), { dataOnly: true });
          styles.push([prop, rewritten]);
        } catch (error) {
          if (!options.lenient || options.signal?.aborted) throw error;
          warnings.push(`style image dropped: ${prop} (${(error as Error).message})`);
        }
      } else styles.push([prop, val]);
    }
    const next = { ...node, styles, children: node.children ? await prepare(node.children) : undefined };
    const source = next.src;
    try {
      if (source?.startsWith('assets/')) {
        const match = MEDIA_ASSET_PATH.exec(source);
        if (!match) throw Error(`Invalid asset reference "${source}"; assets/ paths are reserved for content-hashed bundle assets (assets/<sha256>.<ext>). Pass a file path inside the chort workspace, a data:image/... URL, or a public https:// URL.`);
        await options.assets.resolve(options.fileDir, match[1], match[2]);
      } else if (source) {
        next.src = (await options.assets.ingest(source, options.fileDir, options.signal, options.localOrigin)).url;
        handledUnresolved.add(`asset unresolved: ${source.slice(0, 80)}`);
      }
    } catch (error) {
      if (!options.lenient || options.signal?.aborted) throw error;
      if (source) handledUnresolved.add(`asset unresolved: ${source.slice(0, 80)}`);
      if (next.styles.some(([key]) => key === 'width' || key === 'height')) {
        warnings.push(`${next.type} unavailable: ${next.name} (${(error as Error).message})`);
        delete next.src;
        return next;
      }
      warnings.push(`image dropped: ${(source ?? '').slice(0, 80)} (${(error as Error).message})`);
      return null;
    }
    return next;
  }))).filter(node => node !== null);
  const prepared = await prepare(normalized.nodes);
  return { nodes: prepared, ignoredStyles: normalized.ignoredStyles, warnings: warnings.filter(warning => !handledUnresolved.has(warning)) };
}

// The editor's import routes: nodes come back uncommitted, so the editor's own insertNodes is the person's one undo step.
export function createImporter(deps: { files: ReturnType<typeof createFiles>; open: ReturnType<typeof createOpenDocuments>; workers: ReturnType<typeof createWorkerManager>; assets: Assets }) {
  async function html(file: string, html: string, parent: string, allowedLocalOrigin?: string) {
    if (html.length > 5_000_000) throw Error('HTML exceeds 5 MB');
    const entry = await deps.open.get(file);
    const worker = deps.workers.get(file);
    if (!worker) throw Error(`Worker unavailable for ${file}`);
    const doc = entry.store.snapshot();
    if (!doc.nodes[parent] && !doc.pages[parent]) throw Error(`Unknown target: ${parent}`);
    const result = await importHtml(doc, html, { parent, mode: 'insert-children' }, { normalize: worker.normalize, assets: deps.assets, fileDir: deps.files.path(file), lenient: true, localOrigin: allowedLocalOrigin });
    return { nodes: result.nodes, warnings: result.warnings };
  }
  return {
    html,
    // A live page as one artboard's nodes (left and top are the caller's: it places the artboard).
    async snapshot(file: string, url: string, width: number, parent: string, board?: BoardSnapshot) {
      const shot = board ? await deps.workers.snapshot(url, width, board) : await deps.workers.snapshot(url, width);
      const result = await html(file, shot.html, parent, localOrigin(new URL(url)));
      return { nodes: result.nodes, warnings: [...shot.warnings, ...result.warnings] };
    },
  };
}
