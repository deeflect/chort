import type { Doc } from '../../shared/types.ts';
import { getJsx } from '../../shared/jsx.ts';
import { safeInline, safeSvg } from '../worker/normalize.ts';

export function getSafeJsx(doc: Doc, nodeId: string, format?: 'inline-styles' | 'tailwind'): string {
  if (!doc.nodes[nodeId]) throw new Error(`Node not found: ${nodeId}`);
  const sanitized: Record<string, { text?: string; svg?: string }> = {};
  const visit = (id: string) => {
    const node = doc.nodes[id];
    if (node.type === 'text') sanitized[id] = { text: safeInline(node.text ?? '') };
    if (node.type === 'svg') sanitized[id] = { svg: safeSvg(node.svg ?? '') };
    for (const child of Object.values(doc.nodes)) if (child.parent === id) visit(child.id);
  };
  visit(nodeId);
  return getJsx(doc, nodeId, sanitized, { format });
}

export async function copyJsx(doc: Doc, nodeId: string, format?: 'inline-styles' | 'tailwind'): Promise<void> {
  await navigator.clipboard.writeText(getSafeJsx(doc, nodeId, format));
}
