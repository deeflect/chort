import type { Doc, Page } from './types.ts';

// The default page: first non-archive page by order. Undefined only for a doc with no pages.
export const firstPage = (doc: Doc): Page | undefined => Object.values(doc.pages).filter(page => !page.archive).sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0)[0];
