import { authoredPx } from '../../../shared/layout.ts';
import type { CommentRegion, Doc, Node } from '../../../shared/types.ts';
import { isHidden, pageOfNode } from './logic.ts';

export type DraftAnchor = { nodeId: string; offset: { x: number; y: number }; region?: CommentRegion };
export type DraftMeasure = (id: string) => { left: number; top: number; world?: { x: number; y: number } } | null;
export type DraftSnapshot = {
  page: string;
  nodeId: string;
  chain: string[];
  hiddenBefore: boolean;
  authored: { x: number; y: number }[];
  measured?: Map<string, { x: number; y: number }>;
};

const hiddenInTree = (doc: Doc, id: string): boolean => {
  for (let node = doc.nodes[id]; node; node = doc.nodes[node.parent]) if (isHidden(node)) return true;
  return false;
};

// Captures a draft comment's ancestor chain and offsets before an edit so it can reanchor if its layer is replaced, removed or hidden.
export function snapshotDraft(doc: Doc, page: string, nodeId: string, measure?: DraftMeasure, zoom = 1): DraftSnapshot | null {
  if (nodeId === page || !doc.nodes[nodeId]) return null;
  const chain: string[] = [], authored: { x: number; y: number }[] = [], seen = new Set<string>();
  let at: string | undefined = nodeId, x = 0, y = 0;
  while (at && !seen.has(at)) {
    seen.add(at);
    chain.push(at);
    authored.push({ x, y });
    if (doc.pages[at]) break;
    const node: Node | undefined = doc.nodes[at];
    if (!node) break;
    x += authoredPx(node.styles, 'left') ?? 0;
    y += authoredPx(node.styles, 'top') ?? 0;
    at = node.parent;
  }
  if (chain[chain.length - 1] !== page) { chain.push(page); authored.push({ x, y }); }
  let measured: Map<string, { x: number; y: number }> | undefined;
  const from = measure && zoom > 0 ? measure(nodeId) : null;
  if (from && measure && zoom > 0) {
    measured = new Map();
    for (const id of chain) {
      if (!doc.nodes[id]) continue;
      const box = id === nodeId ? from : measure(id);
      if (!box) continue;
      const rel = { x: (from.left - box.left) / zoom, y: (from.top - box.top) / zoom };
      measured.set(id, rel);
      if (doc.pages[doc.nodes[id].parent]) {
        const world = box.world ?? { x: authoredPx(doc.nodes[id].styles, 'left') ?? 0, y: authoredPx(doc.nodes[id].styles, 'top') ?? 0 };
        measured.set(page, { x: world.x + rel.x, y: world.y + rel.y });
      }
    }
  }
  return { page, nodeId, chain, hiddenBefore: hiddenInTree(doc, nodeId), authored, measured };
}

// Moves an unposted draft onto the nearest surviving visible ancestor (or the page) when its anchor is removed, moved off-page or hidden.
export function resolveDraftAnchor(
  snap: DraftSnapshot,
  nextDoc: Doc,
  offset: { x: number; y: number },
  region?: CommentRegion,
): DraftAnchor | null {
  const stays = !!nextDoc.nodes[snap.nodeId] && pageOfNode(nextDoc, snap.nodeId) === snap.page && (snap.hiddenBefore || !hiddenInTree(nextDoc, snap.nodeId));
  if (stays) return null;
  const index = snap.chain.findIndex((id, i) => i > 0 && (
    id === snap.page ? !!nextDoc.pages[id] : !!nextDoc.nodes[id] && pageOfNode(nextDoc, id) === snap.page && !hiddenInTree(nextDoc, id)
  ));
  if (index < 0) return null;
  const target = snap.chain[index];
  const delta = snap.measured?.get(target) ?? snap.authored[index];
  return {
    nodeId: target,
    offset: { x: offset.x + delta.x, y: offset.y + delta.y },
    ...(region && { region: { ...region, x: region.x + delta.x, y: region.y + delta.y } }),
  };
}

type AnchorClient = {
  current: string | null;
  documents: Map<string, { doc: Doc }>;
  mirror: { renderer: { element(id: string): HTMLElement | null; hosts: Map<string, HTMLElement> } };
  onBeforeUpdate(listener: (file: string, before: Doc) => (() => void) | void): () => void;
};

// Keeps open draft comments anchored through agent redraws (write_html replace, delete_nodes, display: none, snapshot).
export function watchDraftAnchors(
  client: AnchorClient,
  views: Map<string, { drafts: Record<string, DraftAnchor> }>,
  getZoom: () => number,
): () => void {
  return client.onBeforeUpdate((file, before) => {
    const own = views.get(file);
    if (!own) return;
    const entries = Object.entries(own.drafts);
    if (!entries.length) return;
    const mounted = client.current === file;
    const zoom = mounted ? getZoom() : 0;
    const measure: DraftMeasure | undefined = mounted && zoom > 0 ? id => {
      const el = client.mirror.renderer.element(id);
      if (!el?.isConnected || !el.getClientRects().length) return null;
      const rect = el.getBoundingClientRect();
      const host = client.mirror.renderer.hosts.get(id);
      return { left: rect.left, top: rect.top, world: host ? { x: host.offsetLeft, y: host.offsetTop } : undefined };
    } : undefined;
    const snapshots = entries.flatMap(([page, draft]) => {
      const snap = snapshotDraft(before, page, draft.nodeId, measure, zoom);
      return snap ? [{ draft, snap }] : [];
    });
    if (!snapshots.length) return;
    return () => {
      const next = client.documents.get(file)?.doc;
      if (!next) return;
      for (const { draft, snap } of snapshots) {
        const moved = resolveDraftAnchor(snap, next, draft.offset, draft.region);
        if (!moved) continue;
        draft.nodeId = moved.nodeId;
        draft.offset = moved.offset;
        if (moved.region) draft.region = moved.region;
      }
    };
  });
}
