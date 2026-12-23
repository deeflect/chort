import type { Operation } from '../../../shared/ops.ts';
import type { Doc, Node } from '../../../shared/types.ts';
import { childrenOf } from './logic.ts';

// Earlier drafts only recorded the batch in the board names, in rounds of A–C, D–F, etc.
const OPTION = /^(.*\S) · Option ([A-Z]): (\S.*)$/;
export function parseOption(name: string) {
  const match = OPTION.exec(name);
  return match ? { base: match[1], letter: match[2], layout: match[3] } : null;
}

export const liveBoard = (doc: Doc, id: string) => doc.nodes[id]?.type === 'frame' && !!doc.pages[doc.nodes[id].parent] && !doc.pages[doc.nodes[id].parent].archive;
const legacyRound = (letter: string) => Math.floor((letter.charCodeAt(0) - 65) / 3);

export function optionSet(doc: Doc, id: string): Node[] {
  if (!liveBoard(doc, id)) return [];
  const source = doc.nodes[id];
  const option = source.layoutSet ? null : parseOption(source.name);
  if (!source.layoutSet && !option) return [];
  const boards = childrenOf(doc, source.parent).filter(node => node.type === 'frame');
  if (source.layoutSet) return boards.filter(node => node.layoutSet === source.layoutSet);
  return boards.filter(node => {
    const item = !node.layoutSet && parseOption(node.name);
    return item && item.base === option!.base && legacyRound(item.letter) === legacyRound(option!.letter);
  }).sort((a, b) => parseOption(a.name)!.letter.localeCompare(parseOption(b.name)!.letter));
}

export function keepOption(doc: Doc, id: string): Extract<Operation, { name: 'moveToPage' }> | null {
  const set = optionSet(doc, id);
  if (!set.length || (!doc.nodes[id].layoutSet && new Set(set.map(node => parseOption(node.name)!.letter)).size !== set.length)) return null;
  const ids = set.flatMap(node => node.id === id || node.locked ? [] : [node.id]);
  return ids.length ? { name: 'moveToPage', args: { ids, page: 'archive' } } : null;
}
