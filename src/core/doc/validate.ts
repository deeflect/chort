import { ASSET_PATH, NOTE_MAX, SCHEMA_VERSION } from '../../shared/config.ts';
import { canHaveShader, isShader } from '../../shared/shader.ts';
import { isMotionList } from '../../shared/motion.ts';
import { stateName } from '../../shared/states.ts';
import { themeName } from '../../shared/tokens.ts';
import type { Doc } from '../../shared/types.ts';

const own = (o: object, key: string) => Object.hasOwn(o, key);
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const key = (s: string) => s !== '__proto__' && s !== 'constructor' && s !== 'prototype';
const int = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
// Guides and layout grids: optional editor data on a page or an artboard, the same bounds parse.ts accepts.
export const badGuides = (guides: unknown) => guides !== undefined && (!Array.isArray(guides) || !guides.length || guides.length > 1000 || guides.some(g => !record(g) || Object.keys(g).length !== 2 || g.axis !== 'x' && g.axis !== 'y' || !int(g.at, -1e6, 1e6)));
export const badGrids = (grids: unknown) => grids !== undefined && (!Array.isArray(grids) || !grids.length || grids.length > 20 || grids.some(g => !record(g) || (g.kind === 'grid' ? Object.keys(g).length !== 2 || !int(g.size, 1, 10_000) : g.kind !== 'columns' && g.kind !== 'rows' || Object.keys(g).length !== 4 || !int(g.count, 1, 1000) || !int(g.gutter, 0, 10_000) || !int(g.margin, 0, 10_000))));
const badNote = (note: unknown) => note !== undefined && (typeof note !== 'string' || !note || note !== note.trim() || note.length > NOTE_MAX);

