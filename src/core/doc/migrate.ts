import { SCHEMA_VERSION } from '../../shared/config.ts';
import type { Comment, Doc, Page } from '../../shared/types.ts';
import { validate } from './validate.ts';

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export function emptyDoc(): Doc {
  return { schema: SCHEMA_VERSION, nextId: 1, pages: Object.create(null), dividers: Object.create(null), nodes: Object.create(null), tokens: Object.create(null), tokenMeta: Object.create(null), comments: Object.create(null) };
}

export function migrate(raw: unknown): Doc {
  if (!raw || typeof raw !== 'object' || !('schema' in raw)) throw new Error('Missing document schema');
  const doc = structuredClone(raw) as Doc;
  if (doc.schema === 1) { doc.schema = 2; doc.dividers = Object.create(null); doc.tokenMeta = Object.create(null); }
  if (doc.brief === '') delete doc.brief;
  if (record(doc.pages)) for (const [pageId, page] of Object.entries(doc.pages as Record<string, Page & { pageComments?: Record<string, Comment> }>)) {
    if (!record(page) || !Object.hasOwn(page, 'pageComments')) continue;
    if (!record(page.pageComments) || !record(doc.comments)) throw Error(`Invalid page comments ${pageId}`);
    for (const [id, comment] of Object.entries(page.pageComments)) {
      if (!/^c[0-9a-z]+$/.test(id) || !record(comment) || comment.nodeId !== pageId || Object.hasOwn(doc.comments, id)) throw Error(`Invalid page comment ${id}`);
      doc.comments[id] = comment;
    }
    delete page.pageComments;
  }
  validate(doc);
  return doc;
}
