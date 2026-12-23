// Where the agent turns running in a file are at work. Pure, tested in tests/live-presence.test.ts.
import type { Doc, Turn } from '../../../shared/types.ts';
import { pageOfNode } from './logic.ts';

// The pages agents work on, each with the first turn there.
export function workingPages(doc: Doc, turns: Turn[]): Map<string, Turn> {
  const pages = new Map<string, Turn>();
  for (const turn of turns) for (const id of [...turn.artboards, ...turn.targets]) {
    const page = pageOfNode(doc, id);
    if (page && !pages.has(page)) pages.set(page, turn);
  }
  return pages;
}

// A layer as the live pill names it: with its page in front while that is not the page on show.
export function targetLabel(doc: Doc | null, id: string | null, page?: string | null): string | null {
  const name = id && doc?.nodes[id]?.name;
  if (!name) return null;
  const on = page ? pageOfNode(doc!, id) : null;
  return on && on !== page ? `${doc!.pages[on].name} / ${name}` : name;
}