export function validate(doc: Doc): void {
  if (!record(doc) || doc.schema !== SCHEMA_VERSION || !Number.isSafeInteger(doc.nextId) || doc.nextId < 1) throw new Error('Invalid document header');
  for (const field of ['pages', 'dividers', 'nodes', 'tokens', 'tokenMeta', 'comments'] as const) if (!record(doc[field])) throw new Error(`Invalid ${field}`);
  if (doc.brief !== undefined && (typeof doc.brief !== 'string' || doc.brief.length > 16_000)) throw new Error('Invalid brief');
  if (doc.thumbnail !== undefined && typeof doc.thumbnail !== 'string') throw new Error('Invalid thumbnail');
  const icons = new Set(['arrow', 'padlock', 'check', 'cross', 'info', 'question', 'design', 'vector', 'images', 'table', 'presentation', 'blueprint', 'swatches', 'bar-chart', 'line-chart', 'pie-chart', 'paper']);
  for (const [id, page] of Object.entries(doc.pages)) {
    if (!key(id) || !/^p[0-9a-z]+$/.test(id) || !record(page) || page.id !== id || typeof page.name !== 'string' || typeof page.order !== 'string' || !/^[0-9A-Za-z]+$/.test(page.order) || typeof page.background !== 'string' || page.icon !== undefined && !icons.has(page.icon) || page.archive !== undefined && page.archive !== true || badNote(page.note) || badGuides(page.guides)) throw new Error(`Invalid page ${id}`);
  }
  const archives = Object.values(doc.pages).filter(page => page.archive).length;
  if (archives > 1) throw Error('More than one archive page');
  if (archives && archives === Object.keys(doc.pages).length) throw Error('Document needs a non-archive page');
  const siblingOrders = new Set<string>();
  const pageOrders = new Set<string>();
  for (const page of Object.values(doc.pages)) { if (pageOrders.has(page.order)) throw new Error('Duplicate page order'); pageOrders.add(page.order); }
  for (const [id, divider] of Object.entries(doc.dividers)) {
    if (!/^d[0-9a-z]+$/.test(id) || !record(divider) || divider.id !== id || typeof divider.order !== 'string' || !/^[0-9A-Za-z]+$/.test(divider.order) || pageOrders.has(divider.order)) throw Error(`Invalid divider ${id}`);
    pageOrders.add(divider.order);
  }
  let maxId = 0;
  const cycleState = new Map<string, 1 | 2>();
  for (const [id, node] of Object.entries(doc.nodes)) {
    if (!key(id) || !/^n[0-9a-z]+$/.test(id) || !record(node) || node.id !== id || !['frame', 'text', 'svg', 'image', 'video'].includes(node.type) || typeof node.name !== 'string' || typeof node.parent !== 'string' || typeof node.order !== 'string' || !/^[0-9A-Za-z]+$/.test(node.order) || !Array.isArray(node.styles)) throw new Error(`Invalid node ${id}`);
    maxId = Math.max(maxId, parseInt(id.slice(1), 36));
    if (!own(doc.pages, node.parent) && !own(doc.nodes, node.parent)) throw new Error(`Missing parent of ${id}`);
    if (own(doc.pages, node.parent) && node.type !== 'frame') throw new Error(`Non-frame artboard ${id}`);
    if (own(doc.nodes, node.parent) && (!record(doc.nodes[node.parent]) || doc.nodes[node.parent].type !== 'frame')) throw new Error(`Non-frame parent of ${id}`);
    if (cycleState.get(id) !== 2) {
      const chain: string[] = [];
      let current: string = id;
      let cleanExit = false;
      while (own(doc.nodes, current)) {
        const state = cycleState.get(current);
        if (state === 2) { cleanExit = true; break; }
        if (state === 1) throw new Error(`Cycle at ${id}`);
        const curNode = doc.nodes[current];
        if (!record(curNode) || typeof curNode.parent !== 'string') break;
        cycleState.set(current, 1);
        chain.push(current);
        current = curNode.parent;
      }
      if (!own(doc.nodes, current)) cleanExit = true;
      for (const visited of chain) {
        if (cleanExit) cycleState.set(visited, 2);
        else cycleState.delete(visited);
      }
    }
    const order = `${node.parent}\0${node.order}`;
    if (siblingOrders.has(order)) throw new Error(`Duplicate sibling order at ${id}`);
    siblingOrders.add(order);
    if (node.off !== undefined && !Array.isArray(node.off)) throw new Error(`Invalid hidden style at ${id}`);
    if (node.exports !== undefined && (!Array.isArray(node.exports) || node.exports.some(item => !record(item) || !['png', 'jpg', 'webp', 'pdf', 'svg', 'mp4', 'webm', 'handoff'].includes(item.format) || typeof item.scale !== 'string' || !/^\d+(\.\d+)?[xwhp]$/.test(item.scale) || (item.seconds !== undefined && (typeof item.seconds !== 'number' || !(item.seconds >= 1 && item.seconds <= 60)))))) throw Error(`Invalid exports at ${id}`);
    for (const pair of node.styles) if (!Array.isArray(pair) || pair.length !== 2 || pair.some(x => typeof x !== 'string')) throw new Error(`Invalid style at ${id}`);
    for (const pair of node.off ?? []) if (!Array.isArray(pair) || ![2, 3].includes(pair.length) || typeof pair[0] !== 'string' || typeof pair[1] !== 'string' || pair.length === 3 && (!Number.isInteger(pair[2]) || (pair[2] ?? -1) < 0)) throw new Error(`Invalid hidden style at ${id}`);
    if (node.video !== undefined && (node.type !== 'video' || !record(node.video) || Object.entries(node.video).some(([flag, on]) => !['loop', 'muted', 'autoplay'].includes(flag) || typeof on !== 'boolean'))) throw Error(`Invalid video at ${id}`);
    if (node.shader !== undefined && (!canHaveShader(node.type) || !isShader(node.shader))) throw Error(`Invalid shader at ${id}`);
    if (node.motion !== undefined && !isMotionList(node.type, node.motion)) throw Error(`Invalid motion at ${id}`);
    if (node.layoutSet !== undefined && (typeof node.layoutSet !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(node.layoutSet))) throw Error(`Invalid layout set at ${id}`);
    if (badNote(node.note)) throw Error(`Invalid note at ${id}`);
    if (badGuides(node.guides) || badGrids(node.grids)) throw Error(`Invalid guides or grids at ${id}`);
    if (node.propertyName !== undefined && (typeof node.propertyName !== 'string' || !node.propertyName.trim() || node.propertyName.length > 100 || node.source !== undefined || (node.type !== 'text' && node.type !== 'svg'))) throw Error(`Invalid component property at ${id}`);
    if (node.component !== undefined && (node.component !== true || node.type !== 'frame') || node.source !== undefined && typeof node.source !== 'string' || node.over !== undefined && (!Array.isArray(node.over) || node.over.some(item => typeof item !== 'string'))) throw Error(`Invalid component link at ${id}`);
    if (node.states !== undefined && (!record(node.states) || Object.entries(node.states).some(([name, pairs]) => !stateName(name) || !Array.isArray(pairs) || pairs.some(pair => !Array.isArray(pair) || pair.length !== 2 || pair.some(x => typeof x !== 'string')))) || node.state !== undefined && (typeof node.state !== 'string' || !stateName(node.state))) throw Error(`Invalid states at ${id}`);
    if (node.theme !== undefined && (node.type !== 'frame' || typeof node.theme !== 'string' || !themeName(node.theme))) throw Error(`Invalid theme at ${id}`);
    if (node.depthSrc !== undefined && (node.type !== 'image' || typeof node.depthSrc !== 'string' || !ASSET_PATH.test(node.depthSrc))) throw new Error(`Invalid depthSrc at ${id}`);
    for (const field of ['tag', 'text', 'svg', 'src', 'alt', 'inputType', 'placeholder'] as const) if (node[field] !== undefined && typeof node[field] !== 'string') throw new Error(`Invalid ${field} at ${id}`);
  }
  for (const [name, value] of Object.entries(doc.tokens)) if (!key(name) || !name.startsWith('--') || typeof value !== 'string') throw new Error(`Invalid token ${name}`);
  for (const [name, meta] of Object.entries(doc.tokenMeta)) if (!own(doc.tokens, name) || !record(meta) || meta.type !== undefined && typeof meta.type !== 'string' || meta.description !== undefined && typeof meta.description !== 'string') throw Error(`Invalid token meta ${name}`);
  if (doc.themes !== undefined) {
    if (!record(doc.themes)) throw new Error('Invalid themes');
    for (const [theme, overrides] of Object.entries(doc.themes)) {
      if (!key(theme) || !themeName(theme) || !record(overrides)) throw new Error(`Invalid theme ${theme}`);
      for (const [name, value] of Object.entries(overrides)) if (!key(name) || !own(doc.tokens, name) || typeof value !== 'string') throw new Error(`Invalid theme token ${theme}.${name}`);
    }
  }
  for (const [id, comment] of Object.entries(doc.comments)) {
    if (!key(id) || !/^c[0-9a-z]+$/.test(id) || !record(comment) || comment.id !== id || (!own(doc.nodes, comment.nodeId) && !own(doc.pages, comment.nodeId)) || !record(comment.offset) || !Number.isFinite(comment.offset.x) || !Number.isFinite(comment.offset.y) || !['open', 'resolved'].includes(comment.status) || !Array.isArray(comment.messages) || (comment.region !== undefined && (!record(comment.region) || ![comment.region.x, comment.region.y, comment.region.width, comment.region.height].every(Number.isFinite) || comment.region.width <= 0 || comment.region.height <= 0))) throw new Error(`Invalid comment ${id}`);
    maxId = Math.max(maxId, parseInt(id.slice(1), 36));
    if (comment.resolvedBy !== undefined && (!record(comment.resolvedBy) || !['human', 'agent'].includes(comment.resolvedBy.kind) || typeof comment.resolvedBy.id !== 'string' || typeof comment.resolvedBy.name !== 'string')) throw new Error(`Invalid resolver ${id}`);
    for (const message of comment.messages) if (!record(message) || !record(message.author) || !['human', 'agent'].includes(message.author.kind) || typeof message.author.id !== 'string' || typeof message.author.name !== 'string' || typeof message.text !== 'string' || typeof message.at !== 'string' || (message.attachments !== undefined && (!Array.isArray(message.attachments) || message.attachments.some(item => !record(item) || typeof item.name !== 'string' || typeof item.url !== 'string' || !ASSET_PATH.test(item.url))))) throw new Error(`Invalid comment message ${id}`);
  }
  for (const id of Object.keys(doc.pages)) maxId = Math.max(maxId, parseInt(id.slice(1), 36));
  for (const id of Object.keys(doc.dividers)) maxId = Math.max(maxId, parseInt(id.slice(1), 36));
  if (doc.nextId <= maxId) throw new Error('ID counter was reused');
}
