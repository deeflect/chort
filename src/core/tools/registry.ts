import { z } from 'zod';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SystemInfo } from '../../shared/api.ts';
import type { Actor, Commit, Doc, Motion, MotionEase, MotionEffect, Node, Shader, ShaderLayer } from '../../shared/types.ts';
import { canHaveShader, defaultLayer, MAX_SHADER_CONTROLS, MAX_SHADER_FRAGMENT_CHARS, MAX_SHADER_LAYERS, MAX_SHADER_PASSES, SCALE, SHADER_ALL_KINDS, SHADER_CONTROL_NAME, SPEED } from '../../shared/shader.ts';
import { boardMotionLengths, canMove, MAX_MOTION_SECONDS, MAX_MOTIONS, MIN_MOTION_SECONDS, MOTION_EASES, MOTION_EFFECTS, numericControls, videoSeconds } from '../../shared/motion.ts';
import { formatIssueMarkdown, githubIssueUrl } from '../../shared/report.ts';
import { authoredPx, FALLBACK_BOARD_HEIGHT, FALLBACK_BOARD_WIDTH, placeNextBoard, type LayoutRect } from '../../shared/layout.ts';
import { BOARD_BACKGROUND, type NewNode, type Operation } from '../../shared/ops.ts';
import type { DesignIssue } from '../../shared/worker.ts';
import { getJsx } from '../../shared/jsx.ts';
import { formatShadcnTokensCss, formatTailwindTokensCss, formatThemeBlocksCss, isSafeTokenDeclaration, themeName } from '../../shared/tokens.ts';
import { isBoundary, mainOf, statesOf } from '../../shared/states.ts';
import { firstPage } from '../../shared/pages.ts';
import { DOCUMENT_SUFFIX, LEGACY_DOCUMENT_SUFFIX, stripDocumentSuffix } from '../../shared/document-path.ts';
import { parseOperation } from '../doc/parse.ts';
import { applyOperation, unknownNode, type OpResult } from '../doc/ops.ts';
import { ROOT_LOCAL } from '../doc/components.ts';
import { pixelDiffPng, summarizeDocDiff } from '../doc/diff.ts';
import { createFiles } from '../workspace/files.ts';
import { createOpenDocuments } from '../workspace/open.ts';
import { createFocus } from '../focus.ts';
import { createTurns } from '../turns.ts';
import { createAgents } from '../agents.ts';
import { createWorkerManager } from '../worker/bridge.ts';
import { createAssets, ingestStyleUrls } from '../assets.ts';
import { createDepthModels } from '../depth.ts';
import { createFonts } from '../fonts.ts';
import { iconStyles } from '../icon-library.ts';
import { createIcons } from '../icons.ts';
import { createExporter } from '../export.ts';
import { importHtml } from '../import.ts';
import { localOrigin } from '../network.ts';
import { buildBatchHandoff, buildHandoff, handoffAssetReader, writeHandoff } from '../handoff.ts';
import { MIGRATE_PAPER_GUIDE, parsePaperExport } from '../migrate-paper.ts';
import { imageDimensions, planScreenSync, screenKeySchema, type SyncedScreen } from '../screens.ts';
import { parseCssTokens } from '../sync.ts';
import { TEMPLATE_IDS } from '../templates.ts';
import { ASSET_PATH, MEDIA_ASSET_PATH, NOTE_MAX, READ_BUDGET } from '../../shared/config.ts';
import { appRoot } from '../root.ts';
import { recentLogs, sendReport } from '../report.ts';
import { bindTokens } from '../../shared/system.ts';
import { argumentError, capText, createJsonPager, fitCount, strictDeep } from './contract.ts';

type Deps = {
  files: ReturnType<typeof createFiles>; open: ReturnType<typeof createOpenDocuments>;
  focus: ReturnType<typeof createFocus>; turns: ReturnType<typeof createTurns>;
  agents: ReturnType<typeof createAgents>; workers: ReturnType<typeof createWorkerManager>;
  assets: ReturnType<typeof createAssets>; fonts: ReturnType<typeof createFonts>;
  depthModels?: ReturnType<typeof createDepthModels>;
  icons?: ReturnType<typeof createIcons>;
  exporter: ReturnType<typeof createExporter>; appRoot?: string;
  system?: SystemInfo; reportSend?: typeof sendReport; reportLogs?: () => string;
  codeOpen?: (file: string) => boolean;
};
type Image = { data: string; mimeType: string };
export type ToolResult = { text: string; images?: Image[] };
type Context = { failedWidths: Map<string, Set<number>>; file: string; actor: Actor; signal: AbortSignal; sessionId?: string; turn: () => string; saw: (nodeId: string) => void; entry: Awaited<ReturnType<Deps['open']['get']>>; worker: NonNullable<ReturnType<Deps['workers']['get']>>; commit: (op: Operation | ((doc: Doc) => Promise<Operation>), inspect?: (next: Doc, result: OpResult) => Promise<void>, options?: { clonePlan?: boolean; expectedRev?: number }) => Promise<Commit> };
type Tool = { name: string; group: string; kind: 'read' | 'write' | 'check'; description: string; schema: z.ZodObject<z.ZodRawShape>; strict: z.ZodObject<z.ZodRawShape>; targets?: (args: Record<string, unknown>) => string[]; handler: (args: Record<string, any>, ctx: Context) => Promise<ToolResult> };
const id = z.string().min(1).max(100);
const ids = z.array(id).min(1).max(10_000);
const file = { fileId: z.string().optional() };
const expectedRev = { expectedRev: z.number().int().nonnegative().optional() };
const styleRecord = z.record(z.string(), z.union([z.string(), z.number()]));
const point = z.object({ x: z.number().finite(), y: z.number().finite() });
const rect = point.extend({ width: z.number().positive(), height: z.number().positive() });
// Browser initial values the default get_computed_styles read leaves out; properties or all: true still return them.
const INITIAL: Record<string, string[]> = {
  top: ['auto'], right: ['auto'], bottom: ['auto'], left: ['auto'], 'min-width': ['0px', 'auto'], 'min-height': ['0px', 'auto'],
  'max-width': ['none'], 'max-height': ['none'], margin: ['0px'], padding: ['0px'], gap: ['normal'], 'row-gap': ['normal'], 'column-gap': ['normal'],
  overflow: ['visible'], 'background-image': ['none'], 'font-style': ['normal'], 'letter-spacing': ['normal'], 'border-radius': ['0px'],
  'box-shadow': ['none'], opacity: ['1'], 'z-index': ['auto'], transform: ['none'], 'object-fit': ['fill'],
};
const DESIGN_STYLES = new Set([
  'display', 'position', 'top', 'right', 'bottom', 'left', 'width', 'height',
  'min-width', 'max-width', 'min-height', 'max-height', 'margin', 'padding',
  'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap',
  'row-gap', 'column-gap', 'overflow', 'background-color', 'background-image',
  'color', 'font-family', 'font-size', 'font-weight', 'font-style',
  'line-height', 'letter-spacing', 'text-align', 'border', 'border-radius',
  'box-shadow', 'opacity', 'z-index', 'transform', 'object-fit',
]);
// Saved export rows (asked for by name, or by an empty list) may hold video, so they get the long limit too.
const isVideoExport = (name: string, args: Record<string, any>) => name === 'export' && (args.type === 'video' || args.nodes === 'nodes-with-exports-only' || (args.nodes && typeof args.nodes === 'object' && Object.values(args.nodes).some(list => Array.isArray(list) && (!list.length || list.some((s: { format?: string }) => s?.format === 'mp4' || s?.format === 'webm')))));
const text = (value: unknown) => JSON.stringify(value);
const ordered = (items: Node[]) => items.sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0);
const children = (doc: Doc, parent: string) => ordered(Object.values(doc.nodes).filter(node => node.parent === parent));
const assertNode = (doc: Doc, nodeId: string) => { const node = doc.nodes[nodeId]; if (!node) throw Error(unknownNode(nodeId)); return node; };
const cssName = (name: string) => name.startsWith('--') ? name : name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`).toLowerCase();
const glob = (pattern: string) => {
  const needle = pattern.toLowerCase().replace(/\*+/g, '*');
  return (value: string) => {
    const hay = value.toLowerCase();
    let p = 0, s = 0, star = -1, match = 0;
    while (s < hay.length) {
      if (p < needle.length && needle[p] === hay[s]) { p++; s++; }
      else if (p < needle.length && needle[p] === '*') { star = p++; match = s; }
      else if (star >= 0) { p = star + 1; s = ++match; }
      else return false;
    }
    while (p < needle.length && needle[p] === '*') p++;
    return p === needle.length;
  };
};
const color = (value: string) => {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (hex) { const full = hex[1].length === 3 ? [...hex[1]].map(x => x + x).join('') : hex[1]; return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16)).join(','); }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,[^)]*)?\)$/.exec(value.trim());
  return rgb ? `${rgb[1]},${rgb[2]},${rgb[3]}` : null;
};
const MEDIA_GUIDE = `Video layer: <video src="https://…/clip.mp4" loop muted autoplay style="width:…;height:…"> in write_html (mp4, webm or mov up to 100 MB; the canvas shows the first frame).
Shaders & effects (WebGL2): use set_shader({nodeIds, shader}) or data-shader='...' on frame, image, or video nodes.
  • 25 presets: fills (mesh, grain, waves, dots, aurora, nebula, liquid, sdf-glass, grid-glow, caustics, glass-ribbon) and image/video effects (fluted-glass, ascii, halftone, chromatic, ripple, bloom, god-rays, window-light, light-trail, recursive-grid, halation, guilloche, bokeh, depth-relight). Colors accept #RRGGBB[AA] or var(--token).
  • Stacks: {kind: "stack", layers: [...]} chains ordered shaders/effects (up to 8).
  • Custom GLSL ES 3.00: {kind: "custom", passes: [{fragment, downsample?: 0.25|0.5|1, feedback?: boolean}], controls?: [{name, type: "float"|"color"|"bool"|"vec2", ...}], params?: {...}}. Write either vec4 shade(vec2 uv, vec2 q) (prelude provides u_time, u_delta, u_frame, u_resolution, u_dpr, u_mouse, u_scroll, u_tex, u_orig, u_prev, u_depth_map, u_has_tex, u_has_orig, u_has_depth_map, u_tex_size, u_colors, u_count, u_scale, sampleTex, sampleOrig, samplePrev, sampleDepth, sampleNormal, fbm, noise, col, ramp, plus u_<control>) or a full #version 300 es fragment shader. Shaders compile-verify in headless WebGL2 before committing.
  • Local 2.5D depth: depth-relight (or generateDepth: true on set_shader) runs local Depth Anything V2 on image nodes and binds u_depth_map + sampleDepth()/sampleNormal().
  • Verify animated/interactive states with get_screenshot({nodeId, time: 1.5, pointer: {x: 0.5, y: 0.5, down: true}}).
Motion (beta): set_motion({nodeIds, motion: [{effect, start, duration, ease}]}) gives a layer named moves that all end on the design as drawn; motion: null clears them.
  • Effects: fade, rise, slide, grow, drift (any layer), draw (svg strokes), hue (colour shift), and control with {control: "twist", from: 0} for any numeric shader control.
  • Eases: smooth, out, in, linear, overshoot. Times are seconds from the board's start. Stagger layers with start.
  • Check it with get_screenshot({nodeId, time}) at 2–3 times; without time a screenshot shows the design at rest. It plays on the canvas and in mp4/webm; JSX, HTML and handoff code do not carry it yet.
Video export: export with {format: "mp4" or "webm", scale: "1x", durationSeconds: 5} (1–60 s, 30 fps, scale up to 2x). It needs ffmpeg on the machine; motion, shaders and video layers move, and audio is not included. Without durationSeconds a video lasts as long as the motion, or 5 seconds.`;
function notePreview(doc: Doc, fileId: string, id: string, note: string) {
  if (note.length <= 240) return { id, note };
  const read = doc.pages[id]
    ? { tool: 'get_basic_info', args: { fileId, pageId: id, cursor: 'pages:0' } }
    : { tool: 'get_node_info', args: { fileId, nodeId: id } };
  return { id, note: note.slice(0, 240), truncated: true, next: [read] };
}

// The review step only pays when it says what to look at, so the list rides on the check result instead of the guide.
function reviewContext(doc: Doc, fileId: string, id: string) {
  let board = doc.nodes[id];
  const notes = [];
  for (;;) {
    if (board.note) notes.push(notePreview(doc, fileId, board.id, board.note));
    if (!doc.nodes[board.parent]) break;
    board = doc.nodes[board.parent];
  }
  const page = doc.pages[board.parent];
  if (page?.note) notes.push(notePreview(doc, fileId, page.id, page.note));
  const siblings = Object.values(doc.nodes).filter(node => node.parent === board.parent).sort((a,b) => a.order.localeCompare(b.order));
  const at = siblings.indexOf(board);
  const neighbors = [siblings[at - 1], siblings[at + 1]].filter(Boolean).map(node => ({ id: node.id, name: node.name.slice(0, 100) }));
  return {
    review: 'get_screenshot, then look at hierarchy, spacing, readability and clipping.',
    ...(notes.length && { notes: notes.slice(0, 3) }),
    ...(neighbors.length && !page?.archive && { neighboringBoards: neighbors }),
  };
}
// Design check findings as write warnings: actionable issues first, unchecked notices last.
const issueWarnings = (issues: DesignIssue[]) => {
  const checked: string[] = [], unchecked: string[] = [];
  for (const issue of issues) {
    if (issue.rule === 'spread') continue;
    const line = `[${issue.nodeId}] ${issue.message}${issue.status === 'unchecked' ? ' (unchecked)' : ''}`;
    (issue.status === 'unchecked' ? unchecked : checked).push(line);
  }
  const shown = checked.length > 8 ? [...checked.slice(0, 8), `${checked.length - 8} more; run check_design to inspect all.`] : checked;
  if (unchecked.length > 3) return [...shown, ...unchecked.slice(0, 2), `${unchecked.length - 2} more unchecked contrast/font notices; run check_design to inspect all.`];
  return [...shown, ...unchecked];
};
const NAMING_HINT = 'Name the work before designing: check list_resources first — another screen for the same product goes on a new page (create_page) in its existing file, while a new project gets its own file (open_file({name})); rename Untitled files (manage_resources) and "Page N" pages (update_pages).';
const TASTE_HINT = 'This file has no tokens or designs yet. If the person gave no brand, reference or style, read get_guide({topic: "taste"}) before designing.';
const resultFor = (fileName: string, value: unknown): ToolResult => ({ text: `${fileName}\n${text(value)}` });
// Unchanged when everything fits the read budget; otherwise the largest prefix that fits, in the cut form that names the continuation.
function bounded<T>(fileName: string, items: T[], whole: (items: T[]) => unknown, cut: (shown: T[]) => unknown) {
  const full = resultFor(fileName, whole(items));
  if (full.text.length <= READ_BUDGET) return full;
  return resultFor(fileName, cut(items.slice(0, fitCount(items.length, n => resultFor(fileName, cut(items.slice(0, n))).text))));
}
const byParent = (doc: Doc) => { const map = new Map<string, Node[]>(); for (const node of ordered(Object.values(doc.nodes))) (map.get(node.parent) ?? map.set(node.parent, []).get(node.parent)!).push(node); return map; };
const subtreeCount = (kids: Map<string, Node[]>) => { const memo = new Map<string, number>(); const count = (nodeId: string): number => memo.get(nodeId) ?? (memo.set(nodeId, 1 + (kids.get(nodeId) ?? []).reduce((sum, node) => sum + count(node.id), 0)), memo.get(nodeId)!); return count; };
// Component links as read tools show them, only when present.
const links = (doc: Doc, node: Node): { component?: true; instanceOf?: string; sourceId?: string; overrides?: string[] } => ({ ...(node.component ? { component: true } : {}), ...(node.source ? doc.nodes[node.source]?.component ? { instanceOf: node.source } : { sourceId: node.source } : {}), ...(node.over?.length ? { overrides: node.over } : {}) });
const updateTargets = (args: Record<string, unknown>) => (Array.isArray(args.updates) ? args.updates : []).flatMap(update => update?.nodeIds ?? (update?.nodeId ? [update.nodeId] : []));
const targets = (key: string) => (args: Record<string, unknown>) => typeof args[key] === 'string' ? [args[key] as string] : Array.isArray(args[key]) ? args[key] as string[] : [];
// Fields a commit changed on each node, by value: a style property, 'text' or another node key; '*' for a removed layer.
type Fields = Map<string, Set<string>>;
const same = (x: unknown, y: unknown) => x === y || JSON.stringify(x) === JSON.stringify(y);
function changedFields(before: Doc, after: Doc, ids: Iterable<string>): Fields {
  const fields: Fields = new Map();
  for (const id of ids) {
    const was = before.nodes[id], now = after.nodes[id];
    if (was === now) continue;
    const set = new Set<string>();
    if (!now) set.add('*');
    else if (!was) {
      // New layers conflict on the values their creator supplied, not on an unrelated new property.
      for (const key of Object.keys(now)) if (key !== 'styles') set.add(key);
      for (const [name] of now.styles) set.add(name);
      for (const state of Object.keys(now.states ?? {})) set.add('state ' + state);
    } else {
      // over is bookkeeping that follows any instance edit; states compare per state so edits to different states stay apart.
      for (const key of new Set([...Object.keys(was), ...Object.keys(now)]) as Set<keyof Node>) if (!['styles', 'over', 'states'].includes(key) && !same(was[key], now[key])) set.add(key);
      for (const state of new Set([...Object.keys(was.states ?? {}), ...Object.keys(now.states ?? {})])) if (!same(was.states?.[state], now.states?.[state])) set.add(`state ${state}`);
      const a = new Map(was.styles), b = new Map(now.styles);
      for (const name of new Set([...a.keys(), ...b.keys()])) if (a.get(name) !== b.get(name)) set.add(name);
    }
    if (set.size) fields.set(id, set);
  }
  return fields;
}
// A shorthand and its parts write the same thing: padding and padding-top, gap and row-gap, background and background-color.
const covers = (whole: string, part: string) => (part.startsWith(whole + '-') || whole === 'gap' && part.endsWith('-gap') || whole === 'inset' && /^(?:top|right|bottom|left)$/.test(part))
  && whole !== 'text' && !(whole === 'border' && part.startsWith('border-radius')) && !(whole === 'flex' && /^flex-(?:direction|wrap)$/.test(part));
const overlapping = (theirs: Set<string>, field: string) => [...theirs].filter(name => name === field || covers(name, field) || covers(field, name));
const commitIds = (commit: Commit) => new Set([...Object.keys(commit.touched), ...commit.created, ...commit.patches.filter(patch => patch.path[0] === 'nodes' && patch.path.length > 1).map(patch => String(patch.path[1]))]);
// fields null: the change is unknown (the file reloaded from disk), so it meets every field.
type Change = { rev: number; owner?: string; by: string; fields: Fields | null };
const describeChanges = (changes: Change[]) => changes.slice(-6).map(change => {
  const nodes = change.fields ? [...change.fields].map(([id, set]) => set.has('*') ? `${id} (whole layer)` : `${id} ${[...set].join(', ')}`) : ['the file'];
  return `${nodes.length ? nodes.slice(0, 4).join('; ') + (nodes.length > 4 ? ` and ${nodes.length - 4} more layers` : '') : 'no layers'} by ${change.by} (rev ${change.rev})`;
}).join('; ');
// Unguarded writes of these tools are checked field by field against what other sessions changed since this session last read.
const FIELD_CHECKED = new Set(['update_styles', 'set_text_content', 'set_image', 'set_shader', 'set_motion', 'move_nodes', 'delete_nodes', 'write_html']);
// The layers a checked write can overwrite. A delete or replace takes its descendants with it; a move carries them along unchanged.
function overwritten(name: string, args: Record<string, any>, doc: Doc): string[] {
  if (name === 'move_nodes') return args.moves.map((move: { nodeId: string }) => move.nodeId);
  if (name === 'set_shader' || name === 'set_motion') return args.nodeIds;
  if (name !== 'delete_nodes' && !(name === 'write_html' && args.mode === 'replace')) return updateTargets(args);
  const kids = byParent(doc), out = new Set<string>();
  const visit = (nodeId: string) => { out.add(nodeId); for (const node of kids.get(nodeId) ?? []) visit(node.id); };
  (name === 'delete_nodes' ? args.nodeIds : [args.targetNodeId]).forEach(visit);
  return [...out];
}
const CHANGE_LOG = 500;
function withAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? Error('Cancelled'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? Error('Cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function createToolRegistry(deps: Deps) {
  const tools: Tool[] = [];
  const lastSeenByEntry = new WeakMap<Context['entry'], Map<string, { rev: number; doc: Doc }>>();
  const agentSessionKey = (actorId: string, sessionId?: string) => `${actorId}\0${sessionId ?? ''}`;
  const getLastSeen = (entry: Context['entry'], actorId: string, sessionId?: string) => lastSeenByEntry.get(entry)?.get(agentSessionKey(actorId, sessionId));
  const setLastSeen = (entry: Context['entry'], actorId: string, sessionId: string | undefined, seen: { rev: number; doc: Doc }) => {
    let map = lastSeenByEntry.get(entry);
    if (!map) { map = new Map(); lastSeenByEntry.set(entry, map); }
    const key = agentSessionKey(actorId, sessionId);
    map.delete(key);
    map.set(key, seen);
    if (map.size > 32) map.delete(map.keys().next().value!);
  };
  // Per open document: recent commits with their owning session, and per session its baseline and the nodes it has refreshed since.
  type Session = { rev: number; readAt: Map<string, number>; failedWidths: Map<string, Set<number>>; refused?: { expected: number; at: number } };
  type Track = { doc: Doc; rev: number; log: Change[]; pending?: { next: Doc; owner: string }; sessions: Map<string, Session> };
  const tracks = new WeakMap<Context['entry'], Track>();
  const track = (entry: Context['entry']) => {
    let t = tracks.get(entry);
    if (t) return t;
    const fresh: Track = t = { doc: entry.store.snapshot(), rev: entry.store.rev, log: [], sessions: new Map() };
    tracks.set(entry, fresh);
    entry.store.subscribe(commit => {
      const next = entry.store.snapshot();
      const owner = fresh.pending?.next === next ? fresh.pending.owner : undefined;
      fresh.pending = undefined;
      // A skipped revision is a reload from disk the log never saw.
      fresh.log.push({ rev: commit.rev, owner, by: commit.actor.name, fields: commit.rev === fresh.rev + 1 ? changedFields(fresh.doc, next, commitIds(commit)) : null });
      if (fresh.log.length > CHANGE_LOG) fresh.log.shift();
      fresh.doc = next; fresh.rev = commit.rev;
    });
    return t;
  };
  const sessionOf = (t: Track, key: string, rev: number) => {
    let session = t.sessions.get(key);
    if (!session) { session = { rev, readAt: new Map(), failedWidths: new Map() }; t.sessions.set(key, session); if (t.sessions.size > 64) t.sessions.delete(t.sessions.keys().next().value!); }
    return session;
  };
  // Changes after a revision by anyone but this session; a revision older than the log counts as unknown.
  const foreignSince = (t: Track, key: string, rev: number) => {
    const changes = t.log.filter(change => change.rev > rev && change.owner !== key);
    return t.log.length && t.log[0].rev > rev + 1 ? [{ rev: t.log[0].rev - 1, by: 'an earlier change', fields: null }, ...changes] : changes;
  };
  const add = (name: string, group: string, kind: Tool['kind'], description: string, schema: Tool['schema'], handler: Tool['handler'], target?: Tool['targets']) => tools.push({ name, group, kind, description, schema: schema.strict(), strict: strictDeep(schema.strict()), handler, targets: target });
  // A write checks only the nodes it touched, one check per artboard.
  async function touchedWarnings(worker: Context['worker'], doc: Doc, nodeIds: string[]) {
    if (typeof worker.check !== 'function') return [];
    const byBoard = new Map<string, string[]>();
    for (const nodeId of nodeIds) {
      let top = doc.nodes[nodeId];
      while (top && doc.nodes[top.parent]) top = doc.nodes[top.parent];
      if (top && doc.pages[top.parent]) (byBoard.get(top.id) ?? byBoard.set(top.id, []).get(top.id)!).push(nodeId);
    }
    const warnings: string[] = [];
    // A check that fails must not undo the edit it was only reporting on.
    try { for (const [board, ids] of byBoard) warnings.push(...issueWarnings((await worker.check(board, ids)).issues)); }
    catch (error) { warnings.push(`design check skipped: ${(error as Error).message}`); }
    return warnings;
  }
  async function chooseFile(explicit?: string, sessionId?: string) {
    if (explicit) {
      const file = await deps.files.resolveFileId(explicit);
      await deps.files.info(file);
      return file;
    }
    const focused = deps.focus.get(sessionId).file;
    if (focused) { await deps.files.info(focused); return focused; }
    const open = deps.open.list();
    if (open.length === 1) return open[0];
    throw Error(open.length ? `Choose a file: ${open.join(', ')}` : 'No file is open. Call open_file first.');
  }
  const exportsDir = (fileName: string) => deps.assets.exportsDir(deps.files.path(fileName));
  async function saveExport(fileName: string, format: string, bytes: Uint8Array, signal: AbortSignal) {
    const path = join(await exportsDir(fileName), `${randomUUID()}.${format}`), temp = `${path}.tmp`;
    try { await writeFile(temp, bytes, { flag: 'wx' }); signal.throwIfAborted(); await rename(temp, path); }
    finally { await rm(temp, { force: true }); }
    return path;
  }
  async function call(name: string, input: unknown, clientName?: string, signal?: AbortSignal, sessionId?: string): Promise<ToolResult> {
    const result = await run(name, input, clientName, signal, sessionId);
    return { ...result, text: capText(result.text) };
  }
  const fontInfoBatch = (familyNames: string[]) => Promise.all(familyNames.map(async family => {
    try { return await deps.fonts.info(family); }
    catch (error) {
      const message = (error as Error).message;
      if (/^Unknown font family\b/.test(message)) return { family, found: false as const, error: message };
      throw error;
    }
  }));
  async function run(name: string, input: unknown, clientName?: string, signal?: AbortSignal, sessionId?: string): Promise<ToolResult> {
    const tool = tools.find(item => item.name === name);
    if (!tool) throw Error(`Unknown tool: ${name}`);
    if ((name === 'get_comment_thread' || name === 'set_comment_thread_status') && input && typeof input === 'object') {
      const { threadId, id, ...args } = input as Record<string, unknown>;
      if (!('commentThreadId' in args || 'commentThreadIds' in args) && (id === undefined) !== (threadId === undefined)) {
        input = { ...args, commentThreadId: threadId ?? id };
      }
    }
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      const args = { ...input } as Record<string, unknown>;
      const alias = (from: string, to: string, single = false) => {
        if (!(from in args) || to in args) return;
        args[to] = single ? [args[from]] : args[from];
        delete args[from];
      };
      if (name === 'get_font_family_info') { alias('families','familyNames'); alias('family','familyNames',true); }
      if (['get_computed_styles', 'delete_nodes', 'detach_instance', 'archive_nodes', 'finish_working_on_nodes'].includes(name)) alias('nodeId','nodeIds',true);
      if (name === 'find_nodes') alias('text','textValue');
      if (name === 'get_screenshot') { alias('maxEdge', 'maxLongEdge'); alias('maxSize', 'maxLongEdge'); }
      if (name === 'manage_resources' && ['archive', 'unarchive', 'move'].includes(String(args.action))) alias('resourceId', 'resourceIds', true);
      if (name === 'update_pages' && !('updates' in args) && typeof args.pageId === 'string') {
        const update: Record<string, unknown> = { pageId: args.pageId };
        delete args.pageId;
        for (const k of ['name', 'icon', 'background'] as const) if (k in args) { update[k] = args[k]; delete args[k]; }
        args.updates = [update];
      }
      if (['list_resources', 'get_guide', 'search_icons', 'get_font_family_info'].includes(name) && (typeof args.fileId === 'string' || args.fileId === undefined)) delete args.fileId;
      input = args;
    }
    const parsed = tool.strict.safeParse(input ?? {});
    if (!parsed.success) throw Error(argumentError(name, tool.strict, parsed.error, input ?? {}));
    const args = parsed.data as Record<string, any>;
    const actor = deps.agents.identify(clientName);
    await deps.agents.seen(actor);
    const deadline = AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]);
    if (name === 'get_font_family_info') return resultFor('workspace', await withAbort(fontInfoBatch(args.familyNames), deadline));
    if (name === 'search_icons') return tool.handler(args, { signal: deadline, sessionId } as Context);
    if (name === 'get_guide') return tool.handler(args, { signal: deadline, sessionId } as Context);
    if (name === 'report_issue') return tool.handler(args, { actor, signal: deadline, sessionId } as Context);
    if (name === 'get_basic_info' && !args.fileId && !deps.focus.get(sessionId).file && !deps.open.list().length) {
      const files = await withAbort(deps.files.list(), deadline);
      return bounded('workspace', files, shown => ({ files: shown, pages: [], artboards: [] }), shown => ({ files: shown, pages: [], artboards: [], total: files.length, truncated: true, next: [{ tool: 'list_resources', args: { limit: 50, offset: 0, includeArchived: true } }] }));
    }
    if (name === 'open_file') return tool.handler(args, { actor, signal: deadline, sessionId } as Context);
    if (['list_resources', 'manage_resources'].includes(name)) {
      return tool.handler(args, { signal: deadline, sessionId } as Context);
    }
    // Digest reads a live page and never edits a file, so it needs no open file and no write turn.
    if (name === 'snapshot_url' && args.mode === 'digest') return resultFor('workspace', await withAbort(deps.workers.digest(args.url, args.width ?? 1440), deadline));
    const fileName = await chooseFile(args.fileId, sessionId);
    const entry = await deps.open.get(fileName, actor.name);
    const worker = deps.workers.get(fileName);
    if (!worker) throw Error(`Worker unavailable for ${fileName}`);
    const tracked = track(entry), sessionKey = agentSessionKey(actor.id, sessionId), startRev = entry.store.rev;
    const session = sessionOf(tracked, sessionKey, startRev);
    const seen = (key: string, revision = startRev) => {
      session.readAt.set(key, Math.max(revision, session.readAt.get(key) ?? 0));
      if (session.readAt.size > 4096) session.readAt.delete(session.readAt.keys().next().value!);
    };
    const turn = deps.turns.begin({ actor, file: fileName, kind: tool.kind, targets: tool.targets?.(args), sessionId });
    const timeout = AbortSignal.timeout(isVideoExport(name, args) ? 300_000 : 60_000);
    const combined = AbortSignal.any([turn.signal, timeout, ...(signal ? [signal] : [])]);
    let committed: Commit | undefined;
    let commits = 0;
    const notices: NonNullable<Commit['notices']> = [];
    try {
      const ctx: Context = { failedWidths: session.failedWidths, file: fileName, actor, signal: combined, sessionId, turn: () => deps.turns.turnFor(turn.callId), saw: nodeId => seen(nodeId), entry, worker,
        commit: async (op, inspect, options) => {
          const checkRev = options?.expectedRev;
          if (checkRev === undefined && session.refused && 'expectedRev' in tool.schema.shape && foreignSince(tracked, sessionKey, session.rev).length) {
            throw Error(`Stale write: expectedRev ${session.refused.expected} was refused at rev ${session.refused.at} and this session has not read the file since others changed it. Nothing was written. Re-read the nodes you are changing, then retry with expectedRev set to the current rev (${entry.store.rev}).`);
          }
          const fieldCheck = checkRev === undefined && FIELD_CHECKED.has(name);
          // Runs after the change is applied and before it is published, so a refusal rolls it back whole.
          const guarded = async (next: Doc, result: OpResult) => {
            await inspect?.(next, result);
            const foreign = fieldCheck ? foreignSince(tracked, sessionKey, session.rev) : [];
            if (foreign.length) {
              const before = entry.store.snapshot(), mine = changedFields(before, next, overwritten(name, args, before));
              const clashes = foreign.flatMap(change => [...mine].flatMap(([id, fields]) => {
                if (change.rev <= (session.readAt.get(id) ?? 0)) return [];
                const theirs = change.fields === null ? null : change.fields.get(id);
                if (theirs === undefined) return [];
                // Removing a layer drops every field they changed on it.
                const hit = [...fields.has('*') && theirs ? theirs : fields].filter(field => {
                  const names = !theirs || theirs.has('*') ? [field] : overlapping(theirs, field);
                  return names.some(name => change.rev > Math.max(session.readAt.get(id + ':' + field) ?? 0, session.readAt.get(id + ':' + name) ?? 0));
                });
                return hit.length ? [`${id} ${hit.join(', ')} by ${change.by} (rev ${change.rev})`] : [];
              }));
              if (clashes.length) throw Error(`Write conflict: unseen edits to the same fields: ${clashes.slice(0, 8).join('; ')}${clashes.length > 8 ? ` and ${clashes.length - 8} more` : ''}. Nothing was written. Re-read those nodes (get_node_info or get_computed_styles) and retry; to overwrite deliberately, pass expectedRev: ${entry.store.rev}.`);
            }
            tracked.pending = { next, owner: sessionKey };
          };
          const planned = checkRev === undefined ? op : async (doc: Doc) => {
            if (entry.store.rev !== checkRev) throw Error(`Document revision conflict: expected rev ${checkRev}, current rev is ${entry.store.rev}. Re-read before retrying.`);
            return typeof op === 'function' ? op(doc) : op;
          };
          const clonePlan = checkRev !== undefined && typeof op !== 'function' ? false : options?.clonePlan;
          committed = await entry.store.commit(actor, () => deps.turns.turnFor(turn.callId), planned, combined, guarded, clonePlan === undefined ? undefined : { clonePlan });
          commits++;
          // A guarded edit can supersede those fields only. It proves nothing about other edits in the file.
          if (checkRev !== undefined) {
            session.refused = undefined;
            const change = tracked.log.find(item => item.rev === committed!.rev);
            for (const [id,fields] of change?.fields ?? []) {
              for (const field of fields) seen(field === '*' ? id : id + ':' + field, committed.rev);
            }
          }
          if (!foreignSince(tracked, sessionKey, session.rev).some(change => change.rev <= committed!.rev)) session.rev = Math.max(session.rev, committed.rev);
          notices.push(...committed.notices ?? []);
          return committed;
        } };
      const work = tool.handler(args, ctx);
      const result = await (tool.kind === 'write' || name === 'export' || name === 'export_handoff' ? work : withAbort(work, combined));
      if (name === 'get_node_info' || name === 'get_computed_styles') {
        // Only acknowledge data actually returned. A paged result may omit requested nodes.
        const body = JSON.parse(result.text.slice(result.text.indexOf('\n') + 1));
        if (name === 'get_node_info') {
          for (const {node} of body.nodes ?? [body]) seen(node.id);
        } else {
          const queried = args.properties?.length ? args.properties.map(cssName) : [...DESIGN_STYLES, ...(args.all ? Object.keys(INITIAL) : [])];
          for (const id of args.nodeIds) if (body[id]) {
            for (const field of new Set([...Object.keys(body[id].styles ?? {}), ...queried])) seen(id + ':' + field);
          }
        }
        if (session.refused && startRev >= session.refused.at) session.refused = undefined;
      }
      // Acknowledging our own write is safe only when no unseen revision intervened.
      const previous = committed && getLastSeen(entry, actor.id, sessionId);
      if (committed && previous && previous.rev + commits === committed.rev && committed.rev === entry.store.rev) {
        setLastSeen(entry, actor.id, sessionId, { rev: committed.rev, doc: entry.store.snapshot() });
      }
      if (!notices.length) return result;
      // Notices join the result's JSON body (after the file line) so the agent reads them with the rest.
      const at = result.text.indexOf('\n');
      try { const body = JSON.parse(result.text.slice(at + 1)); if (body && typeof body === 'object' && !Array.isArray(body)) return { ...result, text: `${result.text.slice(0, at)}\n${text({ ...body, notices })}` }; } catch { /* not JSON */ }
      return { ...result, text: `${result.text}\n${text({ notices })}` };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Document revision conflict') && args.expectedRev !== undefined) {
        const at = entry.store.rev;
        session.refused = { expected: args.expectedRev, at };
        const changes = tracked.log.filter(change => change.rev > args.expectedRev);
        throw Error(`Document revision conflict: expected rev ${args.expectedRev}, current rev is ${at}.${changes.length ? ` Changed since: ${describeChanges(changes)}.` : ''} Nothing was written. Re-read what you are changing, then retry with expectedRev: ${at}; keep expectedRev on the retry.`, { cause: error });
      }
      if (error instanceof Error && /^Unknown (node |(comment thread|id|page): )/.test(error.message)) {
        const hint = args.fileId === undefined ? ' (no fileId passed; pass fileId if targeting another file)' : '';
        throw Error(`${error.message}\nSearched in ${JSON.stringify(fileName)}${hint}.`, { cause: error });
      }
      throw error;
    } finally { deps.turns.end(actor, fileName, turn.callId, committed); }
  }

  add('list_resources', 'files', 'read', 'List workspace files and folders.', z.object({ parentId: z.string().optional(), includeArchived: z.boolean().default(false), limit: z.number().int().min(1).max(500).default(50), offset: z.number().int().nonnegative().default(0) }), async (a, ctx) => {
    const items = (await deps.files.listResources()).filter(item => (a.includeArchived || !item.archived) && (a.parentId === undefined || item.parentId === (a.parentId === 'root' ? null : a.parentId))).map(item => ({
      ...item,
      open: item.type === 'file' && ('kind' in item && item.kind === 'code' ? Boolean(deps.codeOpen?.(item.id)) : deps.open.list().includes(item.id)),
      active: item.type === 'file' && deps.focus.get(ctx.sessionId).file === item.id,
    }));
    const recent = (x: typeof items[number], y: typeof items[number]) => y.modifiedAt.localeCompare(x.modifiedAt);
    const open = items.filter(item => item.open).sort(recent);
    const files = items.filter(item => !item.open && item.type === 'file').sort(recent);
    const folders = items.filter(item => item.type === 'folder').sort(recent);
    const sorted = [...open, ...files, ...folders];
    const page = sorted.slice(a.offset, a.offset + a.limit);
    const result = (items: typeof page) => ({ total: sorted.length, items, truncated: a.offset + items.length < sorted.length, ...(a.offset + items.length < sorted.length ? { next: [{ tool: 'list_resources', args: { parentId: a.parentId, includeArchived: a.includeArchived, limit: a.limit, offset: a.offset + items.length } }] } : {}) });
    return bounded('workspace', page, result, result);
  });
  const archiveResources = async (ids: string[], archived: boolean) => {
    const resourceIds = await Promise.all(ids.map(id => deps.files.resolveFileId(id)));
    const resources = new Map((await deps.files.listResources()).map(item => [item.id, item]));
    for (const id of resourceIds) if (!resources.has(id)) throw Error(`Unknown resource: ${id}`);
    const changed = resourceIds.filter(id => resources.get(id)!.archived !== archived);
    const result = changed.length ? await deps.files.moveResources(changed, archived ? 'archive' : null) : { moved: [], alreadyThere: [] };
    return { moved: result.moved, alreadyThere: [...result.alreadyThere, ...resourceIds.filter(id => resources.get(id)!.archived === archived)] };
  };
  add('manage_resources', 'files', 'write', 'Create, rename, move or archive workspace files and folders.', z.object({
    action: z.enum(['create_file', 'create_folder', 'rename', 'move', 'archive', 'unarchive']),
    name: z.string().optional(),
    parentId: z.string().optional(),
    cloneFileId: z.string().optional(),
    template: z.enum(TEMPLATE_IDS).optional(),
    resourceId: z.string().optional(),
    resourceIds: ids.optional(),
  }), async (a, ctx) => {
    switch (a.action) {
      case 'create_file':
        if (!a.cloneFileId) return resultFor('workspace', await deps.files.create(a.name, ctx.signal, a.parentId, a.template));
        return resultFor('workspace', await deps.files.duplicate(await deps.files.resolveFileId(a.cloneFileId), a.name, a.parentId));
      case 'create_folder':
        return resultFor('workspace', await deps.files.createFolder(a.name ?? 'Untitled project', a.parentId));
      case 'rename': {
        if (!a.resourceId || !a.name) throw Error('rename requires resourceId and name');
        const id = await deps.files.resolveFileId(a.resourceId);
        return resultFor('workspace', await deps.files.moveResources([id], dirname(id) === '.' ? null : dirname(id), a.name));
      }
      case 'move':
        if (!a.resourceIds?.length || a.parentId === undefined) throw Error('move requires resourceIds and parentId');
        return resultFor('workspace', await deps.files.moveResources(await Promise.all(a.resourceIds.map((id: string) => deps.files.resolveFileId(id))), a.parentId));
      case 'archive':
        if (!a.resourceIds?.length) throw Error('archive requires resourceIds');
        return resultFor('workspace', await archiveResources(a.resourceIds, true));
      case 'unarchive':
        if (!a.resourceIds?.length) throw Error('unarchive requires resourceIds');
        return resultFor('workspace', await archiveResources(a.resourceIds, false));
    }
    throw Error(`Unknown action: ${a.action}`);
  });
  add('get_children', 'read', 'read', 'Read direct children of a node.', z.object({ ...file, nodeId: id, offset: z.number().int().nonnegative().default(0) }), async (a, ctx) => {
    const doc = ctx.entry.store.snapshot();
    const all = children(doc, a.nodeId).map(node => ({ id: node.id, name: node.name, type: node.type, ...links(doc, node) }));
    return bounded(ctx.file, all.slice(a.offset), items => items, shown => ({ total: all.length, children: shown, truncated: true, next: [{ tool: 'get_children', args: { fileId: ctx.file, nodeId: a.nodeId, offset: a.offset + shown.length } }] }));
  });
  add('get_guide', 'read', 'read', 'Read a chort guide.', z.object({ topic: z.enum(['guide', 'taste', 'code', 'code-taste', 'motion', 'media', 'mobile-status-bar', 'migrate-paper']).default('guide'), section: z.string().optional() }), async a => {
    const skillGuides: Record<string, [string, string]> = {
      guide: ['chort', 'SKILL.md'],
      taste: ['chort', 'taste.md'],
      code: ['chort-code', 'SKILL.md'],
      'code-taste': ['chort-code', 'taste.md'],
      motion: ['chort-code', 'motion.md'],
    };
    if (Object.hasOwn(skillGuides, a.topic)) {
      const [dir, name] = skillGuides[a.topic];
      const source = await readFile(join(appRoot(deps.appRoot), 'skills', dir, name), 'utf8');
      if (a.section === 'all') return {text:source};
      const [intro,...parts] = source.split(/(?=^## )/m);
      const sections = parts.map(part => part.slice(3,part.indexOf('\n')).trim());
      if (a.section) {
        const wanted = a.section.trim().toLowerCase();
        const part = parts[sections.findIndex(section => section.toLowerCase() === wanted)];
        if (!part) throw Error('Choose section: ' + [...sections,'all'].join(', '));
        return {text:part};
      }
      const cleanIntro = intro.replace(/^---[^]*?---\s*/,'');
      if (a.topic !== 'guide') return {text:cleanIntro + parts.join('')};
      const index = JSON.stringify({sections, next:{tool:'get_guide',args:{topic:a.topic,section:'The loop'}}});
      return {text:[cleanIntro, ...parts[0].match(/^\d+\. \*\*.+?\*\*/gm) ?? [], parts[sections.indexOf('From Draft to code')], index].join('\n')};
    }
    if (a.topic === 'media') return { text: MEDIA_GUIDE };
    if (a.topic === 'migrate-paper') return { text: MIGRATE_PAPER_GUIDE };
    return { text: 'Paste this HTML into a mobile artboard, then adjust the time and colors:\n<div style="height:44px;padding:8px 20px;display:flex;align-items:center;justify-content:space-between;font:600 14px system-ui;color:#111"><span>9:41</span><span style="display:flex;align-items:center;gap:6px"><span aria-label="Signal">▂▄▆█</span><span aria-label="Wi-Fi">◕</span><span aria-label="Battery">▰</span></span></div>' };
  });
  add('finish_working_on_nodes', 'check', 'read', 'Clear this agent’s working marks.', z.object({ ...file, nodeIds: ids.optional() }), async (a, ctx) => { deps.turns.finish(ctx.file, ctx.actor.id, a.nodeIds, ctx.sessionId); return resultFor(ctx.file, { finished: a.nodeIds ?? 'all' }); });
  // Guides compact as { x: [...], y: [...] } in board px; grids as stored. Both only when set.
  const boardEntry = ({ id, name, parent, note, guides, grids, theme, layoutSet }: Node, boxes: Record<string, { width?: number; height?: number } | null>) => ({ id, name, page: parent, width: boxes[id]?.width, height: boxes[id]?.height, ...(layoutSet ? { layoutSet } : {}), ...(theme ? { theme } : {}), ...(note ? { note } : {}),
    ...(guides ? { guides: Object.fromEntries((['x', 'y'] as const).flatMap(axis => { const at = guides.filter(guide => guide.axis === axis).map(guide => guide.at); return at.length ? [[axis, at]] : []; })) } : {}), ...(grids ? { grids } : {}) });
  function resumeContext(doc: Doc, ctx: Context, pageId?: string) {
    const notes = new Map<string, string>();
    const selected = deps.focus.getSelection(ctx.file).filter(id => doc.nodes[id] && (!pageId || commentPage(doc, id) === pageId));
    const selection = selected.slice(0, 5).map(id => {
      const node = doc.nodes[id];
      let top = node, theme = node.theme;
      for (;;) {
        if (top.note) notes.set(top.id, top.note);
        theme ??= top.theme;
        if (!doc.nodes[top.parent]) break;
        top = doc.nodes[top.parent];
      }
      return { id, name: node.name.slice(0, 100), type: node.type, artboard: top.id, page: top.parent, theme, ...links(doc, node) };
    });
    const page = doc.pages[pageId ?? selection[0]?.page ?? deps.focus.pageFor(ctx.file, ctx.sessionId) ?? ''];
    if (page?.note) notes.set(page.id, page.note);
    const components = Object.values(doc.nodes).filter(node => node.component);
    const feedback = Object.values(doc.comments).filter(c => c.status === 'open' && (!pageId || commentPage(doc, c.nodeId) === pageId));
    const targets = new Set(selection.flatMap(item => [item.id, item.artboard]));
    feedback.sort((x, y) => Number(targets.has(y.nodeId)) - Number(targets.has(x.nodeId)));
    return {
      ...(selection.length ? { selection, selectionCount: selected.length } : {}),
      ...(notes.size ? { notes: [...notes].slice(0, 5).map(([id, note]) => notePreview(doc, ctx.file, id, note)) } : {}),
      ...(components.length ? { componentCount: components.length, components: components.slice(0, 8).map(({ id, name }) => ({ id, name: name.slice(0, 100) })) } : {}),
      ...(feedback.length ? { openCommentCount: feedback.length, openComments: feedback.slice(0, 5).map(({ id, nodeId, messages }) => ({ id, nodeId, preview: messages[0]?.text.slice(0, 160) })) } : {}),
    };
  }
  const summaryPage = createJsonPager();
  function basicInfo(a: { pageId?: string; cursor?: string }, ctx: Context, options?: { consumeSeen?: boolean }) {
    return ctx.entry.store.run(async doc => {
      const continuing = a.cursor?.startsWith('page-');
      const prevSeen = ctx.actor ? getLastSeen(ctx.entry, ctx.actor.id, ctx.sessionId) : undefined;
      const result = continuing ? undefined : await readBasicInfo(a, ctx, doc);
      ctx.signal.throwIfAborted();
      if (a.cursor && result) return result;
      const rev = ctx.entry.store.rev;
      const seen = () => {
        // open_file initializes lastSeen on a first visit, but keeps pending humanChanges unread for a follow-up get_basic_info.
        if (options?.consumeSeen !== false || !prevSeen) setLastSeen(ctx.entry, ctx.actor.id, ctx.sessionId, { rev, doc });
      };
      if (result && result.text.length <= READ_BUDGET) { seen(); return result; }
      // An escaped brief or a large diff may overflow even the counts-only summary.
      const owner = [ctx.actor.id, ctx.sessionId, rev, getLastSeen(ctx.entry, ctx.actor.id, ctx.sessionId)?.rev];
      const page = summaryPage('get_basic_info', { fileId: ctx.file, pageId: a.pageId }, owner, a.cursor,
        result && JSON.parse(result.text.slice(ctx.file.length + 1)), READ_BUDGET - ctx.file.length - 1);
      if (!page.next) seen();
      return resultFor(ctx.file, page);
    }, ctx.signal, () => { void ctx.worker.interrupt?.(); });
  }
  async function readBasicInfo(a: { pageId?: string; cursor?: string }, ctx: Context, doc: Doc) {
    if (a.pageId && !doc.pages[a.pageId]) throw Error(`Unknown page: ${a.pageId}`);
    const match = a.cursor?.match(/^(pages|dividers|artboards|fonts|tokens):(0|[1-9]\d*)$/);
    if (a.cursor && !match) throw Error('Invalid basic info cursor');
    const section = match?.[1] as 'pages' | 'dividers' | 'artboards' | 'fonts' | 'tokens' | undefined;
    const offset = match ? Number(match[2]) : 0;
    if (!Number.isSafeInteger(offset)) throw Error('Invalid basic info cursor');
    const boards = Object.values(doc.nodes).filter(node => doc.pages[node.parent] && (!a.pageId || node.parent === a.pageId));
    const pages = Object.values(doc.pages).filter(page => !a.pageId || page.id === a.pageId).sort((x, y) => x.order.localeCompare(y.order));
    const dividers = Object.values(doc.dividers).sort((x, y) => x.order.localeCompare(y.order));
    const tokenEntries = Object.entries(doc.tokens);
    // Untitled files and "Page N" pages are defaults nobody chose.
    const unnamed = /^Untitled( \d+)?$/.test(stripDocumentSuffix(basename(ctx.file))) || Object.values(doc.pages).some(page => /^Page \d+$/.test(page.name));
    const prevSeen = ctx.actor ? getLastSeen(ctx.entry, ctx.actor.id, ctx.sessionId) : undefined;
    let humanChanges: Record<string, unknown> | undefined;
    if (!section && prevSeen && prevSeen.rev < ctx.entry.store.rev) {
      const diff = summarizeDocDiff(prevSeen.doc, doc);
      if (diff.summary !== 'No changes') {
        humanChanges = {
          sinceRev: prevSeen.rev,
          summary: diff.summary,
          ...(diff.added.length ? { added: diff.added.slice(0, 20) } : {}),
          ...(diff.removed.length ? { removed: diff.removed.slice(0, 20) } : {}),
          ...(diff.changed.length ? { changed: diff.changed.slice(0, 20) } : {}),
          ...(diff.tokens.added.length || diff.tokens.updated.length || diff.tokens.removed.length ? { tokens: diff.tokens } : {}),
          ...(diff.themes.added.length || diff.themes.updated.length || diff.themes.removed.length ? { themes: diff.themes } : {}),
          ...(diff.pages.added.length || diff.pages.updated.length || diff.pages.removed.length ? { pages: diff.pages } : {}),
          ...(diff.briefChanged ? { briefChanged: true } : {}),
        };
      }
    }
    const themeList = doc.themes ? Object.keys(doc.themes).sort() : [];
    // The brief rides on the first full read and after it changes, not on every read or page of a section.
    const sendBrief = doc.brief && !section && prevSeen?.doc.brief !== doc.brief;
    const rev = ctx.entry.store.rev;
    if (section) {
      let items: unknown[];
      let total: number;
      if (section === 'artboards') {
        const selected = boards.slice(offset, offset + 100);
        const boxes = await ctx.worker.measure(selected.map(node => node.id));
        items = selected.map(node => boardEntry(node, boxes));
        total = boards.length;
      } else if (section === 'fonts') {
        const families = await ctx.worker.fontFamilies(boards.map(node => node.id));
        items = families.slice(offset); total = families.length;
      } else {
        const all = section === 'pages' ? pages : section === 'dividers' ? dividers : tokenEntries;
        items = all.slice(offset); total = all.length;
      }
      const render = (shown: unknown[], count = shown.length) => ({ rev, section, total, offset, items: shown, truncated: offset + count < total, ...(offset + count < total ? { next: [{ tool: 'get_basic_info', args: { fileId: ctx.file, pageId: a.pageId, cursor: `${section}:${offset + count}` } }] } : {}) });
      if (items.length && resultFor(ctx.file, render(items.slice(0, 1))).text.length > READ_BUDGET) {
        const first = items[0];
        const excerpt = section === 'tokens' ? [(first as [string, string])[0].slice(0, 1000), (first as [string, string])[1].slice(0, 1000)] : section === 'fonts' ? String(first).slice(0, 1000) : { id: (first as { id: string }).id.slice(0, 1000), name: (first as { name?: string }).name?.slice(0, 1000) };
        return resultFor(ctx.file, { ...render([excerpt], 1), itemCapped: true, recovery: `Read the full item in ${ctx.file}/doc.json; this one item exceeds the tool read budget.` });
      }
      return bounded(ctx.file, items, render, render);
    }
    const base = { rev, ...resumeContext(doc, ctx, a.pageId), ...(themeList.length ? { themes: themeList } : {}), ...(sendBrief ? { brief: doc.brief } : {}), ...(humanChanges ? { humanChanges } : {}), ...(!tokenEntries.length && Object.values(doc.nodes).every(node => doc.pages[node.parent]) ? { hint: TASTE_HINT } : {}), ...(unnamed ? { naming: NAMING_HINT } : {}) };
    const boardIds = boards.map(node => node.id);
    const boxes = await ctx.worker.measure(boardIds);
    const fonts = await ctx.worker.fontFamilies(boardIds);
    const full = resultFor(ctx.file, { ...base, pages, dividers, artboards: boards.map(node => boardEntry(node, boxes)), fonts, tokens: doc.tokens });
    if (full.text.length <= READ_BUDGET) return full;
    return resultFor(ctx.file, { ...base, pageCount: pages.length, dividerCount: dividers.length, artboardCount: boards.length, fontCount: fonts.length, tokenCount: tokenEntries.length, next: (['pages', 'dividers', 'artboards', 'fonts', 'tokens'] as const).map(section => ({ tool: 'get_basic_info', args: { fileId: ctx.file, pageId: a.pageId, cursor: `${section}:0` } })) });
  }
  add('get_basic_info', 'read', 'read', 'Read file summary.', z.object({ ...file, pageId: id.optional(), cursor: z.string().optional() }), basicInfo);
  add('get_selection', 'read', 'read', 'Read editor selection.', z.object(file), async (_a, ctx) => {
    const doc = ctx.entry.store.snapshot();
    const selected = deps.focus.getSelection(ctx.file).filter(id => doc.nodes[id]);
    const boxes = await ctx.entry.store.run(() => ctx.worker.measure(selected), ctx.signal, () => { void ctx.worker.interrupt?.(); });
    return resultFor(ctx.file, selected.map(id => {
      const node = doc.nodes[id]; let top = node;
      while (doc.nodes[top.parent]) top = doc.nodes[top.parent];
      return { id, name: node.name, type: node.type, width: boxes[id]?.width, height: boxes[id]?.height, artboard: top.id };
    }));
  });
  add('get_tree_summary', 'read', 'read', 'Read layer tree.', z.object({ ...file, nodeId: id.optional(), pageId: id.optional(), depth: z.number().finite().default(3), offset: z.number().int().nonnegative().default(0) }), async (a, ctx) => {
    const doc = ctx.entry.store.snapshot();
    const root = a.nodeId ?? a.pageId ?? deps.focus.pageFor(ctx.file, ctx.sessionId) ?? firstPage(doc)?.id ?? '';
    if (!doc.pages[root] && !doc.nodes[root]) throw Error(a.nodeId ? unknownNode(root) : `Unknown page: ${root}`);
    const depth = Math.max(0, Math.min(10, Math.floor(a.depth)));
    const kids = byParent(doc), list = (parent: string) => kids.get(parent) ?? [], count = subtreeCount(kids);
    const inRange: string[] = [], collect = (parent: string, level: number, skip: number) => { if (level > depth) return; for (const node of list(parent).slice(skip)) { inRange.push(node.id); collect(node.id, level + 1, 0); } };
    collect(root, 1, a.offset);
    const boxes = await ctx.entry.store.run(() => ctx.worker.measure(inRange), ctx.signal, () => { void ctx.worker.interrupt?.(); });
    // One line per node: indent, id, type, "name", [note], measured size, and the child count where depth stops.
    // caps[level] limits children shown per parent at that level; cuts become a line plus a `next` call.
    const render = (caps: number[]) => {
      const next: { tool: string; args: Record<string, unknown> }[] = [], lines: string[] = [];
      const walk = (parent: string, level: number, skip: number) => {
        const all = list(parent).slice(skip), shown = all.slice(0, caps[level] ?? all.length), indent = '  '.repeat(level - 1);
        for (const node of shown) {
          const box = boxes[node.id] as { width?: number; height?: number } | null | undefined, inner = list(node.id).length;
          const link = links(doc, node);
          lines.push(`${indent}${node.id} ${node.type} ${JSON.stringify(node.name)}${node.note ? ' [note]' : ''}${link.component ? ' [component]' : ''}${link.instanceOf ? ` [instanceOf ${link.instanceOf}]` : ''}${link.sourceId ? ` [sourceId ${link.sourceId}]` : ''}${link.overrides ? ` [overrides ${link.overrides.join(', ')}]` : ''}${node.states ? ` [states ${Object.keys(node.states).join(', ')}]` : ''}${node.state ? ` [state ${node.state}]` : ''}${box?.width !== undefined ? ` ${Math.round(box.width)}x${Math.round(box.height ?? 0)}` : ''}${level === depth && inner ? ` +${inner} children` : ''}`);
          if (level < depth) walk(node.id, level + 1, 0);
        }
        if (shown.length < all.length) {
          const args = { fileId: ctx.file, ...(doc.pages[parent] ? { pageId: parent } : { nodeId: parent }), offset: skip + shown.length, depth: depth - level + 1 };
          lines.push(`${indent}${all.length - shown.length} more children (${all.slice(shown.length).reduce((sum, node) => sum + count(node.id), 0)} nodes) not shown; get_tree_summary ${JSON.stringify(args)}`);
          next.push({ tool: 'get_tree_summary', args });
        }
      };
      if (depth >= 1) walk(root, 1, a.offset); else lines.push(`+${list(root).slice(a.offset).length} children`);
      return { text: `${ctx.file}\nroot ${root}\n${lines.join('\n')}${next.length ? `\n\n${JSON.stringify({ truncated: true, next })}` : ''}` };
    };
    const caps: number[] = [];
    let result = render(caps);
    // Breadth first: the deepest level loses children first; level 1 keeps at least one so a continuation always advances.
    for (let level = depth; level >= 1 && result.text.length > READ_BUDGET; level--) {
      let low = level === 1 ? 1 : 0, high = Math.max(low, ...[...kids.values()].map(items => items.length));
      while (low < high) { const mid = (low + high + 1) >> 1; caps[level] = mid; if (render(caps).text.length <= READ_BUDGET) low = mid; else high = mid - 1; }
      caps[level] = low; result = render(caps);
    }
    return result;
  }, targets('nodeId'));
  add('get_node_info', 'read', 'read', 'Read node data and child IDs.', z.object({ ...file, nodeId: id.optional(), nodeIds: ids.optional() }), async (a, ctx) => {
    const doc = ctx.entry.store.snapshot();
    const requested = [...new Set([...(a.nodeId ? [a.nodeId] : []), ...(a.nodeIds ?? [])])];
    if (!requested.length) throw Error('Provide nodeId or nodeIds');
    const formatNode = (nodeId: string, shorten: boolean) => {
      const { component: _component, source: _source, over: _over, ...fields } = assertNode(doc, nodeId);
      const base = { ...fields, ...links(doc, doc.nodes[nodeId]) };
      const node = shorten ? { ...base, ...(base.text && base.text.length > 2_000 ? { text: `${base.text.slice(0, 2_000)}… [${base.text.length} characters; get_jsx returns all]` } : {}), ...(base.svg && base.svg.length > 2_000 ? { svg: `${base.svg.slice(0, 2_000)}… [${base.svg.length} characters; get_jsx returns all]` } : {}) } : base;
      return { node, children: children(doc, base.id).map(child => child.id) };
    };
    if (!a.nodeIds) {
      const single = formatNode(requested[0], false);
      const whole = resultFor(ctx.file, single);
      if (whole.text.length <= READ_BUDGET) return whole;
      // Long markup goes to get_jsx and long child lists to get_children.
      const short = formatNode(requested[0], true);
      const cut = (n: number) => ({ node: short.node, children: short.children.slice(0, n), ...(n < short.children.length ? { childCount: short.children.length, truncated: true, next: [{ tool: 'get_children', args: { fileId: ctx.file, nodeId: short.node.id, offset: n } }] } : {}) });
      return resultFor(ctx.file, cut(fitCount(short.children.length, n => resultFor(ctx.file, cut(n)).text)));
    }
    const entries = requested.map(nodeId => formatNode(nodeId, false));
    const whole = resultFor(ctx.file, { nodes: entries });
    if (whole.text.length <= READ_BUDGET) return whole;
    const shortEntries = requested.map(nodeId => formatNode(nodeId, true));
    return bounded(ctx.file, shortEntries, items => ({ nodes: items }), shown => ({ nodes: shown, total: shortEntries.length, truncated: true, next: [{ tool: 'get_node_info', args: { fileId: ctx.file, nodeIds: requested.slice(shown.length) } }] }));
  }, args => typeof args.nodeId === 'string' ? [args.nodeId] : Array.isArray(args.nodeIds) ? args.nodeIds as string[] : []);
  add('get_computed_styles', 'read', 'read', 'Read computed styles (design set by default).', z.object({ ...file, nodeIds: ids, properties: z.array(z.string().min(1)).optional(), all: z.boolean().optional() }), async (a, ctx) => {
    const raw = await ctx.entry.store.run(() => ctx.worker.computed(a.nodeIds), ctx.signal, () => { void ctx.worker.interrupt?.(); });
    const allow = a.properties?.length ? new Set(a.properties.map(cssName)) : a.all ? null : DESIGN_STYLES;
    const keep = allow === DESIGN_STYLES ? ([prop, value]: [string, string]) => allow.has(prop) && !INITIAL[prop]?.includes(value) : ([prop]: [string, string]) => !!allow?.has(prop);
    const entries = Object.entries(raw).map(([nodeId, entry]) => [nodeId, entry && allow ? { ...entry, styles: Object.fromEntries(Object.entries(entry.styles as Record<string, string>).filter(keep)) } : entry] as const);
    return bounded(ctx.file, entries, Object.fromEntries, shown => ({ ...Object.fromEntries(shown), truncated: true, next: [{ tool: 'get_computed_styles', args: { fileId: ctx.file, nodeIds: entries.slice(shown.length).map(([nodeId]) => nodeId), ...(a.properties ? { properties: a.properties } : {}), ...(a.all ? { all: true } : {}) } }] }));
  }, targets('nodeIds'));
  add('find_nodes', 'read', 'read', 'Find nodes by text or style.', z.object({
    ...file,
    query: z.string().optional().describe('Substring on name/text/id. To find a colour or CSS value, use filters: [{styleValue}]'),
    type: z.enum(['frame', 'text', 'svg', 'image', 'video']).optional(),
    pageId: id.optional(),
    nodeId: id.optional(),
    textValue: z.string().optional().describe('Match rendered text, e.g. textValue: "Hello*".'),
    filters: z.array(z.object({ styleName: z.string().optional(), styleValue: z.string().optional() })).optional().describe('Array of CSS filters, e.g. [{styleValue: "--primary"}]. Globs allowed.'),
    limit: z.number().int().min(1).max(500).default(50),
    offset: z.number().int().nonnegative().default(0),
  }), async (a, ctx) => {
    const doc = ctx.entry.store.snapshot();
    if (a.nodeId ? !doc.nodes[a.nodeId] : a.pageId && !doc.pages[a.pageId]) throw Error(a.nodeId ? unknownNode(a.nodeId) : `Unknown page: ${a.pageId}`);
    const inside = (node: Node, root: string) => { let current: Node | undefined = node; while (current) { if (current.id === root || current.parent === root) return true; current = doc.nodes[current.parent]; } return false; };
    const needle = a.query?.toLowerCase();
    let found = Object.values(doc.nodes).filter(node => (!a.type || node.type === a.type) && (!needle || [node.name, node.text, node.id].some(value => value?.toLowerCase().includes(needle))) && (a.nodeId ? inside(node, a.nodeId) : !a.pageId || inside(node, a.pageId)));
    if (a.textValue) {
      const values = await ctx.entry.store.run(() => ctx.worker.textValues(found.map(node => node.id)), ctx.signal, () => { void ctx.worker.interrupt?.(); });
      const matchText = glob(a.textValue);
      found = found.filter(node => node.type === 'text' && matchText(values[node.id] ?? ''));
    }
    if (a.filters?.length) {
      const computed = await ctx.entry.store.run(() => ctx.worker.computed(found.map(node => node.id)), ctx.signal, () => { void ctx.worker.interrupt?.(); });
      const compiled = (a.filters as { styleName?: string; styleValue?: string }[]).map(filter => {
        const token = filter.styleValue ? (filter.styleValue.startsWith('--') ? `var(${filter.styleValue})` : filter.styleValue) : undefined;
        return {
          matchName: filter.styleName ? glob(cssName(filter.styleName)) : null,
          matchValue: token !== undefined ? glob(token) : null,
          targetColor: token !== undefined ? color(token) : null,
        };
      });
      found = found.filter(node => compiled.every(({ matchName, matchValue, targetColor }) => {
        const styles = computed[node.id]?.styles ?? {};
        const names = Object.keys(styles).filter(name => !matchName || matchName(name));
        return names.some(name => {
          if (!matchValue) return true;
          const value = styles[name], authored = node.styles.find(([property]) => property === name)?.[1] ?? '';
          return matchValue(value) || matchValue(authored) || targetColor !== null && targetColor === color(value);
        });
      }));
    }
    // A query that looks like a style value never matches name/text/id; say where it belongs.
    if (a.query && !found.length && !a.filters?.length && /^(?:#[\da-f]{3,8}|(?:rgba?|hsla?|var)\(.*\)|-?[\d.]+(?:px|r?em|%|vh|vw|pt))$/i.test(a.query.trim())) return resultFor(ctx.file, { total: 0, nodes: [], truncated: false, hint: `query matches names, text and ids; use filters: [{ styleValue: ${JSON.stringify(a.query.trim())} }] to find a style value` });
    const page = found.slice(a.offset, a.offset + a.limit).map(({ id, name, type, parent }) => ({ id, name: name.slice(0, 1_000), ...(name.length > 1_000 ? { nameCharacters: name.length } : {}), type, parent }));
    const cut = (shown: typeof page) => ({ total: found.length, nodes: shown, truncated: a.offset + shown.length < found.length, ...(a.offset + shown.length < found.length ? { next: [{ tool: 'find_nodes', args: { ...a, fileId: ctx.file, offset: a.offset + shown.length } }] } : {}) });
    return bounded(ctx.file, page, shown => a.offset + shown.length < found.length ? cut(shown) : shown, cut);
  });
  add('get_fill_image', 'read', 'read', 'Read a node image fill as JPEG.', z.object({ ...file, nodeId: id }), async (a, ctx) => {
    const node = assertNode(ctx.entry.store.snapshot(), a.nodeId);
    if (node.type === 'svg') return { text: 'SVG node: use get_jsx to read its vector content.' };
    if (node.type === 'video') return { text: `Video node: ${node.src ?? 'no source'}. Use get_screenshot to see its first frame.` };
    const source = node.type === 'image' ? node.src : [...node.styles].reverse().find(([name, value]) => (name === 'background-image' || name === 'background') && value.includes('assets/'))?.[1].match(/assets\/[^)'"\s]+/)?.[0];
    if (!source) return { text: 'No image fill on this node.' };
    const match = ASSET_PATH.exec(source);
    if (!match) return { text: 'Image fill asset is unavailable.' };
    await deps.assets.resolve(deps.files.path(ctx.file), match[1], match[2]);
    const image = await ctx.entry.store.run(() => ctx.worker.imageJpeg(source), ctx.signal, () => { void ctx.worker.interrupt?.(); });
    return { text: `${ctx.file}: ${source} (${image.width}×${image.height}px original)`, images: [{ data: image.data, mimeType: 'image/jpeg' }] };
  });
  const sheetPick = z.union([z.literal('all'), z.array(z.string().min(1)).min(1).max(12)]);
  const pointerArg = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), down: z.boolean().optional(), clickTime: z.number().min(0).max(3600).optional() });
  add('get_screenshot', 'read', 'check', 'Preview a node, optionally at a board width, state/theme, shader time or pointer. Use states/themes for a contact sheet.', z.object({ ...file, nodeId: id, width: z.number().int().min(280).max(3840).optional(), scale: z.number().positive().max(4).default(1), format: z.enum(['png', 'webp', 'jpg']).default('webp'), maxLongEdge: z.number().int().min(64).max(2400).default(1200), maxAspect: z.number().positive().max(20).optional(), region: rect.optional(), stateNodeId: id.optional(), state: z.string().min(1).optional(), theme: z.string().min(1).optional(), states: sheetPick.optional(), themes: sheetPick.optional(), time: z.number().min(0).max(3600).optional(), pointer: pointerArg.optional() }), async (a, ctx) => {
    const mediaWarning = (ids?: string[]) => ids?.length ? `\nUnavailable media: ${ids.join(', ')}.` : '';
    const target = { ...(a.stateNodeId && {stateNodeId:a.stateNodeId}), ...(a.width && {width:a.width}), ...(a.time !== undefined && { time: a.time }), ...(a.pointer !== undefined && { pointer: a.pointer }) };
    if (a.stateNodeId && !a.state && !a.states) throw Error('Pass state or states with stateNodeId.');
    if (a.states && a.themes) throw Error('Pass either states or themes for a contact sheet, not both.');
    if (a.state && a.states) throw Error('Pass either state or states, not both.');
    if (a.theme && a.themes) throw Error('Pass either theme or themes, not both.');
    if (a.states || a.themes) {
      const { sheet, labels, kind } = await ctx.entry.store.run(async doc => {
        const node = assertNode(doc, a.nodeId);
        let entries: { label: string; state?: string; theme?: string }[];
        let kind: 'states' | 'themes';
        if (a.states) {
          kind = 'states';
          if (a.theme && a.theme !== 'default' && !Object.hasOwn(doc.themes ?? {}, a.theme)) throw Error(`Unknown theme: ${a.theme}`);
          let boundary = a.stateNodeId ? assertNode(doc,a.stateNodeId) : node;
          while (boundary && !isBoundary(doc.nodes, boundary)) boundary = doc.nodes[boundary.parent];
          const main = boundary ? (boundary.component ? boundary : mainOf(doc.nodes, boundary)) : undefined;
          const list = a.states === 'all'
            ? ['default', ...(main ? statesOf(doc.nodes, main.id) : [])].slice(0, 12)
            : [...new Set(a.states as string[])].slice(0, 12);
          entries = list.map(state => ({ label: state, state, ...(a.theme ? { theme: a.theme } : {}) }));
        } else {
          kind = 'themes';
          const available = Object.keys(doc.themes ?? {}).sort();
          const list = a.themes === 'all'
            ? ['default', ...available].slice(0, 12)
            : [...new Set(a.themes as string[])].slice(0, 12);
          for (const t of list) if (t !== 'default' && !Object.hasOwn(doc.themes ?? {}, t)) throw Error(`Unknown theme: ${t}`);
          entries = list.map(theme => ({ label: theme, theme, ...(a.state ? { state: a.state } : {}) }));
        }
        const sheet = await ctx.worker.captureSheet(a.nodeId, a.format, a.scale, entries, { ...target, maxLongEdge: a.maxLongEdge, ...(a.maxAspect ? { maxAspect: a.maxAspect } : {}), ...(a.region ? { region: a.region } : {}) });
        return { sheet, labels: entries.map(entry => entry.label), kind };
      }, ctx.signal, () => { void ctx.worker.interrupt?.(); });
      return { text: `${ctx.file}: ${a.nodeId} ${kind} [${labels.join(', ')}] ${sheet.width}×${sheet.height}px${mediaWarning(sheet.missingMedia)}`, images: [{ data: Buffer.from(sheet.bytes).toString('base64'), mimeType: sheet.mime }] };
    }
    const { box, bytes, mime, fallback, missingMedia, maxAspect } = await ctx.entry.store.run(async doc => {
      assertNode(doc, a.nodeId);
      if (a.theme && a.theme !== 'default' && !Object.hasOwn(doc.themes ?? {}, a.theme)) throw Error(`Unknown theme: ${a.theme}`);
      // A tall board shrunk whole to maxLongEdge is unreadable: show its top at 2:1 and name the slices below.
      const whole = !a.width && !a.region && a.maxAspect === undefined ? await ctx.worker.rect(a.nodeId) : null;
      const maxAspect: number | undefined = whole && whole.height > whole.width * 2 && Math.min(a.scale, a.maxLongEdge / whole.height) < 0.4 ? 2 : a.maxAspect;
      const capture = await ctx.worker.capture(a.nodeId, a.format, a.scale, { ...target, maxLongEdge: a.maxLongEdge, ...(maxAspect !== undefined ? { maxAspect } : {}), region: a.region, ...(a.state ? { state: a.state } : {}), ...(a.theme ? { theme: a.theme } : {}) });
      return { ...capture, maxAspect };
    }, ctx.signal, () => { void ctx.worker.interrupt?.(); });
    if (!box) throw Error('Node has no rendered box');
    const clippedWidth = a.region ? Math.min(box.width, a.region.x + a.region.width) - Math.max(0, a.region.x) : box.width;
    let clippedHeight = a.region ? Math.min(box.height, a.region.y + a.region.height) - Math.max(0, a.region.y) : box.height;
    if (maxAspect) clippedHeight = Math.min(clippedHeight, clippedWidth * maxAspect);
    const ratio = Math.min(a.scale, a.maxLongEdge / Math.max(clippedWidth, clippedHeight));
    const width = Math.round(clippedWidth * ratio);
    const height = Math.round(clippedHeight * ratio);
    const scaleWarning = ratio < 0.4 ? ` (downscaled to ${Math.round(ratio * 100)}%; pass region or screenshot individual section IDs for detail)` : '';
    const warning = fallback ? `\nShaders drawn as a flat gradient in this screenshot (WebGL unavailable or shader failed): ${fallback.join(', ')}. The editor may look different.` : '';
    let rest = '';
    if (maxAspect && !a.maxAspect && clippedHeight < box.height) {
      const slices: { tool: string; args: Record<string, unknown> }[] = [];
      const settings = { ...target, ...(a.state && { state: a.state }), ...(a.theme && { theme: a.theme }), ...(a.format !== 'webp' && { format: a.format }), ...(a.scale !== 1 && { scale: a.scale }), ...(a.maxLongEdge !== 1200 && { maxLongEdge: a.maxLongEdge }) };
      for (let y = clippedHeight; y < box.height && slices.length < 3; y += clippedHeight) slices.push({ tool: 'get_screenshot', args: { fileId: ctx.file, nodeId: a.nodeId, ...settings, region: { x: 0, y, width: box.width, height: Math.min(clippedHeight, box.height - y) } } });
      rest = ` (top ${Math.round(clippedHeight)} of ${Math.round(box.height)}px; next shows the rest)\n${text({ next: slices })}`;
    }
    return { text: `${ctx.file}: ${a.nodeId} ${width}×${height}px${scaleWarning}${rest}${warning}${mediaWarning(missingMedia)}`, images: [{ data: Buffer.from(bytes).toString('base64'), mimeType: mime }] };
  }, targets('nodeId'));
  async function sanitized(doc: Doc, rootId: string, worker: Context['worker']) {
    const kids = byParent(doc);
    const items: { id: string; text?: string; svg?: string }[] = [];
    const walk = (nodeId: string) => {
      const node = doc.nodes[nodeId];
      if (!node) return;
      if (node.type === 'text') items.push({ id: nodeId, text: node.text ?? '' });
      else if (node.type === 'svg') items.push({ id: nodeId, svg: node.svg ?? '' });
      for (const child of kids.get(nodeId) ?? []) walk(child.id);
    };
    walk(rootId);
    if (!items.length) return Object.create(null) as Record<string, { text?: string; svg?: string }>;
    if (typeof worker.sanitizeMarkupBatch === 'function') return worker.sanitizeMarkupBatch(items);
    const markup: Record<string, { text?: string; svg?: string }> = Object.create(null);
    for (const item of items) markup[item.id] = await worker.sanitizeMarkup(item.text !== undefined ? { text: item.text } : { svg: item.svg });
    return markup;
  }
  add('get_jsx', 'read', 'read', 'Copy node JSX.', z.object({ ...file, nodeId: id, format: z.enum(['inline-styles', 'tailwind']).default('inline-styles'), includeNodeIds: z.boolean().default(true), includeRootPositioning: z.boolean().default(false), resetStyles: z.boolean().default(false), includeTokens: z.boolean().default(false), offset: z.number().int().nonnegative().optional(), characterOffset: z.number().int().nonnegative().optional() }), async (a, ctx) => ctx.entry.store.run(async doc => {
    const root = assertNode(doc, a.nodeId);
    const markup = await sanitized(doc, a.nodeId, ctx.worker);
    const kids = byParent(doc), list = (nodeId: string) => kids.get(nodeId) ?? [], count = subtreeCount(kids);
    const top = a.offset === undefined ? [root] : list(root.id).slice(a.offset);
    const base = { includeNodeIds: a.includeNodeIds, includeRootPositioning: a.includeRootPositioning, includeTokens: a.includeTokens, resetStyles: a.resetStyles, format: a.format, offset: a.offset };
    const show = (jsx: string, skip: (nodeId: string) => boolean, extra: object = {}) => {
      const notes: { id: string; name: string; note: string }[] = [];
      const collect = (node: Node) => { if (skip(node.id)) return; if (node.note) notes.push({ id: node.id, name: node.name, note: node.note }); list(node.id).forEach(collect); };
      top.forEach(collect);
      const trailer = { ...(notes.length ? { notes } : {}), ...extra };
      return `${ctx.file}\n${jsx}${Object.keys(trailer).length ? `\n\n${text(trailer)}` : ''}`;
    };
    // Every layer in the returned JSX counts as read, so a replace built from it is not refused as unseen.
    const saw = (hidden: Set<string>) => { const visit = (node: Node) => { if (hidden.has(node.id)) return; ctx.saw(node.id); list(node.id).forEach(visit); }; top.forEach(visit); };
    let cut = new Set<string>();
    const sizes = new Map<string, number>();
    const whole = show(getJsx(doc, a.nodeId, markup, { ...base, sizes }), () => false);
    const chunk = (start: number) => {
      const render = (length: number) => {
        const end = start + length;
        return resultFor(ctx.file, { format: 'text-chunk', text: whole.slice(start, end), characterOffset: start, total: whole.length, ...(end < whole.length ? { next: [{ tool: 'get_jsx', args: { fileId: ctx.file, nodeId: a.nodeId, format: a.format, includeNodeIds: a.includeNodeIds, includeRootPositioning: a.includeRootPositioning, ...(a.resetStyles ? { resetStyles: true } : {}), ...(a.includeTokens ? { includeTokens: true } : {}), ...(a.offset === undefined ? {} : { offset: a.offset }), characterOffset: end } }] } : {}), assembly: 'Concatenate text values in characterOffset order to reconstruct the complete get_jsx result; individual chunks are not valid JSX.' });
      };
      let low = 0, high = whole.length - start;
      while (low < high) { const mid = (low + high + 1) >> 1; if (render(mid).text.length <= READ_BUDGET) low = mid; else high = mid - 1; }
      if (!low && start < whole.length) throw Error('get_jsx chunk metadata exceeds read budget');
      return render(low);
    };
    if (a.characterOffset !== undefined) return chunk(Math.min(a.characterOffset, whole.length));
    if (whole.length <= READ_BUDGET) { saw(cut); return { text: whole }; }
    // Too big: whole child subtrees become placeholders, largest first; if that is not enough, each parent also keeps only its first `cap` children.
    const order = new Map<string, number>(); const number = (node: Node) => { order.set(node.id, order.size); list(node.id).forEach(number); }; top.forEach(number);
    const candidates = [...sizes].filter(([nodeId, size]) => nodeId !== root.id && size > 300 && !(size > READ_BUDGET && list(nodeId).length)).sort((x, y) => y[1] - x[1] || order.get(y[0])! - order.get(x[0])!).map(([nodeId]) => nodeId);
    const quote = (node: Node) => JSON.stringify(node.name).replace(/\*\//g, '* /');
    const options = { ...(a.format !== 'inline-styles' ? { format: a.format } : {}), ...(a.includeNodeIds ? {} : { includeNodeIds: false }), ...(a.resetStyles ? { resetStyles: true } : {}) };
    const attempt = (omitted: Set<string>, cap: number) => {
      const truncated: string[] = [], next: { tool: string; args: Record<string, unknown> }[] = [], hidden = cut = new Set<string>();
      const place = (parent: Node, items: Node[], from: number) => {
        const out: (Node | string)[] = items.slice(0, cap).map(child => {
          if (!omitted.has(child.id)) return child;
          const args = { fileId: ctx.file, nodeId: child.id, includeRootPositioning: true, ...options };
          truncated.push(child.id); next.push({ tool: 'get_jsx', args }); hidden.add(child.id);
          return `{/* ${child.id} ${quote(child)}: ${count(child.id)} nodes not shown. get_jsx ${JSON.stringify(args)} */}`;
        });
        if (items.length > cap) {
          const args = { fileId: ctx.file, nodeId: parent.id, offset: from + cap, ...options };
          truncated.push(parent.id); next.push({ tool: 'get_jsx', args }); items.slice(cap).forEach(child => hidden.add(child.id));
          out.push(`{/* ${items.length - cap} more children of ${parent.id} ${quote(parent)} (${items.slice(cap).reduce((sum, child) => sum + count(child.id), 0)} nodes) not shown. get_jsx ${JSON.stringify(args)} */}`);
        }
        return out;
      };
      const jsx = getJsx(doc, a.nodeId, markup, { ...base, place });
      return show(jsx, nodeId => hidden.has(nodeId), { truncated, next });
    };
    const omit = (k: number) => {
      const set = new Set<string>();
      for (const nodeId of candidates.slice(0, k)) { let parent = doc.nodes[nodeId].parent, inside = false; while (doc.nodes[parent] && !inside) { inside = set.has(parent); parent = doc.nodes[parent].parent; } if (!inside) set.add(nodeId); }
      return set;
    };
    const fits = (out: string) => out.length <= READ_BUDGET;
    let low = 1, high = candidates.length;
    if (candidates.length && fits(attempt(omit(high), Infinity))) {
      while (low < high) { const mid = (low + high) >> 1; if (fits(attempt(omit(mid), Infinity))) high = mid; else low = mid + 1; }
      const text = attempt(omit(low), Infinity);
      saw(cut);
      return { text };
    }
    const all = omit(candidates.length);
    const paged = attempt(all, fitCount(Math.max(1, ...[...kids.values()].map(items => items.length)), cap => attempt(all, cap)));
    if (paged.length > READ_BUDGET) return chunk(0);
    saw(cut);
    return { text: paged };
  }, ctx.signal, () => { void ctx.worker.interrupt?.(); }), targets('nodeId'));

  const pageOf = (doc: Doc, fileName: string, pageId?: string, sessionId?: string) => {
    const focused = deps.focus.pageFor(fileName, sessionId);
    const page = pageId ?? (focused && !doc.pages[focused]?.archive ? focused : firstPage(doc)?.id ?? '');
    if (!doc.pages[page]) throw Error(`Unknown page: ${page}`);
    if (doc.pages[page].archive) throw Error('The Archive page only holds superseded boards. Restore a board first with move_nodes to a normal page, or pass a normal pageId.');
    return page;
  };
  // No position given: right of the page's last visual row, wrapping before rows run too wide.
  async function boardLayoutRects(doc: Doc, page: string, worker: Context['worker']): Promise<LayoutRect[]> {
    const boards = Object.values(doc.nodes).filter(node => node.parent === page);
    if (!boards.length) return [];
    const needsMeasure = boards.some(node => authoredPx(node.styles, 'width') === null || authoredPx(node.styles, 'height') === null);
    const measured = needsMeasure ? await worker.measure(boards.map(node => node.id)).catch(() => ({} as Record<string, { width?: number; height?: number } | null>)) : {};
    return boards.map(node => ({
      x: authoredPx(node.styles, 'left') ?? 0,
      y: authoredPx(node.styles, 'top') ?? 0,
      width: authoredPx(node.styles, 'width') ?? (measured[node.id] as { width?: number } | undefined)?.width ?? FALLBACK_BOARD_WIDTH,
      height: authoredPx(node.styles, 'height') ?? (measured[node.id] as { height?: number } | undefined)?.height ?? FALLBACK_BOARD_HEIGHT,
    }));
  }
  const nextBoardPosition = async (doc: Doc, page: string, worker: Context['worker'], size?: { width?: number; height?: number }) =>
    placeNextBoard(await boardLayoutRects(doc, page, worker), size);
  const fitAxes = z.enum(['height', 'width', 'both']);
  const fitStyles = (axes: 'height' | 'width' | 'both', size: { width: number; height: number }, node?: Node): [string, string][] => {
    const keepFluidHeight = node?.styles.some(([k, v]) => k === 'height' && v.trim() === 'fit-content') ?? false;
    return [
      ...(axes === 'width' || axes === 'both' ? [['width', `${size.width}px`] as [string, string]] : []),
      ...((axes === 'height' || axes === 'both') && !keepFluidHeight ? [['height', `${size.height}px`] as [string, string]] : []),
    ];
  };
  add('create_artboard', 'write', 'write', 'Create an artboard on a page.', z.object({ ...file, layoutSet: z.uuid().optional().describe('Only for requested layout alternatives. Share a fresh UUID across this batch.'), pageId: id.optional(), name: z.string().min(1).default('Artboard'), styles: z.object({ width: z.string(), height: z.string() }).catchall(z.union([z.string(), z.number()])), x: z.number().finite().optional(), y: z.number().finite().optional(), theme: z.string().min(1).optional() }), async (a, ctx) => {
    if (a.theme && !themeName(a.theme)) throw Error(`Invalid theme: ${a.theme}`);
    let measured: Record<string, unknown> = {};
    const commit = await ctx.commit(async doc => {
      const parent = pageOf(doc, ctx.file, a.pageId, ctx.sessionId);
      const styles = Object.fromEntries(Object.entries(a.styles).map(([name, value]) => [cssName(name), String(value)]));
      const { x, y } = a.x === undefined && a.y === undefined
        ? await nextBoardPosition(doc, parent, ctx.worker, {
            width: authoredPx(Object.entries(styles), 'width') ?? FALLBACK_BOARD_WIDTH,
            height: authoredPx(Object.entries(styles), 'height') ?? FALLBACK_BOARD_HEIGHT,
          })
        : { x: a.x ?? 0, y: a.y ?? 0 };
      return { name: 'insertNodes', args: { parent, nodes: [{ type: 'frame', name: a.name, ...(a.layoutSet ? { layoutSet: a.layoutSet } : {}), ...(a.theme ? { theme: a.theme } : {}), styles: Object.entries({ position: 'absolute', left: `${x}px`, top: `${y}px`, ...('background' in styles || 'background-color' in styles ? {} : { 'background-color': BOARD_BACKGROUND }), ...styles }) }] } };
    }, async (_next, result) => { measured = await ctx.worker.measure(result.created); }, { clonePlan: false });
    return resultFor(ctx.file, { created: commit.created.map(id => ({ id, name: a.name, type: 'frame', ...(a.theme ? { theme: a.theme } : {}), w: (measured[id] as { width?: number } | undefined)?.width, h: (measured[id] as { height?: number } | undefined)?.height })), warnings: [], rev: commit.rev });
  });

  add('write_html', 'write', 'write', 'Write HTML. replace changes frame children unless the root id matches the frame. fitToContent resizes the frame.', z.object({ ...file, ...expectedRev, targetNodeId: id, html: z.string().min(1).max(5_000_000), mode: z.enum(['insert-children', 'replace']).default('insert-children'), fitToContent: fitAxes.optional() }), async (a, ctx) => {
    const snapshot = ctx.entry.store.snapshot();
    if (a.expectedRev !== undefined && ctx.entry.store.rev !== a.expectedRev) throw Error(`Document revision conflict: expected rev ${a.expectedRev}, current rev is ${ctx.entry.store.rev}. Re-read before retrying.`);
    if (!snapshot.nodes[a.targetNodeId] && !snapshot.pages[a.targetNodeId]) throw Error(unknownNode(a.targetNodeId));
    // Run HTML normalization and external image fetches before acquiring the per-document write queue.
    const { nodes, ignoredStyles, warnings: importWarnings } = await importHtml(snapshot, a.html, { parent: a.targetNodeId, mode: a.mode }, { normalize: ctx.worker.normalize, assets: deps.assets, fileDir: deps.files.path(ctx.file), signal: ctx.signal });
    // Pre-compile any shaders present in the imported HTML in headless WebGL2 before committing.
    const importedShaders: Shader[] = [];
    const collectShaders = (list: NewNode[]) => {
      for (const n of list) {
        if (n.shader) importedShaders.push(n.shader);
        if (n.children?.length) collectShaders(n.children);
      }
    };
    collectShaders(nodes);
    if (importedShaders.length && typeof ctx.worker.compileShaders === 'function') {
      const issues = await ctx.entry.store.run(() => ctx.worker.compileShaders(importedShaders), ctx.signal, () => { void ctx.worker.interrupt?.(); });
      if (issues.length) {
        const detail = issues.flatMap(issue => issue.errors.map(err => `shader[${issue.index}] layer ${err.layer} pass ${err.pass}: ${err.message}`)).join('\n');
        throw Error(`GLSL compile failed; document unchanged:\n${detail}`);
      }
    }
    const warnings = [...importWarnings];
    let boxes: Record<string, unknown> = {};
    let createdNodes: Node[] = [];
    let touchedIds: string[] = [];
    let replaced: 'node' | 'children' | undefined;
    let fitted: { id: string; width: number; height: number } | undefined;
    let commit = await ctx.commit(async doc => {
      if (!doc.nodes[a.targetNodeId] && !doc.pages[a.targetNodeId]) throw Error(unknownNode(a.targetNodeId));
      if (a.mode === 'replace') {
        replaced = doc.nodes[a.targetNodeId]?.type !== 'frame' || nodes[0]?.id === a.targetNodeId ? 'node' : 'children';
        return { name: 'replaceNodes', args: { target: a.targetNodeId, nodes } };
      }
      return { name: 'insertNodes', args: { parent: a.targetNodeId, nodes } };
    }, async (next, result) => {
      createdNodes = result.created.map(id => next.nodes[id]);
      touchedIds = Object.keys(result.touched);
      boxes = await ctx.worker.measure(result.created);
      if (!a.fitToContent) {
        const checked = await ctx.worker.check(a.targetNodeId, touchedIds);
        warnings.push(...issueWarnings(checked.issues));
      }
    }, { clonePlan: false, expectedRev: a.expectedRev });
    if (a.fitToContent) {
      const current = ctx.entry.store.snapshot();
      const targetFrame = current.nodes[a.targetNodeId]?.type === 'frame' ? current.nodes[a.targetNodeId] : undefined;
      // The write already landed: a failed or cancelled fit becomes a warning, not an error that hides it.
      if (targetFrame) try {
        const size = await ctx.entry.store.run(() => ctx.worker.measureContent(targetFrame.id, a.fitToContent), ctx.signal, () => { void ctx.worker.interrupt?.(); });
        if (size) {
          const set = fitStyles(a.fitToContent, size, targetFrame);
          if (set.length) commit = await ctx.commit(parseOperation('setStyles', { ids: [targetFrame.id], set }, ctx.actor), undefined, a.expectedRev === undefined ? undefined : { expectedRev: commit.rev });
          fitted = { id: targetFrame.id, ...size };
        }
      } catch (error) { warnings.push(`fitToContent skipped: ${(error as Error).message}`); }
      const checked = await ctx.entry.store.run(() => ctx.worker.check(a.targetNodeId, touchedIds), ctx.signal, () => { void ctx.worker.interrupt?.(); });
      warnings.push(...issueWarnings(checked.issues));
    }
    // A board is hundreds of unnamed layers; echo the top-level ones and those the agent named, count the rest.
    const made = new Set(createdNodes.map(node => node.id)), named = new Set([...a.html.matchAll(/(?:layer-name|data-name)=(["'])(.*?)\1/g)].map(match => match[2]));
    const created = createdNodes.filter(node => !made.has(node.parent) || named.has(node.name)).map(node => ({ id: node.id, name: node.name, type: node.type, w: (boxes[node.id] as { width?: number } | undefined)?.width, h: (boxes[node.id] as { height?: number } | undefined)?.height }));
    const scope = a.mode === 'replace' ? createdNodes[0]?.parent ?? a.targetNodeId : a.targetNodeId;
    const summaryWarnings = warnings.length > 10 ? [...warnings.slice(0, 8), `${warnings.length - 8} more warnings; run check_design on the target to see them all.`] : warnings;
    const info = { createdTotal: createdNodes.length, ignoredStyles, warnings: summaryWarnings, replaced, fitted, rev: commit.rev };
    return bounded(ctx.file, created, all => ({ created: all, ...info }), shown => ({ created: shown, ...info, truncated: true, next: [{ tool: 'get_tree_summary', args: { fileId: ctx.file, ...(ctx.entry.store.snapshot().pages[scope] ? { pageId: scope } : { nodeId: scope }), depth: 10 } }] }));
  }, targets('targetNodeId'));
  add('snapshot_url', 'write', 'write', 'Import a live web page as one new artboard, or pass mode: "digest" to extract its rendered design tokens, type, palette, motion and hover diffs without editing the canvas.', z.object({ ...file, url: z.string().max(2048), width: z.number().int().min(320).max(3840).optional(), pageId: id.optional(), mode: z.enum(['board', 'digest']).optional() }), async (a, ctx) => {
    const shot = await deps.workers.snapshot(a.url, a.width ?? 1440); // snapshotPage checks the scheme
    if (Buffer.byteLength(shot.html) > 5_000_000) throw Error('HTML exceeds 5 MB');
    const snapshot = ctx.entry.store.snapshot();
    const initialPage = pageOf(snapshot, ctx.file, a.pageId, ctx.sessionId);
    const { nodes, warnings: importWarnings } = await importHtml(snapshot, shot.html, { parent: initialPage, mode: 'insert-children' }, { normalize: ctx.worker.normalize, assets: deps.assets, fileDir: deps.files.path(ctx.file), signal: ctx.signal, lenient: true, localOrigin: localOrigin(new URL(a.url)) });
    const warnings = [...shot.warnings, ...importWarnings];
    let created: Node | undefined;
    await ctx.commit(async doc => {
      const page = doc.pages[initialPage] ? initialPage : pageOf(doc, ctx.file, a.pageId, ctx.sessionId);
      const { x, y } = await nextBoardPosition(doc, page, ctx.worker, { width: shot.width, height: shot.height });
      return { name: 'insertNodes', args: { parent: page, nodes: [{ ...nodes[0], styles: [...nodes[0].styles, ['left', `${x}px`], ['top', `${y}px`]] }] } };
    }, async (next, result) => { created = next.nodes[result.created[0]]; }, { clonePlan: false });
    return resultFor(ctx.file, { created: created ? [{ id: created.id, name: created.name, type: created.type, w: shot.width, h: shot.height }] : [], warnings });
  });

  add('update_styles', 'write', 'write', 'Set CSS on nodes; state applies to a component state on its main; fitToContent snaps frame size; theme sets/clears a frame token theme.', z.object({ ...file, ...expectedRev, updates: z.array(z.object({ nodeIds: ids, styles: styleRecord.optional(), remove: z.array(z.string()).optional(), state: z.string().optional(), fitToContent: fitAxes.optional(), theme: z.string().nullable().optional() })) }), async (a, ctx) => {
    if (!a.updates.length) {
      if (a.expectedRev !== undefined && ctx.entry.store.rev !== a.expectedRev) throw Error(`Document revision conflict: expected rev ${a.expectedRev}, current rev is ${ctx.entry.store.rev}. Re-read before retrying.`);
      return resultFor(ctx.file, { updated: [], rev: ctx.entry.store.rev });
    }
    const fileDir = deps.files.path(ctx.file);
    const items = a.updates as { nodeIds: string[]; styles?: Record<string, string | number>; remove?: string[]; state?: string; fitToContent?: 'height' | 'width' | 'both'; theme?: string | null }[];
    const operations: Operation[] = [];
    for (const item of items) {
      if (!item.styles && !item.remove?.length && !item.fitToContent && item.theme === undefined) throw Error('Each update requires at least one of styles, remove, fitToContent, or theme.');
      if (item.styles || item.remove?.length) {
        const set = item.styles ? await Promise.all(Object.entries(item.styles).map(async ([name, value]): Promise<[string, string]> => {
          const prop = cssName(name), raw = String(value);
          return [prop, ['background-image', 'background', 'mask-image', 'mask'].includes(prop) ? await ingestStyleUrls(raw, url => deps.assets.ingest(url, fileDir, ctx.signal)) : raw];
        })) : undefined;
        operations.push(parseOperation('setStyles', { ids: item.nodeIds, ...(set ? { set } : {}), ...(item.remove ? { remove: item.remove.map(cssName) } : {}), ...(item.state ? { state: item.state } : {}) }, ctx.actor));
      }
      if (item.theme !== undefined) {
        operations.push(parseOperation('setTheme', { ids: item.nodeIds, theme: item.theme === 'default' ? null : item.theme }, ctx.actor));
      }
    }
    const fitItems = items.filter((item): item is typeof item & { fitToContent: 'height' | 'width' | 'both' } => Boolean(item.fitToContent));
    const current = ctx.entry.store.snapshot();
    for (const item of fitItems) for (const nodeId of item.nodeIds) if (assertNode(current, nodeId).type !== 'frame') throw Error(`fitToContent requires a frame node: ${nodeId}`);
    // A component state delta does not render on the canvas as it stands, so only plain style edits are checked.
    const styled = items.filter(item => !item.state && (item.styles || item.remove?.length)).flatMap(item => item.nodeIds);
    const warnings: string[] = [];
    let rev = ctx.entry.store.rev;
    if (operations.length) {
      rev = (await ctx.commit({ name: 'batch', args: { operations } }, async next => { warnings.push(...await touchedWarnings(ctx.worker, next, styled)); }, { expectedRev: a.expectedRev })).rev;
    } else if (a.expectedRev !== undefined && rev !== a.expectedRev) {
      throw Error(`Document revision conflict: expected rev ${a.expectedRev}, current rev is ${rev}. Re-read before retrying.`);
    }
    let fitted: Record<string, { width: number; height: number }> = {};
    // When a style edit already landed, a failed or cancelled fit becomes a warning instead of hiding it.
    if (fitItems.length) try {
      const sizes: Record<string, { width: number; height: number }> = {};
      const fitOps: Operation[] = [];
      for (const item of fitItems) {
        for (const nodeId of item.nodeIds) {
          const size = await ctx.entry.store.run(async doc => {
            const node = assertNode(doc, nodeId);
            if (node.type !== 'frame') throw Error(`fitToContent requires a frame node: ${nodeId}`);
            return ctx.worker.measureContent(nodeId, item.fitToContent);
          }, ctx.signal, () => { void ctx.worker.interrupt?.(); });
          if (size) {
            sizes[nodeId] = size;
            const set = fitStyles(item.fitToContent, size, ctx.entry.store.snapshot().nodes[nodeId]);
            if (set.length) fitOps.push(parseOperation('setStyles', { ids: [nodeId], set }, ctx.actor));
          }
        }
      }
      const fitExpectedRev = operations.length ? (a.expectedRev !== undefined ? rev : undefined) : a.expectedRev;
      if (fitOps.length) rev = (await ctx.commit({ name: 'batch', args: { operations: fitOps } }, undefined, fitExpectedRev === undefined ? undefined : { expectedRev: fitExpectedRev })).rev;
      fitted = sizes;
    } catch (error) {
      if (!operations.length && error instanceof Error && /^(Write conflict|Stale write|Document revision conflict)/.test(error.message)) throw error;
      warnings.push(`fitToContent skipped: ${(error as Error).message}`);
    }
    // Root layout on a main never reaches its instances; say so instead of leaving it to look like failed propagation.
    const after = ctx.entry.store.snapshot();
    const spacing = new Set<string>();
    const notes = items.filter(item => !item.state).flatMap(item => item.nodeIds.flatMap(nodeId => {
      const properties = [...Object.keys(item.styles ?? {}), ...item.remove ?? []].map(cssName);
      if (properties.some(prop => /^(?:padding|margin)(?:-|$)|^(?:row-|column-)?gap$/.test(prop))) {
        spacing.add(nodeId);
        const parent = after.nodes[nodeId]?.parent;
        if (parent && after.nodes[parent]) spacing.add(parent);
      }
      const local = properties.filter(prop => ROOT_LOCAL.has(prop));
      const roots = after.nodes[nodeId]?.component && local.length ? Object.values(after.nodes).filter(node => node.source === nodeId).map(node => node.id) : [];
      return roots.length ? [`${local.join(', ')} on component ${nodeId} is root layout and stays local: its ${roots.length} instance root${roots.length === 1 ? '' : 's'} (${roots.slice(0, 8).join(', ')}) keep their own values by design. Set them on the instance roots to match.`] : [];
    }));
    for (const nodeId of spacing) {
      const styles = new Map(after.nodes[nodeId]?.styles);
      const distribution = styles.get('justify-content');
      if (/^(inline-)?(flex|grid)$/.test(styles.get('display') ?? '') && distribution && /^space-(between|around|evenly)$/.test(distribution)) {
        notes.push(`${nodeId} uses ${distribution}. Check the visible gap between layers with get_computed_styles (box). It can change by less than the CSS spacing edit.`);
      }
    }
    return resultFor(ctx.file, { updated: [...new Set(items.flatMap(item => item.nodeIds))], ...(Object.keys(fitted).length ? { fitted } : {}), ...(warnings.length ? { warnings } : {}), ...(notes.length ? { notes } : {}), rev });
  }, updateTargets);
  add('set_text_content', 'write', 'write', 'Set literal text or safe inline HTML.', z.object({ ...file, ...expectedRev, updates: z.array(z.object({ nodeId: id, html: z.string().max(1_000_000).optional(), text: z.string().max(1_000_000).optional() })) }), async (a, ctx) => {
    if (!a.updates.length) {
      if (a.expectedRev !== undefined && ctx.entry.store.rev !== a.expectedRev) throw Error(`Document revision conflict: expected rev ${a.expectedRev}, current rev is ${ctx.entry.store.rev}. Re-read before retrying.`);
      return resultFor(ctx.file, { updated: [], rev: ctx.entry.store.rev });
    }
    const warnings: string[] = [];
    const commit = await ctx.commit(async doc => {
      const items: { nodeId: string; html: string; target: { parent: string; mode: 'insert-children' } }[] = a.updates.map((item: { nodeId: string; html?: string; text?: string }) => {
        if ((item.text === undefined) === (item.html === undefined)) throw Error('Provide exactly one of text or html per update.');
        const html = item.html ?? item.text!.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        const node = assertNode(doc, item.nodeId);
        if (node.type !== 'text') throw Error(`Not a text node: ${item.nodeId}. Find a child text ID with get_children or get_tree_summary, or use write_html with mode: "replace".`);
        return { nodeId: item.nodeId, html: `<div>${html}</div>`, target: { parent: node.parent, mode: 'insert-children' as const } };
      });
      const normalized = typeof ctx.worker.normalizeBatch === 'function'
        ? await ctx.worker.normalizeBatch(items.map(({ html, target }) => ({ html, target })))
        : await Promise.all(items.map(({ html, target }) => ctx.worker.normalize(html, target)));
      const ops = items.map((item, index) => parseOperation('setText', { id: item.nodeId, text: normalized[index].nodes.find((node: NewNode) => node.type === 'text')?.text ?? '' }, ctx.actor));
      return { name: 'batch', args: { operations: ops } };
    }, async next => { warnings.push(...await touchedWarnings(ctx.worker, next, a.updates.map((item: { nodeId: string }) => item.nodeId))); }, { clonePlan: false, expectedRev: a.expectedRev });
    return resultFor(ctx.file, { updated: a.updates.map((item: { nodeId: string }) => item.nodeId), ...(warnings.length ? { warnings } : {}), rev: commit.rev });
  }, updateTargets);
  add('set_image', 'write', 'write', 'Replace image src/alt or video src in place.', z.object({ ...file, ...expectedRev, updates: z.array(z.object({ nodeId: id, src: z.string().min(1).max(14_000_000), alt: z.string().max(10_000).optional() })) }), async (a, ctx) => {
    if (!a.updates.length) {
      if (a.expectedRev !== undefined && ctx.entry.store.rev !== a.expectedRev) throw Error(`Document revision conflict: expected rev ${a.expectedRev}, current rev is ${ctx.entry.store.rev}. Re-read before retrying.`);
      return resultFor(ctx.file, { updated: [], rev: ctx.entry.store.rev });
    }
    const fileDir = deps.files.path(ctx.file);
    const snapshot = ctx.entry.store.snapshot();
    if (a.expectedRev !== undefined && ctx.entry.store.rev !== a.expectedRev) throw Error(`Document revision conflict: expected rev ${a.expectedRev}, current rev is ${ctx.entry.store.rev}. Re-read before retrying.`);
    const expectedTypes = new Map<string, 'image' | 'video'>();
    for (const item of a.updates as { nodeId: string; alt?: string }[]) {
      const node = assertNode(snapshot, item.nodeId);
      if (node.type !== 'image' && node.type !== 'video') throw Error(`Not an image or video node: ${item.nodeId}`);
      if (node.type === 'video' && item.alt !== undefined) throw Error(`Video nodes do not accept alt text: ${item.nodeId}`);
      expectedTypes.set(item.nodeId, node.type);
    }
    const updates = await Promise.all(a.updates.map(async (item: { nodeId: string; src: string; alt?: string }) => {
      const expected = expectedTypes.get(item.nodeId)!;
      let src = item.src;
      let mime: string;
      if (src.startsWith('assets/')) {
        const match = MEDIA_ASSET_PATH.exec(src);
        if (!match) throw Error(`Invalid asset reference "${item.src}"; assets/ paths are reserved for content-hashed bundle assets (assets/<sha256>.<ext>). Pass a file path inside the chort workspace, a data:image/... URL, or a public https:// URL.`);
        mime = (await deps.assets.resolve(fileDir, match[1], match[2])).mime;
      } else {
        const ingested = await deps.assets.ingest(src, fileDir, ctx.signal);
        src = ingested.url;
        mime = ingested.mime;
        if (expected === 'image' ? !mime.startsWith('image/') : !mime.startsWith('video/')) {
          if (ingested.created && deps.assets.canDelete(ingested.path, ingested.claim)) await rm(ingested.path, { force: true }).catch(() => {});
          throw Error(`${expected === 'image' ? 'Image' : 'Video'} node ${item.nodeId} requires ${expected === 'image' ? 'an image' : 'a video'} source, got ${mime}`);
        }
      }
      if (expected === 'image' ? !mime.startsWith('image/') : !mime.startsWith('video/')) {
        throw Error(`${expected === 'image' ? 'Image' : 'Video'} node ${item.nodeId} requires ${expected === 'image' ? 'an image' : 'a video'} source, got ${mime}`);
      }
      return { id: item.nodeId, src, ...(item.alt === undefined ? {} : { alt: item.alt }) };
    }));
    const commit = await ctx.commit(async doc => {
      for (const item of updates) {
        const node = assertNode(doc, item.id);
        const expected = expectedTypes.get(item.id)!;
        if (node.type !== expected) throw Error(`Not ${expected === 'image' ? 'an image' : 'a video'} node: ${item.id}`);
      }
      return parseOperation('setImage', { updates }, ctx.actor);
    }, undefined, { clonePlan: false, expectedRev: a.expectedRev });
    return resultFor(ctx.file, { updated: a.updates.map((item: { nodeId: string }) => item.nodeId), rev: commit.rev });
  }, updateTargets);
  add('sync_screens', 'write', 'write', 'Upsert screen artboards in place by stable key, keeping positions and comment pins.', z.object({
    ...file,
    ...expectedRev,
    page: z.string().trim().min(1).max(120).optional(),
    prune: z.boolean().optional(),
    screens: z.array(z.object({
      key: screenKeySchema,
      name: z.string().trim().min(1).max(200),
      src: z.string().min(1).max(14_000_000),
      width: z.number().finite().positive().max(16_000).optional(),
      height: z.number().finite().positive().max(16_000).optional(),
      scale: z.number().finite().positive().max(4).optional(),
      note: z.string().max(NOTE_MAX).optional(),
      alt: z.string().max(1_000).optional(),
    })).max(256),
  }), async (a, ctx) => {
    const fileDir = deps.files.path(ctx.file);
    if (a.expectedRev !== undefined && ctx.entry.store.rev !== a.expectedRev) {
      throw Error(`Document revision conflict: expected rev ${a.expectedRev}, current rev is ${ctx.entry.store.rev}. Re-read before retrying.`);
    }
    const seenKeys = new Set<string>();
    for (const item of a.screens as Array<{ key: string; src: string }>) {
      if (seenKeys.has(item.key)) throw Error(`Duplicate screen key: ${item.key}`);
      seenKeys.add(item.key);
      if (item.src.startsWith('assets/') && !MEDIA_ASSET_PATH.test(item.src)) {
        throw Error(`Invalid asset reference "${item.src}"; pass assets/<sha256>.<ext>, a workspace file path, data:image/... URL, or public https:// URL.`);
      }
    }
    const INGEST_CONCURRENCY = 8;
    type ScreenInput = { key: string; name: string; src: string; width?: number; height?: number; scale?: number; note?: string; alt?: string };
    const screensList = a.screens as ScreenInput[];
    const prepared = new Array<SyncedScreen>(screensList.length);
    const createdAssets = new Map<string, { path: string; claim?: number }>();
    const ingestBySrc = new Map<string, Promise<Awaited<ReturnType<typeof deps.assets.ingest>>>>();
    const cleanupCreatedAssets = async () => {
      if (!createdAssets.size) return;
      await ctx.entry.store.exclusive(async () => {
        const serialized = JSON.stringify(ctx.entry.store.snapshot());
        await Promise.all([...createdAssets.entries()].map(([url, info]) => {
          if (deps.assets.canDelete?.(info.path, info.claim) === false || serialized.includes(url)) return;
          return rm(info.path, { force: true }).catch(err => {
            console.warn(`chort sync_screens: failed to clean up orphan asset ${info.path}:`, err);
          });
        }));
      }).catch(err => {
        console.warn('chort sync_screens: failed to run orphan asset cleanup:', err);
      });
    };
    const prepareOne = async (index: number) => {
      const item = screensList[index];
      let src = item.src, assetPath: string, mime: string;
      if (src.startsWith('assets/')) {
        const match = MEDIA_ASSET_PATH.exec(src);
        if (!match) throw Error(`Invalid asset reference "${item.src}"; pass assets/<sha256>.<ext>, a workspace file path, data:image/... URL, or public https:// URL.`);
        const resolved = await deps.assets.resolve(fileDir, match[1], match[2]);
        assetPath = resolved.path; mime = resolved.mime;
      } else {
        let pending = ingestBySrc.get(src);
        if (!pending) {
          pending = deps.assets.ingest(src, fileDir, ctx.signal).then(res => {
            if (res.created) createdAssets.set(res.url, { path: res.path, claim: res.claim });
            return res;
          });
          ingestBySrc.set(src, pending);
        }
        const ingested = await pending;
        src = ingested.url; assetPath = ingested.path; mime = ingested.mime;
      }
      if (!mime.startsWith('image/')) throw Error(`Screen "${item.name}" requires an image source, got ${mime}`);
      let width = item.width, height = item.height;
      if (width === undefined || height === undefined) {
        const dims = imageDimensions(await readFile(assetPath));
        const scale = item.scale ?? 2;
        width = width ?? (dims ? Math.max(1, Math.round(dims.width / scale)) : 390);
        height = height ?? (dims ? Math.max(1, Math.round(dims.height / scale)) : 844);
      }
      prepared[index] = { key: item.key, name: item.name, src, width, height, ...(item.note !== undefined ? { note: item.note } : {}), ...(item.alt !== undefined ? { alt: item.alt } : {}) };
    };
    let nextIdx = 0;
    let firstError: unknown;
    const workerCount = Math.min(INGEST_CONCURRENCY, screensList.length);
    await Promise.allSettled(Array.from({ length: workerCount }, async () => {
      while (firstError === undefined) {
        const i = nextIdx++;
        if (i >= screensList.length) break;
        try { await prepareOne(i); }
        catch (err) { firstError ??= err; break; }
      }
    }));
    if (firstError !== undefined) {
      await cleanupCreatedAssets();
      throw firstError;
    }
    const NOOP = Symbol('noop');
    let plan: ReturnType<typeof planScreenSync> | undefined;
    try {
      await ctx.commit(async doc => {
        plan = planScreenSync(doc, prepared, { page: a.page, prune: a.prune, actor: ctx.actor });
        if (!plan.operations.length) throw NOOP;
        return plan.operations.length === 1 ? plan.operations[0] : { name: 'batch', args: { operations: plan.operations } };
      }, undefined, { clonePlan: false, expectedRev: a.expectedRev });
    } catch (error) {
      if (error !== NOOP) {
        await cleanupCreatedAssets();
        throw error;
      }
    }
    return resultFor(ctx.file, {
      pageId: plan!.pageId,
      pageName: plan!.pageName,
      added: plan!.added,
      updated: plan!.updated,
      unchanged: plan!.unchanged,
      removed: plan!.removed,
      ...(plan!.keptWithComments.length ? { keptWithComments: plan!.keptWithComments } : {}),
      rev: ctx.entry.store.rev,
      boards: plan!.boards,
    });
  });
  const shaderDownsampleInput = z.union([z.literal(0.25), z.literal(0.5), z.literal(1)]);
  const shaderValInput = z.union([z.number().finite(), z.boolean(), z.string(), z.tuple([z.number().finite(), z.number().finite()])]);
  const shaderLayerInput = z.object({
    kind: z.enum(SHADER_ALL_KINDS),
    name: z.string().min(1).max(80).optional(),
    enabled: z.boolean().optional(),
    colors: z.array(z.string().min(1).max(80)).min(2).max(4).optional(),
    speed: z.number().min(SPEED[0]).max(SPEED[1]).optional(),
    scale: z.number().min(SCALE[0]).max(SCALE[1]).optional(),
    passes: z.array(z.object({ fragment: z.string().trim().min(1).max(MAX_SHADER_FRAGMENT_CHARS), downsample: shaderDownsampleInput.optional(), feedback: z.boolean().optional() })).min(1).max(MAX_SHADER_PASSES).optional(),
    controls: z.array(z.object({ name: z.string().regex(SHADER_CONTROL_NAME), label: z.string().min(1).max(60).optional(), type: z.enum(['float', 'color', 'bool', 'vec2']), min: z.number().finite().optional(), max: z.number().finite().optional(), step: z.number().positive().finite().optional(), default: shaderValInput })).max(MAX_SHADER_CONTROLS).optional(),
    params: z.record(z.string().regex(SHADER_CONTROL_NAME), shaderValInput).optional(),
    downsample: shaderDownsampleInput.optional(),
  });
  const shaderInput = z.union([
    shaderLayerInput,
    z.object({ kind: z.literal('stack'), layers: z.array(shaderLayerInput).min(1).max(MAX_SHADER_LAYERS) }),
  ]);
  const normalizeLayerInput = (raw: Record<string, any>): ShaderLayer => {
    const base = defaultLayer(raw.kind);
    return {
      ...raw,
      ...(raw.kind === 'custom' ? {
        name: raw.name ?? base.name,
        passes: raw.passes ?? base.passes,
        ...(raw.controls !== undefined ? { controls: raw.controls } : base.controls ? { controls: base.controls } : {}),
      } : {}),
      colors: raw.colors ?? base.colors,
      speed: raw.speed ?? base.speed,
      scale: raw.scale ?? base.scale,
    } as ShaderLayer;
  };
  add('set_motion', 'write', 'write', 'Beta. Set or clear the timed moves on layers. The list replaces what each layer had; every move ends on the design as drawn. effect "control" animates a numeric shader control from a value.', z.object({ ...file, ...expectedRev, nodeIds: ids, motion: z.array(z.object({
    effect: z.enum(Object.keys(MOTION_EFFECTS) as [MotionEffect]), control: z.string().regex(SHADER_CONTROL_NAME).optional(), from: z.number().finite().optional(),
    start: z.number().min(0).max(MAX_MOTION_SECONDS).default(0), duration: z.number().min(MIN_MOTION_SECONDS).max(MAX_MOTION_SECONDS).default(1.2), ease: z.enum(Object.keys(MOTION_EASES) as [MotionEase]).default('out'),
  })).min(1).max(MAX_MOTIONS).nullable() }), async (a, ctx) => {
    const motion: Motion[] | null = a.motion;
    let boards: { nodeId: string; seconds: number }[] = [];
    // Checked on the document the write lands on, and measured on the one it makes: a shader or layer can go while this waits its turn.
    const commit = await ctx.commit(async doc => {
      for (const nodeId of a.nodeIds as string[]) {
        const node = assertNode(doc, nodeId), controls = numericControls(node.shader);
        for (const move of motion ?? []) {
          if (!canMove(node.type, move.effect)) throw Error(`${move.effect} does not work on ${nodeId}, a ${node.type} node: draw needs an svg, control needs a shader`);
          if (move.start + move.duration > MAX_MOTION_SECONDS + 1e-6) throw Error(`A move must end within ${MAX_MOTION_SECONDS} seconds`);
          if (move.effect !== 'control') { if (move.control !== undefined || move.from !== undefined) throw Error('control and from only go with effect "control"'); continue; }
          const control = controls.get(move.control ?? '');
          if (!control) throw Error(`${nodeId} has no numeric shader control ${JSON.stringify(move.control ?? '')}. ${controls.size ? `Use one of: ${[...controls].map(([name, item]) => `${name} (${item.min} to ${item.max})`).join(', ')}` : 'Give it a shader with set_shader first'}`);
          if (move.from === undefined || move.from < control.min || move.from > control.max) throw Error(`control ${move.control} needs from, between ${control.min} and ${control.max}`);
        }
      }
      return parseOperation('setMotion', { ids: a.nodeIds, motion }, ctx.actor);
    }, async next => {
      const lengths = boardMotionLengths(next);
      const tops = new Set((a.nodeIds as string[]).map(nodeId => { let top = next.nodes[nodeId]; while (next.nodes[top.parent]) top = next.nodes[top.parent]; return top.id; }));
      boards = [...tops].map(nodeId => ({ nodeId, seconds: lengths.get(nodeId) ?? 0 }));
    }, { clonePlan: false, expectedRev: a.expectedRev });
    return resultFor(ctx.file, { rev: commit.rev, nodeIds: a.nodeIds, boards, ...(motion ? { next: 'Check it with get_screenshot({nodeId, time}) at 2–3 times' } : {}) });
  }, targets('nodeIds'));

  add('set_shader', 'write', 'write', 'Set or clear a WebGL2 shader, effect stack, or custom GLSL ES 3.00 shader on frame, image, or video nodes. Compiles in headless WebGL2 before committing.', z.object({ ...file, ...expectedRev, nodeIds: ids, shader: shaderInput.nullable(), generateDepth: z.boolean().optional() }), async (a, ctx) => {
    const snapshot = ctx.entry.store.snapshot();
    if (a.expectedRev !== undefined && ctx.entry.store.rev !== a.expectedRev) throw Error(`Document revision conflict: expected rev ${a.expectedRev}, current rev is ${ctx.entry.store.rev}. Re-read before retrying.`);
    for (const nodeId of a.nodeIds as string[]) {
      const node = assertNode(snapshot, nodeId);
      if (!canHaveShader(node.type)) throw Error(`Shader requires a frame, image, or video node: ${nodeId} is ${node.type}`);
    }
    const normalized: Shader | null = a.shader === null ? null : a.shader.kind === 'stack'
      ? { kind: 'stack', layers: a.shader.layers.map(normalizeLayerInput) }
      : normalizeLayerInput(a.shader);
    const op = parseOperation('setShader', { ids: a.nodeIds, shader: normalized }, ctx.actor);
    if (normalized && typeof ctx.worker.compileShaders === 'function') {
      const issues = await ctx.entry.store.run(() => ctx.worker.compileShaders([normalized]), ctx.signal, () => { void ctx.worker.interrupt?.(); });
      if (issues.length) {
        const detail = issues.flatMap(issue => issue.errors.map(err => `layer ${err.layer} pass ${err.pass}: ${err.message}`)).join('\n');
        throw Error(`GLSL compile failed; document unchanged:\n${detail}`);
      }
    }
    const usesDepthRelight = normalized !== null && (normalized.kind === 'stack' ? normalized.layers : [normalized]).some(l => l.kind === 'depth-relight');
    const wantDepth = a.generateDepth === true || (usesDepthRelight && a.generateDepth !== false);
    const depthEntries: Array<{ id: string; expectedSrc: string; op: Operation; url: string }> = [];
    const createdDepthAssets = new Map<string, { path: string; claim?: number }>();
    const cleanupDepthAssets = async (urls: Iterable<string>) => {
      const candidates = [...new Set(urls)].filter(url => createdDepthAssets.has(url));
      if (!candidates.length) return;
      await ctx.entry.store.exclusive(async () => {
        const serialized = JSON.stringify(ctx.entry.store.snapshot());
        const fileDir = deps.files.path(ctx.entry.store.file);
        await Promise.all(candidates.map(url => {
          const info = createdDepthAssets.get(url);
          if (!info || deps.assets.canDelete?.(info.path, info.claim) === false || serialized.includes(url)) return;
          return rm(join(fileDir, url), { force: true }).catch(() => {});
        }));
      }).catch(() => {});
    };
    let depthWarning: string | undefined;
    const committedDepth: Record<string, string> = {};
    let commit: Commit;
    try {
      if (wantDepth) {
        if (!deps.depthModels || typeof ctx.worker.estimateDepth !== 'function') {
          if (a.generateDepth === true) depthWarning = 'Depth estimation is unavailable in this environment.';
        } else {
          const imageTargets = (a.nodeIds as string[])
            .map(nodeId => snapshot.nodes[nodeId])
            .filter((n): n is Node => !!n && n.type === 'image' && !!n.src && (a.generateDepth === true || !n.depthSrc));
          if (imageTargets.length) {
            await deps.depthModels.ensure(ctx.signal);
            const fileDir = deps.files.path(ctx.file);
            for (const imgNode of imageTargets) {
              const est = await ctx.entry.store.run(() => ctx.worker.estimateDepth(imgNode.src!), ctx.signal, () => { void ctx.worker.interrupt?.(); });
              const ingested = await deps.assets.ingest(est.dataUrl, fileDir, ctx.signal);
              if (ingested.created) createdDepthAssets.set(ingested.url, { path: ingested.path, claim: ingested.claim });
              depthEntries.push({ id: imgNode.id, expectedSrc: imgNode.src!, op: parseOperation('setDepth', { id: imgNode.id, depthSrc: ingested.url }, ctx.actor), url: ingested.url });
            }
          } else if (a.generateDepth === true) {
            depthWarning = 'No image nodes with a source image in nodeIds; depth map not generated.';
          }
        }
      }
      commit = await ctx.commit(async doc => {
        for (const nodeId of a.nodeIds as string[]) {
          const node = assertNode(doc, nodeId);
          if (!canHaveShader(node.type)) throw Error(`Shader requires a frame, image, or video node: ${nodeId} is ${node.type}`);
        }
        const validDepthOps: Operation[] = [];
        for (const key of Object.keys(committedDepth)) delete committedDepth[key];
        for (const item of depthEntries) {
          const live = doc.nodes[item.id];
          if (!live || live.type !== 'image' || live.src !== item.expectedSrc) continue;
          if (a.generateDepth !== true && live.depthSrc) continue;
          validDepthOps.push(item.op);
          committedDepth[item.id] = item.url;
        }
        return validDepthOps.length ? { name: 'batch', args: { operations: [...validDepthOps, op] } } : op;
      }, undefined, { clonePlan: false, expectedRev: a.expectedRev });
    } catch (error) {
      await cleanupDepthAssets(createdDepthAssets.keys());
      throw error;
    }
    const committedUrls = new Set(Object.values(committedDepth));
    await cleanupDepthAssets([...createdDepthAssets.keys()].filter(url => !committedUrls.has(url)));
    return resultFor(ctx.file, { updated: a.nodeIds, ...(Object.keys(committedDepth).length ? { depth: committedDepth } : {}), ...(depthWarning ? { warning: depthWarning } : {}), rev: commit.rev });
  }, targets('nodeIds'));
  add('duplicate_nodes', 'write', 'write', 'Duplicate nodes with descendants. Returns an ID map, or one map per copy root when sources overlap.', z.object({ ...file, nodes: z.array(z.object({ id, parentId: id.optional() })).min(1).describe('Required array, e.g. nodes: [{id: "n2"}].') }), async (a, ctx) => {
    let roots: { from: string; to: string; name: string }[] = [];
    let mappings: [string, string][][] = [];
    const commit = await ctx.commit(async doc => {
      const placed = new Map<string, LayoutRect[]>();
      const measured = new Map<string, { width?: number; height?: number }>();
      const ops: Operation[] = [];
      for (const item of a.nodes as { id: string; parentId?: string }[]) {
        const source = assertNode(doc, item.id);
        const targetParent = item.parentId ?? source.parent;
        if (!doc.pages[targetParent]) {
          ops.push(parseOperation('duplicateNodes', { ids: [item.id], parent: item.parentId }, ctx.actor));
          continue;
        }
        let rects = placed.get(targetParent);
        if (!rects) { rects = await boardLayoutRects(doc, targetParent, ctx.worker); placed.set(targetParent, rects); }
        let width = authoredPx(source.styles, 'width'), height = authoredPx(source.styles, 'height');
        if (width === null || height === null) {
          if (!measured.size) {
            const boxes = await ctx.worker.measure(a.nodes.map((n: { id: string }) => n.id)).catch(() => ({} as Record<string, { width?: number; height?: number } | null>));
            for (const [k, v] of Object.entries(boxes)) if (v) measured.set(k, v);
          }
          width ??= measured.get(item.id)?.width ?? FALLBACK_BOARD_WIDTH;
          height ??= measured.get(item.id)?.height ?? FALLBACK_BOARD_HEIGHT;
        }
        const { x, y } = placeNextBoard(rects, { width, height });
        rects.push({ x, y, width, height });
        ops.push(parseOperation('duplicateNodes', { ids: [item.id], parent: item.parentId, styles: [{ set: [['left', `${x}px`], ['top', `${y}px`]] }] }, ctx.actor));
      }
      return { name: 'batch', args: { operations: ops } };
    }, async (next, result) => {
      const copies = result.copies ?? [];
      roots = copies.map(([[from, to]]) => ({ from, to, name: next.nodes[to].name }));
      mappings = copies.map(pairs => pairs.filter(([, to]) => next.nodes[to]));
    }, { clonePlan: false });
    const output = { roots, rev: commit.rev };
    if (mappings.reduce((count, pairs) => count + pairs.length, 0) > 200) return resultFor(ctx.file, { ...output, mapTruncated: true, hint: 'Call get_tree_summary on a copy root for its ids' });
    const pairs = mappings.flat();
    const map = Object.fromEntries(pairs);
    if (Object.keys(map).length === pairs.length) return resultFor(ctx.file, { ...output, map });
    return resultFor(ctx.file, { ...output, roots: roots.map((root, i) => ({ ...root, map: Object.fromEntries(mappings[i]) })) });
  });
  add('create_component', 'write', 'write', 'Make a frame a component; its instances follow every edit to it.', z.object({ ...file, nodeId: id }), async (a, ctx) => {
    const commit = await ctx.commit(parseOperation('createComponent', { id: a.nodeId }, ctx.actor));
    return resultFor(ctx.file, { component: a.nodeId, rev: commit.rev });
  }, targets('nodeId'));
  add('create_instance', 'write', 'write', 'Place a component instance in a page or frame.', z.object({ ...file, componentId: id, parentId: id, before: id.optional(), x: z.number().finite().optional(), y: z.number().finite().optional() }), async (a, ctx) => {
    const set = [...(a.x === undefined ? [] : [['left', `${a.x}px`]]), ...(a.y === undefined ? [] : [['top', `${a.y}px`]])];
    const commit = await ctx.commit(parseOperation('insertInstance', { component: a.componentId, parent: a.parentId, before: a.before, ...(set.length ? { styles: { set } } : {}) }, ctx.actor));
    return resultFor(ctx.file, { instance: commit.created[0], rev: commit.rev });
  }, targets('parentId'));
  add('detach_instance', 'write', 'write', 'Turn instances into plain layers.', z.object({ ...file, nodeIds: ids }), async (a, ctx) => {
    const commit = await ctx.commit(parseOperation('detachInstance', { ids: a.nodeIds }, ctx.actor));
    return resultFor(ctx.file, { detached: a.nodeIds, rev: commit.rev });
  }, targets('nodeIds'));
  add('manage_states', 'write', 'write', 'Edit component states, pick instance preview state, or reset overrides.', z.object({
    ...file,
    action: z.enum(['edit', 'pick', 'reset_overrides']),
    nodeId: id.optional(),
    nodeIds: ids.optional(),
    add: z.array(z.string().min(1)).optional(),
    remove: z.array(z.string().min(1)).optional(),
    state: z.string().nullable().optional(),
    keys: z.array(z.string().min(1)).optional(),
    deep: z.boolean().optional(),
  }), async (a, ctx) => {
    if (a.action === 'edit') {
      if (!a.nodeId) throw Error('edit requires nodeId');
      const commit = await ctx.commit(parseOperation('editStates', { id: a.nodeId, add: a.add, remove: a.remove }, ctx.actor));
      return resultFor(ctx.file, { nodeId: a.nodeId, states: Object.keys(ctx.entry.store.snapshot().nodes[a.nodeId]?.states ?? {}), rev: commit.rev });
    }
    if (a.action === 'pick') {
      const list = a.nodeIds ?? (a.nodeId ? [a.nodeId] : []);
      if (!list.length || a.state === undefined) throw Error('pick requires nodeIds (or nodeId) and state');
      const commit = await ctx.commit(parseOperation('pickState', { ids: list, state: a.state }, ctx.actor));
      return resultFor(ctx.file, { updated: list, state: a.state, rev: commit.rev });
    }
    if (!a.nodeId) throw Error('reset_overrides requires nodeId');
    const commit = await ctx.commit(parseOperation('resetOverrides', { id: a.nodeId, keys: a.keys, deep: a.deep }, ctx.actor));
    return resultFor(ctx.file, { reset: a.nodeId, rev: commit.rev });
  }, args => typeof args.nodeId === 'string' ? [args.nodeId] : Array.isArray(args.nodeIds) ? args.nodeIds as string[] : []);
  add('move_nodes', 'write', 'write', 'Move nodes sequentially.', z.object({ ...file, ...expectedRev, moves: z.array(z.union([
    z.object({ nodeId: id, before: id }), z.object({ nodeId: id, after: id }), z.object({ nodeId: id, parentId: id, index: z.number().int().nonnegative().optional() })
  ])).min(1) }), async (a, ctx) => {
    const checkThemeKey = (name: string) => {
      if (themeName(name)) return;
      const suggested = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/g, '').slice(0, 32) || 'dark';
      throw Error(`Invalid theme name "${name}". Theme names must be lowercase letters, digits, or dashes starting with a letter (e.g. "${suggested}"), max 32 characters, and not "default".`);
    };
    for (const item of a.tokens ?? []) for (const t of Object.keys(item.themes ?? {})) checkThemeKey(t);
    for (const t of (a.deleteThemes ?? []) as string[]) checkThemeKey(t);
    if (a.applyTheme?.theme && a.applyTheme.theme !== 'default') checkThemeKey(a.applyTheme.theme);
    const commit = await ctx.commit(async snapshot => {
    const ops: Operation[] = [];
    const doc = structuredClone(snapshot);
    for (const move of a.moves) {
      let parent = 'parentId' in move ? move.parentId : doc.nodes[move.before ?? move.after]?.parent;
      if (parent === 'root') { let n = assertNode(doc, move.nodeId); while (doc.nodes[n.parent]) n = doc.nodes[n.parent]; parent = n.parent; }
      if (!parent) throw Error(unknownNode(move.before ?? move.after ?? move.parentId));
      const siblings = children(doc, parent).filter(node => node.id !== move.nodeId);
      if ('after' in move && !siblings.some(node => node.id === move.after)) throw Error(`Not a sibling: ${move.after}`);
      const before = 'before' in move ? move.before : 'after' in move ? siblings[siblings.findIndex(node => node.id === move.after) + 1]?.id : siblings[move.index ?? siblings.length]?.id;
      const op = parseOperation('moveNodes', { ids: [move.nodeId], parent, before }, ctx.actor);
      ops.push(op);
      applyOperation(doc, op);
    }
    return { name: 'batch', args: { operations: ops } };
    }, undefined, { clonePlan: false, expectedRev: a.expectedRev });
    return resultFor(ctx.file, { moved: a.moves.map((item: { nodeId: string }) => item.nodeId), rev: commit.rev });
  });
  add('delete_nodes', 'write', 'write', 'Delete nodes and their descendants.', z.object({ ...file, ...expectedRev, nodeIds: ids }), async (a, ctx) => {
    const commit = await ctx.commit(parseOperation('removeNodes', { ids: a.nodeIds }, ctx.actor), undefined, { expectedRev: a.expectedRev });
    return resultFor(ctx.file, { deleted: a.nodeIds, rev: commit.rev });
  }, targets('nodeIds'));
  add('rename_nodes', 'write', 'write', 'Rename layers.', z.object({ ...file, updates: z.array(z.object({ nodeId: id, name: z.string().min(1).max(1_000) })).describe('Required array, e.g. updates: [{nodeId: "n2", name: "Title"}].') }), async (a, ctx) => {
    if (!a.updates.length) return resultFor(ctx.file, { renamed: [], rev: ctx.entry.store.rev });
    const commit = await ctx.commit({ name: 'batch', args: { operations: a.updates.map((item: { nodeId: string; name: string }) => parseOperation('renameNodes', { ids: [item.nodeId], name: item.name }, ctx.actor)) } });
    return resultFor(ctx.file, { renamed: a.updates.map((item: { nodeId: string }) => item.nodeId), rev: commit.rev });
  }, updateTargets);
  add('archive_nodes', 'write', 'write', 'Move boards to the Archive page.', z.object({ ...file, nodeIds: ids }), async (a, ctx) => {
    let alreadyThere: string[] = [];
    const commit = await ctx.commit(async doc => { alreadyThere = a.nodeIds.filter((id: string) => doc.pages[doc.nodes[id]?.parent]?.archive); return parseOperation('moveToPage', { ids: a.nodeIds, page: 'archive' }, ctx.actor); }, undefined, { clonePlan: false });
    return resultFor(ctx.file, { pageId: Object.values(ctx.entry.store.snapshot().pages).find(page => page.archive)?.id, moved: a.nodeIds.filter((id: string) => !alreadyThere.includes(id)), alreadyThere, rev: commit.rev });
  }, targets('nodeIds'));
  add('set_notes', 'write', 'write', 'Set document brief (id: "brief"), page or node dev notes; empty clears.', z.object({ ...file, notes: z.array(z.object({ id, note: z.string() })).min(1) }), async (a, ctx) => {
    for (const item of a.notes as { id: string; note: string }[]) {
      if (item.id === 'brief') {
        if (item.note.length > 16_000) throw Error(`Brief exceeds 16,000 characters (got ${item.note.length}). Shorten the brief and retry.`);
      } else {
        const trimmed = item.note.trim();
        if (trimmed.length > NOTE_MAX) throw Error(`Note for ${item.id} exceeds ${NOTE_MAX.toLocaleString('en-US')} characters (got ${trimmed.length}). Shorten the note or put document-wide details in id: "brief" (16,000 char limit).`);
      }
    }
    const commit = await ctx.commit({ name: 'batch', args: { operations: a.notes.map((item: { id: string; note: string }) => item.id === 'brief' ? parseOperation('setBrief', { brief: item.note }, ctx.actor) : parseOperation('setNote', item, ctx.actor)) } });
    return resultFor(ctx.file, { updated: a.notes.map((item: { id: string }) => item.id), rev: commit.rev });
  });

  add('get_font_family_info', 'fonts', 'read', 'List font styles and weights (returns per-family found: false for unknown families without failing the batch).', z.object({ familyNames: z.array(z.string().min(1)).min(1) }), async (a, ctx) => resultFor(ctx.file, await fontInfoBatch(a.familyNames)));
  add('check_design', 'check', 'check', 'Check design issues (pass widths like [375, 1440] for responsive multi-width checks).', z.object({ ...file, nodeId: id, widths: z.array(z.number().int().min(280).max(3840)).min(1).max(6).optional(), offset: z.number().int().nonnegative().default(0) }), async (a, ctx) => {
    const { issues, context } = await ctx.entry.store.run(async doc => {
      if (doc.pages[a.nodeId]) {
        const boards = Object.values(doc.nodes).filter(n => n.parent === a.nodeId);
        throw Error(boards.length ? 'Pass a board nodeId on this page: ' + boards.slice(0,12).map(n => n.id).join(', ') : 'Create a board on this page first.');
      }
      assertNode(doc, a.nodeId);
      const { issues } = await ctx.worker.check(a.nodeId, undefined, a.widths);
      if (a.widths && doc.pages[doc.nodes[a.nodeId].parent]) {
        const failed = ctx.failedWidths;
        const widths = failed.get(a.nodeId) ?? new Set<number>();
        for (const width of a.widths) widths.delete(width);
        for (const issue of issues) if (issue.width && issue.rule === 'overflow') widths.add(issue.width);
        if (widths.size) failed.set(a.nodeId,widths);
        else failed.delete(a.nodeId);
      }
      return { issues, context: reviewContext(doc, ctx.file, a.nodeId) };
    }, ctx.signal, () => { void ctx.worker.interrupt?.(); });
    // Grouped by rule with a count each, so a messy board reads as a summary before the list.
    const counts: Record<string, number> = {};
    for (const issue of issues) counts[issue.rule] = (counts[issue.rule] ?? 0) + 1;
    const sorted = Object.keys(counts).flatMap(rule => issues.filter(issue => issue.rule === rule)), rest = sorted.slice(a.offset);
    const screenshots = [...new Set(issues.flatMap(i => i.width && (i.rule === 'overflow' || i.rule === 'crowding') ? [i.width] : []))];
    const result = (shown: DesignIssue[]) => ({ total: issues.length, counts, issues: shown, ...context,
      ...(screenshots.length && { screenshots:screenshots.map(width => ({tool:'get_screenshot',args:{fileId:ctx.file,nodeId:a.nodeId,width}})) }), ...(a.offset + shown.length < issues.length ? { truncated: true, next: [{ tool: 'check_design', args: { fileId: ctx.file, nodeId: a.nodeId, ...(a.widths ? { widths: a.widths } : {}), offset: a.offset + shown.length } }] } : {}) });
    return bounded(ctx.file, rest, result, result);
  }, targets('nodeId'));
  add('list_checkpoints', 'check', 'read', 'List saved turn snapshots for recovery.', z.object(file), async (_a, ctx) => resultFor(ctx.file, ctx.entry.history.list()));
  add('restore_checkpoint', 'check', 'write', 'Restore a checkpoint.', z.object({ ...file, ...expectedRev, turnId: id }), async (a, ctx) => {
    // History lists the newest turn first, so the turns before this one in the list are the ones rolled back.
    let later = 0;
    const commit = await ctx.commit(async doc => { later = ctx.entry.history.list().findIndex(row => row.id === a.turnId); return { name: 'restoreCheckpoint', args: { doc: await ctx.entry.history.after(a.turnId, doc) } }; }, undefined, { clonePlan: false, expectedRev: a.expectedRev });
    return resultFor(ctx.file, { restored: a.turnId, rolledBackTurns: later, ...(later ? { note: `Edits from the ${later} later turn${later === 1 ? '' : 's'} are no longer in the document.` } : {}), rev: commit.rev });
  });
  const commentPage = (doc: Doc, nodeId: string) => { if (doc.pages[nodeId]) return nodeId; let node = doc.nodes[nodeId]; while (node && doc.nodes[node.parent]) node = doc.nodes[node.parent]; return node?.parent; };
  add('list_comment_threads', 'comments', 'read', 'Filter and page comment threads; get_comment_thread reads one in full.', z.object({ ...file, pageId: id.optional(), currentPageOnly: z.boolean().optional(), nodeId: id.optional(), status: z.enum(['open', 'resolved', 'all']).default('open'), search: z.string().optional(), searchScope: z.enum(['first-message', 'all-messages']).default('all-messages'), participantUserId: id.optional(), threadAuthorUserId: id.optional(), sortField: z.enum(['page', 'createdAt', 'updatedAt']).default('page'), sortDirection: z.enum(['asc', 'desc']).default('asc'), limit: z.number().int().positive().default(50), offset: z.number().int().nonnegative().default(0), previewLength: z.number().int().nonnegative().default(240) }), async (a, ctx) => {
    const doc = ctx.entry.store.snapshot();
    if (a.currentPageOnly && !a.pageId && !deps.focus.pageFor(ctx.file, ctx.sessionId)) return resultFor(ctx.file, { total: 0, threads: [] });
    const page = a.pageId ?? (a.currentPageOnly ? deps.focus.pageFor(ctx.file, ctx.sessionId) : undefined);
    const participant = a.participantUserId === 'current-user' ? 'local' : a.participantUserId;
    const author = a.threadAuthorUserId === 'current-user' ? 'local' : a.threadAuthorUserId;
    const found = Object.values(doc.comments).filter(comment => (!page || commentPage(doc, comment.nodeId) === page) && (!a.nodeId || comment.nodeId === a.nodeId) && (a.status === 'all' || comment.status === a.status) && (!a.search || (a.searchScope === 'first-message' ? comment.messages.slice(0, 1) : comment.messages).some(message => `${message.author.name} ${message.text}`.toLowerCase().includes(a.search.toLowerCase()))) && (!participant || comment.messages.some(message => message.author.id === participant)) && (!author || comment.messages[0]?.author.id === author));
    const timestamp = (comment: typeof found[number], field: 'createdAt' | 'updatedAt') => field === 'createdAt' ? comment.messages[0]?.at ?? '' : comment.messages.at(-1)?.at ?? '';
    found.sort((x, y) => {
      const left = a.sortField === 'page' ? doc.pages[commentPage(doc, x.nodeId) ?? '']?.order ?? '' : timestamp(x, a.sortField);
      const right = a.sortField === 'page' ? doc.pages[commentPage(doc, y.nodeId) ?? '']?.order ?? '' : timestamp(y, a.sortField);
      return (left < right ? -1 : left > right ? 1 : x.id < y.id ? -1 : 1) * (a.sortDirection === 'asc' ? 1 : -1);
    });
    const threads = found.slice(a.offset, a.offset + a.limit).map(comment => {
      const onPage = !!doc.pages[comment.nodeId];
      return { id: comment.id, nodeId: onPage ? null : comment.nodeId, pageId: commentPage(doc, comment.nodeId), ...(onPage ? { offset: comment.offset } : {}), status: comment.status, resolvedBy: comment.resolvedBy, author: comment.messages[0]?.author, createdAt: comment.messages[0]?.at, updatedAt: comment.messages.at(-1)?.at, messageCount: comment.messages.length, preview: comment.messages[0]?.text.slice(0, Math.min(a.previewLength, 2_000)) ?? '' };
    });
    const result = (shown: typeof threads) => ({ total: found.length, threads: shown, ...(a.previewLength > 2_000 ? { previewLengthCappedAt: 2_000 } : {}), ...(a.offset + shown.length < found.length ? { truncated: true, next: [{ tool: 'list_comment_threads', args: { ...a, fileId: ctx.file, offset: a.offset + shown.length } }] } : {}) });
    return bounded(ctx.file, threads, result, result);
  }, targets('nodeId'));
  add('get_comment_thread', 'comments', 'read', 'Read comment thread.', z.object({ ...file, commentThreadId: id, offset: z.number().int().nonnegative().default(0), textOffset: z.number().int().nonnegative().default(0) }), async (a, ctx) => {
    const doc = ctx.entry.store.snapshot();
    const comment = doc.comments[a.commentThreadId];
    if (!comment) throw Error(`Unknown comment thread: ${a.commentThreadId}`);
    let boardNode: Node | undefined = doc.nodes[comment.nodeId];
    while (boardNode && doc.nodes[boardNode.parent]) boardNode = doc.nodes[boardNode.parent];
    const board = boardNode && doc.pages[boardNode.parent] ? boardNode : undefined;
    const base = doc.pages[comment.nodeId]
      ? { ...comment, nodeId: null as string | null, pageId: comment.nodeId }
      : { ...comment, ...(board ? { board: { id: board.id, name: board.name, ...(board.note ? { note: board.note.slice(0, 600) } : {}) } } : {}), ...(comment.region && { screenshot: { tool: 'get_screenshot', args: { fileId: ctx.file, nodeId: comment.nodeId, region: comment.region } } }) };
    const messages = comment.messages.slice(a.offset);
    if (a.textOffset > (messages[0]?.text.length ?? 0)) throw Error('textOffset exceeds message length');
    if (!a.textOffset) {
      const whole = (all: typeof messages) => ({ ...base, messages: all });
      const cut = (shown: typeof messages) => ({ ...base, messages: shown, messageCount: comment.messages.length, truncated: true, next: [{ tool: 'get_comment_thread', args: { fileId: ctx.file, commentThreadId: comment.id, offset: a.offset + shown.length } }] });
      if (!messages.length || resultFor(ctx.file, whole(messages)).text.length <= READ_BUDGET || resultFor(ctx.file, cut(messages.slice(0, 1))).text.length <= READ_BUDGET) return bounded(ctx.file, messages, whole, cut);
    }
    const message = messages[0];
    if (!message) return resultFor(ctx.file, { ...base, messages: [] });
    const chunk = (end: number) => ({ ...base, messages: [{ ...message, text: message.text.slice(a.textOffset, end) }], messageCount: comment.messages.length, messageOffset: a.offset, textOffset: a.textOffset, textLength: message.text.length, ...(end < message.text.length || a.offset + 1 < comment.messages.length ? { truncated: true, next: [{ tool: 'get_comment_thread', args: { fileId: ctx.file, commentThreadId: comment.id, offset: end < message.text.length ? a.offset : a.offset + 1, ...(end < message.text.length ? { textOffset: end } : {}) } }] } : {}) });
    let end = fitCount(message.text.length - a.textOffset, n => resultFor(ctx.file, chunk(a.textOffset + n)).text) + a.textOffset;
    if (end < message.text.length && /[\uD800-\uDBFF]/.test(message.text[end - 1])) end--;
    if (end <= a.textOffset || resultFor(ctx.file, chunk(end)).text.length > READ_BUDGET) throw Error('Comment metadata exceeds read budget');
    return resultFor(ctx.file, chunk(end));
  });
  add('set_comment_thread_status', 'comments', 'write', 'Mark one or more comments open or resolved.', z.object({ ...file, commentThreadId: id.optional(), commentThreadIds: ids.optional(), status: z.enum(['open', 'resolved']) }), async (a, ctx) => {
    const list = [...new Set([...(a.commentThreadId ? [a.commentThreadId] : []), ...(a.commentThreadIds ?? [])])];
    if (!list.length) throw Error('Provide commentThreadId or commentThreadIds');
    const op = list.length === 1
      ? parseOperation('setCommentStatus', { id: list[0], status: a.status }, ctx.actor)
      : { name: 'batch' as const, args: { operations: list.map(cid => parseOperation('setCommentStatus', { id: cid, status: a.status }, ctx.actor)) } };
    const commit = await ctx.commit(async doc => {
      const failed = ctx.failedWidths;
      if (a.status === 'resolved' && failed.size) {
        const targets = new Set(list.map(cid => {
          let id = doc.comments[cid]?.nodeId;
          while (doc.nodes[doc.nodes[id]?.parent]) id = doc.nodes[id].parent;
          return id;
        }));
        for (const [board,widths] of failed) {
          if (!doc.nodes[board]) { failed.delete(board); continue; }
          if (!targets.has(board) && !targets.has(doc.nodes[board].parent)) continue;
          const report = await ctx.worker.check(board,undefined,[...widths]);
          const overflow = report.issues.find(issue => issue.rule === 'overflow');
          if (overflow) throw Error(`Comment still open. ${board}: ${overflow.message}. Fix the overflow and retry, or recheck with check_design.`);
          failed.delete(board);
        }
      }
      return op;
    },undefined,{clonePlan:false});
    return resultFor(ctx.file, a.commentThreadIds ? { commentThreadIds: list, status: a.status, rev: commit.rev } : { commentThreadId: list[0], status: a.status, rev: commit.rev });
  });
  const tokenName = z.string().regex(/^--[a-zA-Z0-9_-]+$/);
  const tokenType = z.enum(['breakpoint', 'color', 'container', 'fontFamily', 'fontSize', 'fontWeight', 'letterSpacing', 'lineHeight', 'opacity', 'radius', 'shadow', 'spacing']);
  const tokenValue = z.union([z.string(), z.number()]);
  add('get_tokens', 'tokens', 'read', 'Read design tokens and theme overrides.', z.object({ ...file, types: z.array(tokenType).optional(), namePattern: z.string().optional(), format: z.enum(['json', 'css', 'tailwind', 'shadcn']).default('json'), offset: z.number().int().nonnegative().default(0) }), async (a, ctx) => {
    const doc = ctx.entry.store.snapshot();
    const matchName = a.namePattern && glob(a.namePattern);
    const allEntries = Object.entries(doc.tokens);
    const entries = allEntries.filter(([name]) => (!a.types || a.types.includes(doc.tokenMeta[name]?.type)) && (!matchName || matchName(name)));
    const rest = entries.slice(a.offset);
    const next = (shown: number) => a.offset + shown < entries.length ? { total: entries.length, truncated: true, next: [{ tool: 'get_tokens', args: { ...a, fileId: ctx.file, offset: a.offset + shown } }] } : undefined;
    const themesOf = (name: string) => {
      if (!doc.themes) return undefined;
      const out: Record<string, string> = {};
      for (const [t, map] of Object.entries(doc.themes)) if (Object.hasOwn(map, name)) out[t] = map[name];
      return Object.keys(out).length ? out : undefined;
    };
    if (a.format === 'json') { const result = (shown: typeof rest) => { const more = next(shown.length); const tokens = shown.map(([name, value]) => { const themes = themesOf(name); return { name, value, ...doc.tokenMeta[name], ...(themes ? { themes } : {}) }; }); return more ? { tokens, ...more } : tokens; }; return bounded(ctx.file, rest, result, result); }
    // CSS text stays valid CSS; a cut ends in a comment holding the JSON for the call that returns the rest (`*\/` is still valid JSON).
    const sheet = (rules: (shown: typeof rest) => string) => { const render = (n: number) => { const more = next(n); return `${rules(rest.slice(0, n))}${more ? `\n\n/* ${text(more).replaceAll('*/', '*\\/')} */` : ''}`; }; return { text: render(fitCount(rest.length, render)) }; };
    if (a.format === 'css') return sheet(shown => {
      const safe = shown.filter(([name, value]) => isSafeTokenDeclaration(name, value));
      return [`:root {\n${safe.map(([name, value]) => `  ${name}: ${value};`).join('\n')}\n}`, ...formatThemeBlocksCss(doc.themes, undefined, { entries: allEntries, included: new Set(safe.map(([name]) => name)) })].join('\n\n');
    });
    if (a.format === 'shadcn') return sheet(shown => formatShadcnTokensCss(shown, doc.tokenMeta, allEntries, doc.themes).css);
    return sheet(shown => formatTailwindTokensCss(shown, doc.tokenMeta, allEntries, doc.themes).css);
  });
  // bind: the token change and the rewrite of matching raw values are one commit, so one undo step. doc must already hold the token change.
  const bindOps = (doc: Doc, names: string[], actor: Actor) => {
    const binding = bindTokens(doc, names);
    return { ops: binding.updates.length ? [parseOperation('setStyles', { updates: binding.updates }, actor)] : [], result: { bound: binding.bound, ...(binding.skipped.length ? { unbound: binding.skipped } : {}) } };
  };
  add('set_tokens', 'tokens', 'write', 'Upsert, rename or delete design tokens and theme overrides; bind swaps matching values; applyTheme switches frame themes.', z.object({ ...file, tokens: z.array(z.object({ name: tokenName, type: tokenType.optional(), newName: tokenName.optional(), value: tokenValue.optional(), description: z.string().max(1024).optional(), themes: z.record(z.string(), z.union([tokenValue, z.null()])).optional(), delete: z.boolean().optional() })).min(1).optional(), deleteThemes: z.array(z.string().min(1)).min(1).optional(), applyTheme: z.object({ nodeIds: ids, theme: z.string().nullable() }).optional(), bind: z.boolean().optional() }), async (a, ctx) => {
    if (!a.tokens?.length && !a.deleteThemes?.length && !a.applyTheme) throw Error('Provide tokens, deleteThemes, or applyTheme.');
    let bound = {};
    const created: string[] = [], updated: string[] = [], deleted: string[] = [];
    const LENGTH_TOKEN_TYPES = new Set(['spacing', 'radius', 'fontSize', 'letterSpacing', 'breakpoint', 'container']);
    const validateTokenLength = (name: string, type: string | undefined, value: string | number | undefined) => {
      if (value === undefined) return;
      const trimmed = String(value).trim();
      if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed) || Number(trimmed) === 0) return;
      const kind = type ?? (/^--(?:spacing|space)-/.test(name) ? 'spacing' : /^--radius(?:-|$)/.test(name) ? 'radius' : /^--font-size-/.test(name) ? 'fontSize' : /^--breakpoint-/.test(name) ? 'breakpoint' : /^--container-/.test(name) ? 'container' : undefined);
      if (kind && LENGTH_TOKEN_TYPES.has(kind)) throw Error(`Token ${name} (${kind}) needs a CSS unit (e.g. "${trimmed}px"), got unitless "${trimmed}".`);
    };
    const checkThemeKey = (name: string) => {
      if (themeName(name)) return;
      const suggested = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/g, '').slice(0, 32) || 'dark';
      throw Error(`Invalid theme name "${name}". Theme names must be lowercase letters, digits, or dashes starting with a letter (e.g. "${suggested}"), max 32 characters, and not "default".`);
    };
    for (const item of a.tokens ?? []) for (const t of Object.keys(item.themes ?? {})) checkThemeKey(t);
    for (const t of (a.deleteThemes ?? []) as string[]) checkThemeKey(t);
    if (a.applyTheme?.theme && a.applyTheme.theme !== 'default') checkThemeKey(a.applyTheme.theme);
    const commit = await ctx.commit(async snapshot => {
      const doc = structuredClone(snapshot);
      const planned: Operation[] = [];
      for (const item of a.tokens ?? []) {
        if (!item.delete) {
          const targetName = item.newName ?? item.name;
          const targetType = item.type ?? doc.tokenMeta[item.name]?.type;
          validateTokenLength(targetName, targetType, item.value);
          for (const [, tv] of Object.entries(item.themes ?? {})) if (tv !== null) validateTokenLength(targetName, targetType, String(tv));
        }
        if (item.delete) {
          if (!Object.hasOwn(doc.tokens, item.name)) throw Error(`Unknown token: ${item.name}`);
          const op = parseOperation('setTokens', { remove: [item.name] }, ctx.actor);
          applyOperation(doc, op); planned.push(op); deleted.push(item.name);
        } else if (Object.hasOwn(doc.tokens, item.name)) {
          const name = item.newName ?? item.name;
          const meta = item.type === undefined && item.description === undefined ? undefined : { [name]: { ...doc.tokenMeta[item.name], ...(item.type === undefined ? {} : { type: item.type }), ...(item.description === undefined ? {} : { description: item.description }) } };
          const themes = item.themes ? Object.fromEntries(Object.entries(item.themes).map(([t, v]) => [t, { [name]: v === null ? null : String(v) }])) : undefined;
          const op = parseOperation('setTokens', { rename: item.newName ? { [item.name]: item.newName } : undefined, set: item.value === undefined ? undefined : { [name]: String(item.value) }, meta, themes }, ctx.actor);
          applyOperation(doc, op); planned.push(op); updated.push(name);
        } else {
          if (item.newName) throw Error(`Unknown token: ${item.name}`);
          if (item.value === undefined) throw Error(`Token ${item.name} requires a value to create`);
          const meta = item.type === undefined && item.description === undefined ? undefined : { [item.name]: { ...(item.type === undefined ? {} : { type: item.type }), ...(item.description === undefined ? {} : { description: item.description }) } };
          const themes = item.themes ? Object.fromEntries(Object.entries(item.themes).map(([t, v]) => [t, { [item.name]: v === null ? null : String(v) }])) : undefined;
          const op = parseOperation('setTokens', { set: { [item.name]: String(item.value) }, meta, themes }, ctx.actor);
          applyOperation(doc, op); planned.push(op); created.push(item.name);
        }
      }
      if (a.deleteThemes?.length) {
        const op = parseOperation('setTokens', { themes: Object.fromEntries((a.deleteThemes as string[]).map(t => [t, null])) }, ctx.actor);
        applyOperation(doc, op); planned.push(op);
      }
      if (a.applyTheme) {
        const op = parseOperation('setTheme', { ids: a.applyTheme.nodeIds, theme: a.applyTheme.theme === 'default' ? null : a.applyTheme.theme }, ctx.actor);
        applyOperation(doc, op); planned.push(op);
      }
      if (a.bind && a.tokens?.length) { const binding = bindOps(doc, a.tokens.filter((item: { delete?: boolean }) => !item.delete).map((item: { name: string; newName?: string }) => item.newName ?? item.name), ctx.actor); planned.push(...binding.ops); bound = binding.result; }
      return { name: 'batch', args: { operations: planned } };
    }, undefined, { clonePlan: false });
    return resultFor(ctx.file, { created, updated, deleted, ...(a.deleteThemes ? { deletedThemes: a.deleteThemes } : {}), ...(a.applyTheme ? { appliedTheme: a.applyTheme } : {}), rev: commit.rev, ...bound });
  });
  add('open_file', 'files', 'read', 'Open an existing file by fileId, or create one by name if absent; return its basic info.', z.object({ fileId: z.string().describe('Workspace file ID from list_resources, including its suffix.').optional(), name: z.string().describe('Document name without a suffix.').optional(), pageId: id.optional() }), async (a, ctx) => {
    const requested = a.fileId ? await deps.files.resolveFileId(a.fileId) : undefined;
    if (requested) deps.files.path(requested);
    const listed = await withAbort(deps.files.list(), ctx.signal);
    const existing = requested ? listed.find(item => item.file === requested) : a.name
      ? listed.find(item => item.file === a.name + DOCUMENT_SUFFIX) ?? listed.find(item => item.file === a.name + LEGACY_DOCUMENT_SUFFIX)
      : undefined;
    if (a.fileId && !existing) throw Error(`Unknown file: ${a.fileId}`);
    if (existing?.damaged) throw Error(`${existing.file} is damaged: its saved data cannot be read. The folder is still in the workspace; restore it from a backup.`);
    const info = existing ?? await deps.files.create(a.name ?? 'Untitled', ctx.signal);
    const entry = await withAbort(deps.open.get(info.file, 'agent'), ctx.signal);
    sessionOf(track(entry), agentSessionKey(ctx.actor.id, ctx.sessionId), entry.store.rev);
    const focused = deps.focus.get(ctx.sessionId);
    const pageId = a.pageId ?? (focused.file === info.file && focused.page && entry.store.snapshot().pages[focused.page] ? focused.page : firstPage(entry.store.snapshot())?.id ?? '');
    if (!entry.store.snapshot().pages[pageId]) throw Error(`Unknown page: ${pageId}`);
    deps.focus.set(info.file, pageId, ctx.sessionId);
    const worker = deps.workers.get(info.file);
    if (!worker) throw Error(`Worker unavailable for ${info.file}`);
    return basicInfo({ pageId }, { file: info.file, actor: ctx.actor, entry, worker, signal: ctx.signal, sessionId: ctx.sessionId } as Context, { consumeSeen: false });
  });
  const icon = z.enum(['arrow', 'padlock', 'check', 'cross', 'info', 'question', 'design', 'vector', 'images', 'table', 'presentation', 'blueprint', 'swatches', 'bar-chart', 'line-chart', 'pie-chart', 'paper']);
  add('create_page', 'files', 'write', 'Add a page to a document.', z.object({ ...file, name: z.string().min(1).optional(), icon: icon.optional(), background: z.string().optional() }), async (a, ctx) => {
    const commit = await ctx.commit(async doc => parseOperation('addPage', { name: a.name ?? `Page ${Object.keys(doc.pages).length + 1}`, icon: a.icon, background: a.background }, ctx.actor), undefined, { clonePlan: false });
    return resultFor(ctx.file, { pageId: commit.patches.find(patch => patch.path[0] === 'pages' && patch.op === 'add')?.path[1], rev: commit.rev });
  });
  add('update_pages', 'files', 'write', 'Rename pages or set their icon or canvas background.', z.object({ ...file, updates: z.array(z.object({ pageId: id, name: z.string().min(1).optional(), icon: icon.nullable().optional(), background: z.string().optional() })).min(1) }), async (a, ctx) => {
    const commit = await ctx.commit({ name: 'batch', args: { operations: a.updates.map((item: { pageId: string; name?: string; icon?: string | null; background?: string }) => parseOperation('updatePage', { id: item.pageId, name: item.name, icon: item.icon, background: item.background }, ctx.actor)) } });
    return resultFor(ctx.file, { updated: a.updates.map((item: { pageId: string }) => item.pageId), rev: commit.rev });
  });
  add('arrange_pages', 'files', 'write', 'Arrange every page and divider.', z.object({ ...file, order: z.array(z.union([id, z.object({ type: z.literal('divider') })])), removeDividerIds: z.array(id).optional() }), async (a, ctx) => {
    const commit = await ctx.commit(parseOperation('arrangePages', { order: a.order, removeDividerIds: a.removeDividerIds }, ctx.actor));
    return resultFor(ctx.file, { order: [...Object.values(ctx.entry.store.snapshot().pages), ...Object.values(ctx.entry.store.snapshot().dividers)].sort((x, y) => x.order < y.order ? -1 : 1).map(item => item.id), rev: commit.rev });
  });
  const exportSetting = z.object({
    format: z.enum(['avif', 'jpg', 'mp4', 'pdf', 'png', 'svg', 'webm', 'webp']),
    scale: z.string().regex(/^\d+(\.\d+)?(x|w|h|p)$/).default('1x').describe('Units: x=scale, w=width, h=height, p=short-edge px'),
    durationSeconds: z.number().min(1).max(60).optional(),
  });
  add('export', 'export', 'read', 'Export images, PDF, video, or one offline HTML board (htmlBoard: board ID).', z.object({ ...file, pageId: id.optional(), type: z.enum(['image', 'video']).default('image'), nodes: z.union([z.literal('nodes-with-exports-only'), z.record(z.string(), z.array(exportSetting))]).optional(), combinedPdf: ids.optional(), htmlBoard: id.optional() }), async (a, ctx) => {
    if ([a.nodes, a.combinedPdf, a.htmlBoard].filter(Boolean).length !== 1) throw Error('Choose exactly one of nodes, combinedPdf or htmlBoard');
    if (a.htmlBoard && a.type === 'video') throw Error('HTML export requires a static board');
    return ctx.entry.store.run(async doc => {
      if (a.htmlBoard) {
        const node = assertNode(doc, a.htmlBoard);
        if (node.type !== 'frame' || !doc.pages[node.parent]) throw Error('HTML export requires a top-level board');
        const { html, fonts, note } = await ctx.worker.standaloneHtml(node.id);
        const bytes = Buffer.from(html);
        const path = await saveExport(ctx.file, 'html', bytes, ctx.signal);
        const warnings = [
          ...(fonts.length ? ['Install these fonts locally to preserve typography.'] : []),
          ...(note ? [note] : []),
        ];
        return resultFor(ctx.file, { nodeId: node.id, path, mime: 'text/html', bytes: bytes.length, fonts, ...(note ? { note } : {}), ...(warnings.length ? { warning: warnings.join(' ') } : {}) });
      }
      if (a.combinedPdf) {
        const placed = await Promise.all(a.combinedPdf.map(async (nodeId: string) => { assertNode(doc, nodeId); const box = await ctx.worker.rect(nodeId); if (!box) throw Error(`Node has no rendered box: ${nodeId}`); return { id: nodeId, box }; }));
        placed.sort((x, y) => x.box.y - y.box.y || x.box.x - y.box.x);
        const bytes = await ctx.worker.combinedPdf(placed.map(item => item.id));
        const path = await saveExport(ctx.file, 'pdf', bytes, ctx.signal);
        return resultFor(ctx.file, { path, nodeIds: placed.map(item => item.id), pages: placed.length, bytes: bytes.length });
      }
      const page = a.pageId ?? deps.focus.pageFor(ctx.file, ctx.sessionId) ?? firstPage(doc)?.id;
      // Handoff rows are a package written by export_handoff, not a rendered image.
      const saved = (node: Node) => (node.exports ?? []).filter((item): item is typeof item & { format: Exclude<typeof item.format, 'handoff'> } => item.format !== 'handoff');
      const selected: Record<string, z.infer<typeof exportSetting>[]> = a.nodes === 'nodes-with-exports-only' ? Object.fromEntries(Object.values(doc.nodes).filter(node => {
        let top = node; while (doc.nodes[top.parent]) top = doc.nodes[top.parent];
        return top.parent === page && saved(node).length > 0;
      }).map(node => [node.id, saved(node)])) : a.nodes;
      // Each file is written before the next one renders, so only one video is in memory. A failure takes back the files already written.
      const written: { nodeId: string; path: string; mime: string; bytes: number; missingMedia?: string[] }[] = [];
      try {
        for (const [nodeId, requested] of Object.entries(selected)) {
          const node = assertNode(doc, nodeId);
          const settings: (z.infer<typeof exportSetting> & { seconds?: number })[] = requested.length ? requested : saved(node).length ? saved(node) : [{ format: a.type === 'video' ? 'mp4' : 'png', scale: '1x' }];
          for (const setting of settings) {
            if (setting.format === 'avif') throw Error('AVIF export is unavailable in this Chrome build.');
            if (setting.format === 'svg' && node.type !== 'svg') throw Error('SVG export requires an SVG node');
            const box = await ctx.worker.rect(nodeId);
            if (!box || box.width <= 0 || box.height <= 0) throw Error(`Node has no rendered box: ${nodeId}`);
            const [, number, unit] = /^([0-9]+(?:\.[0-9]+)?)([xwhp])$/.exec(setting.scale)!;
            const amount = Number(number), scale = unit === 'x' ? amount : unit === 'w' ? amount / box.width : unit === 'h' ? amount / box.height : amount / Math.min(box.width, box.height);
            if (!Number.isFinite(scale) || scale <= 0 || scale * Math.max(box.width, box.height) > 100_000) throw Error('Export scale is out of range');
            const output = setting.format === 'mp4' || setting.format === 'webm' ? await ctx.worker.record(nodeId, setting.format, scale, setting.durationSeconds ?? setting.seconds ?? videoSeconds(doc, nodeId)) : await ctx.worker.capture(nodeId, setting.format as 'png' | 'jpg' | 'webp' | 'pdf' | 'svg', scale, { transparent: true, includeOverflow: true });
            written.push({ nodeId, path: await saveExport(ctx.file, setting.format, output.bytes, ctx.signal), mime: output.mime, bytes: output.bytes.length, ...('missingMedia' in output && output.missingMedia ? { missingMedia: output.missingMedia } : {}) });
            ctx.signal.throwIfAborted();
          }
        }
      } catch (error) { await Promise.all(written.map(item => rm(item.path, { force: true }))); throw error; }
      return resultFor(ctx.file, written);
    }, ctx.signal, () => { void ctx.worker.interrupt?.(); });
  });

  add('export_handoff', 'export', 'read', 'Freeze one board (`nodeId`) or many boards (`nodeIds`) into a single folder for porting (pass format: "shadcn" for Tailwind v4 / shadcn/ui, "tailwind", or "inline-styles").', z.object({ ...file, nodeId: id.optional(), nodeIds: z.array(id).min(1).max(60).optional(), format: z.enum(['inline-styles', 'tailwind', 'shadcn']).default('inline-styles') }), async (a, ctx) => {
    if (Boolean(a.nodeId) === Boolean(a.nodeIds)) throw Error('Provide either nodeId or nodeIds');
    const fileDir = deps.files.path(ctx.file);
    const captureBoard = async (doc: Doc, nid: string, tokenMap?: Map<string, string>) => {
      const jsx = getJsx(doc, nid, await sanitized(doc, nid, ctx.worker), { includeNodeIds: true, includeRootPositioning: false, includeTokens: false, format: a.format === 'shadcn' ? 'tailwind' : a.format, tokenMap, pretty: true });
      const box = await ctx.worker.rect(nid).catch(() => null);
      let screenshot: Uint8Array | string = 'no renderer was available';
      if (box && box.width > 0 && box.height > 0) {
        try { screenshot = (await ctx.worker.capture(nid, 'png', 1)).bytes; }
        catch (error) { screenshot = `capture failed (${(error as Error).message})`; }
      }
      return { nodeId: nid, jsx, measured: box ?? undefined, screenshot };
    };
    const readAsset = handoffAssetReader(deps.assets, fileDir);
    const fontSource = (family: string) => deps.fonts.info(family).then(info => info.source, () => undefined);
    const baseName = stripDocumentSuffix(ctx.file);

    if (a.nodeIds) {
      const uniqueIds = [...new Set(a.nodeIds as string[])];
      const built = await ctx.entry.store.run(async doc => {
        uniqueIds.forEach(nid => assertNode(doc, nid));
        const tokenMap = a.format === 'shadcn' ? formatShadcnTokensCss(Object.entries(doc.tokens), doc.tokenMeta, undefined, doc.themes).map : undefined;
        const boards = [];
        for (const nid of uniqueIds) {
          ctx.signal.throwIfAborted();
          boards.push(await captureBoard(doc, nid, tokenMap));
        }
        const rev = ctx.entry.store.rev;
        return { name: baseName, rev, ...await buildBatchHandoff({ doc, boards, file: baseName, fileId: ctx.file, rev, format: a.format, exportedAt: new Date().toISOString(), readAsset, fontSource }) };
      }, ctx.signal, () => { void ctx.worker.interrupt?.(); });
      const folder = await writeHandoff(deps.assets, fileDir, built.name, built.rev, built.files, ctx.signal);
      return resultFor(ctx.file, { path: folder, boards: built.boards, files: Object.keys(built.files).sort(), rev: built.rev, notes: built.notes, assets: built.assets, warnings: built.warnings });
    }

    const built = await ctx.entry.store.run(async doc => {
      const node = assertNode(doc, a.nodeId);
      const tokenMap = a.format === 'shadcn' ? formatShadcnTokensCss(Object.entries(doc.tokens), doc.tokenMeta, undefined, doc.themes).map : undefined;
      const captured = await captureBoard(doc, a.nodeId, tokenMap);
      const rev = ctx.entry.store.rev;
      return { name: node.name, rev, ...await buildHandoff({ doc, nodeId: a.nodeId, file: baseName, fileId: ctx.file, rev, jsx: captured.jsx, format: a.format, exportedAt: new Date().toISOString(), measured: captured.measured, screenshot: captured.screenshot, readAsset, fontSource }) };
    }, ctx.signal, () => { void ctx.worker.interrupt?.(); });
    const folder = await writeHandoff(deps.assets, fileDir, built.name, built.rev, built.files, ctx.signal);
    return resultFor(ctx.file, { path: folder, files: Object.keys(built.files).sort(), rev: built.rev, notes: built.notes, assets: built.assets, warnings: built.warnings });
  }, args => typeof args.nodeId === 'string' ? [args.nodeId] : Array.isArray(args.nodeIds) ? args.nodeIds as string[] : []);

  add('import_tokens', 'tokens', 'write', 'Parse CSS :root, .dark, [data-theme], or Tailwind @theme tokens into the file (optionally binding matching raw values).', z.object({ ...file, css: z.string().min(1).max(500_000), bind: z.boolean().optional() }), async (a, ctx) => {
    const parsed = parseCssTokens(a.css);
    if (!parsed.tokens.length) return resultFor(ctx.file, { imported: 0, rev: ctx.entry.store.rev, warnings: parsed.warnings });
    let bound = {};
    const themeNames = Object.keys(parsed.themes);
    const commit = await ctx.commit(async doc => {
      const set = Object.fromEntries(parsed.tokens.map(token => [token.name, token.value]));
      const meta = Object.fromEntries(parsed.tokens.filter(token => token.type).map(token => [token.name, { type: token.type }]));
      const op = parseOperation('setTokens', { set, ...(Object.keys(meta).length ? { meta } : {}), ...(themeNames.length ? { themes: parsed.themes } : {}) }, ctx.actor);
      if (!a.bind) return op;
      const working = structuredClone(doc);
      applyOperation(working, op);
      const binding = bindOps(working, Object.keys(set), ctx.actor); bound = binding.result;
      return binding.ops.length ? { name: 'batch', args: { operations: [op, ...binding.ops] } } : op;
    }, undefined, { clonePlan: false });
    return resultFor(ctx.file, { imported: parsed.tokens.length, names: parsed.tokens.map(token => token.name), ...(themeNames.length ? { themes: themeNames } : {}), rev: commit.rev, ...bound, ...(parsed.warnings.length ? { warnings: parsed.warnings } : {}) });
  });

  add('search_icons', 'read', 'read', 'Search local SVG icons for write_html. Defaults to outline (Lucide first). Use style or prefix to keep a consistent family. Explicit unknown packs or IDs can use Iconify when no style is locked.', z.object({ query: z.string().min(1).max(200).optional(), icons: z.array(z.string().min(1).max(120)).min(1).max(60).optional(), prefix: z.string().min(1).max(40).optional(), style: z.enum(iconStyles).optional(), limit: z.number().int().min(1).max(30).default(8), size: z.number().int().min(8).max(512).optional(), includeSvg: z.boolean().optional() }), async (a, ctx) => {
    if (!deps.icons) throw Error('Icon search is unavailable.');
    const found = await withAbort(deps.icons.lookup({ query: a.query, icons: a.icons, prefix: a.prefix, style: a.style, limit: a.limit, size: a.size, includeSvg: a.includeSvg }, ctx.signal), ctx.signal);
    return resultFor('workspace', found);
  });

  add('compare_url', 'check', 'check', 'Compare a designed board against a live URL screenshot using pixelmatch and return diff metrics plus diff image.', z.object({ ...file, nodeId: id, url: z.string().max(2048), width: z.number().int().min(320).max(3840).optional(), height: z.number().int().min(100).max(16_000).optional() }), async (a, ctx) => {
    const board = await ctx.entry.store.run(async doc => {
      assertNode(doc, a.nodeId);
      const box = await ctx.worker.rect(a.nodeId);
      if (!box || box.width <= 0 || box.height <= 0) throw Error(`Node has no rendered box: ${a.nodeId}`);
      const shot = await ctx.worker.capture(a.nodeId, 'png', 1);
      return { box, bytes: shot.bytes };
    }, ctx.signal, () => { void ctx.worker.interrupt?.(); });
    const targetWidth = a.width ?? Math.max(320, Math.min(3840, Math.round(board.box.width)));
    const targetHeight = a.height ?? Math.max(100, Math.min(16_000, Math.round(board.box.height)));
    const live = await deps.workers.captureUrl(a.url, targetWidth, targetHeight);
    const diff = pixelDiffPng(board.bytes, live.bytes);
    const boardSize = imageDimensions(board.bytes)!;
    const urlSize = imageDimensions(live.bytes)!;
    const sizeMismatch = boardSize.width !== urlSize.width || boardSize.height !== urlSize.height;
    const image = typeof ctx.worker.encodeImage === 'function'
      ? await ctx.worker.encodeImage(diff.diffPng, 'webp', 1200).catch(() => null)
      : null;
    return {
      ...resultFor(ctx.file, {
        nodeId: a.nodeId, url: a.url, boardSize, urlSize, sizeMismatch,
        ...(sizeMismatch ? { warnings: [`Size mismatch: reference ${boardSize.width}x${boardSize.height} vs live ${urlSize.width}x${urlSize.height}. Pixel diff uses transparent padding.`] } : {}),
        diffPct: diff.diffPct, diffPixels: diff.diffPixels, totalPixels: diff.totalPixels,
        ...(image && (image.width !== diff.width || image.height !== diff.height) ? { diffImageSize: { width: image.width, height: image.height } } : {}),
      }),
      images: [image ? { data: image.data, mimeType: image.mimeType } : { data: Buffer.from(diff.diffPng).toString('base64'), mimeType: 'image/png' }],
    };
  }, targets('nodeId'));

  add('import_paper', 'write', 'write', 'Import a Paper JSX/HTML export or Paper JSON backup into the current file (tokens + pages/boards).', z.object({ ...file, content: z.string().min(1).max(5_000_000), pageId: id.optional() }), async (a, ctx) => {
    const parsed = parsePaperExport(a.content);
    const warnings = [...parsed.warnings];
    const tokenEntries = Object.entries(parsed.tokens);
    const pages = parsed.pages.length ? parsed.pages : parsed.html.trim() ? [{ name: 'Imported', html: parsed.html }] : [];
    const NOOP = Symbol('noop');
    let createdCount = 0;
    if (tokenEntries.length || pages.some(spec => spec.html.trim())) {
      // One commit for tokens and every page: a refused page (stale pageId, bad HTML) leaves the file and its revision untouched.
      try {
        const commit = await ctx.commit(async doc => {
          const working = structuredClone(doc);
          const ops: Operation[] = [];
          const push = (op: Operation) => { applyOperation(working, op); ops.push(op); };
          if (tokenEntries.length) push(parseOperation('setTokens', { set: parsed.tokens }, ctx.actor));
          for (let i = 0; i < pages.length; i++) {
            const spec = pages[i];
            if (!spec.html.trim()) continue;
            let parent = i === 0 ? pageOf(working, ctx.file, a.pageId) : undefined;
            if (!parent) {
              const before = new Set(Object.keys(working.pages));
              push(parseOperation('addPage', { name: spec.name || `Page ${before.size + 1}` }, ctx.actor));
              parent = Object.keys(working.pages).find(pageId => !before.has(pageId))!;
            }
            const imported = await importHtml(working, spec.html, { parent, mode: 'insert-children' }, { normalize: ctx.worker.normalize, assets: deps.assets, fileDir: deps.files.path(ctx.file), signal: ctx.signal, lenient: true });
            warnings.push(...imported.warnings);
            if (imported.nodes.length) {
              const existingRects = await boardLayoutRects(working, parent, ctx.worker);
              const boards = imported.nodes.every(node => node.type === 'frame')
                ? imported.nodes
                : [{ type: 'frame' as const, name: spec.name || 'Imported', styles: [['width', '1440px'] as [string, string], ['height', 'fit-content'] as [string, string]], children: imported.nodes }];
              const placed = boards.map(node => {
                const width = authoredPx(node.styles, 'width') ?? FALLBACK_BOARD_WIDTH;
                const height = authoredPx(node.styles, 'height') ?? FALLBACK_BOARD_HEIGHT;
                const { x, y } = placeNextBoard(existingRects, { width, height });
                existingRects.push({ x, y, width, height });
                const clean = node.styles.filter(([prop]) => prop !== 'position' && prop !== 'left' && prop !== 'top');
                return { ...node, styles: [...clean, ['position', 'absolute'] as [string, string], ['left', `${x}px`] as [string, string], ['top', `${y}px`] as [string, string]] };
              });
              push({ name: 'insertNodes', args: { parent, nodes: placed } });
            }
          }
          if (!ops.length) throw NOOP;
          return ops.length === 1 ? ops[0] : { name: 'batch', args: { operations: ops } };
        }, undefined, { clonePlan: false });
        createdCount = commit.created.length;
      } catch (error) { if (error !== NOOP) throw error; }
    }
    return resultFor(ctx.file, { kind: parsed.kind, tokensImported: tokenEntries.length, pagesImported: pages.length, createdCount, rev: ctx.entry.store.rev, warnings });
  });

  const reportDrafts = new Map<string, { title: string; body: string; logs?: string; includeLogs: boolean }>();
  add('report_issue', 'support', 'write', 'Draft or file a chort bug or feature report. Call with confirmed: false first, show the draft to the user, then pass draftId with confirmed: true after approval. Never include secrets or private design content.', z.object({
    title: z.string().min(4).max(120),
    description: z.string().min(10).max(4000),
    kind: z.enum(['bug', 'feature']).default('bug'),
    steps: z.string().max(2000).optional(),
    toolName: z.string().max(100).optional(),
    errorMessage: z.string().max(1000).optional(),
    includeLogs: z.boolean().default(false),
    destination: z.enum(['github', 'private']).default('github'),
    confirmed: z.boolean().default(false),
    draftId: z.string().max(64).optional(),
  }), async (a, ctx) => {
    const home = homedir();
    const clean = (value?: string) => value?.split(home).join('~');
    const title = clean(a.title)!.trim();
    const logs = a.includeLogs ? (deps.reportLogs ?? recentLogs)().slice(-4000) : undefined;
    const body = formatIssueMarkdown({
      description: clean(a.description)!,
      steps: clean(a.steps),
      toolName: clean(a.toolName),
      errorMessage: clean(a.errorMessage),
      system: deps.system,
      client: ctx.actor?.name,
      logs,
    });
    const labels = [a.kind === 'bug' ? 'bug' : 'enhancement', 'agent-reported'];
    const githubUrl = githubIssueUrl({ title, body, labels });
    if (!a.confirmed) {
      const draftId = crypto.randomUUID().slice(0, 12);
      if (reportDrafts.size >= 64) reportDrafts.delete(reportDrafts.keys().next().value!);
      reportDrafts.set(draftId, { title, body, logs, includeLogs: a.includeLogs });
      return resultFor('workspace', {
        status: 'confirmation_required',
        destination: a.destination,
        draftId,
        title,
        labels,
        body,
        githubUrl,
        // GitHub filing is the user opening githubUrl, so only the private send needs a follow-up call; the draft holds the rest.
        ...(a.destination === 'private' ? { next: [{ tool: 'report_issue', args: { title: a.title, description: a.description, destination: 'private', confirmed: true, draftId } }] } : {}),
        instruction: a.destination === 'private' ? 'Show this draft to the user and ask for permission before filing. Never file without explicit approval.' : 'Show this draft to the user; they file it by opening githubUrl under their own account.',
      });
    }
    if (a.destination === 'private') {
      const saved = a.draftId ? reportDrafts.get(a.draftId) : undefined;
      if (!saved) throw Error('Call report_issue with confirmed: false first, show the draft to the user, and pass the returned draftId after approval');
      reportDrafts.delete(a.draftId!);
      const system = deps.system ?? { version: '0.0.0', commit: 'unknown', os: process.platform, arch: process.arch };
      const { ref } = await (deps.reportSend ?? sendReport)({ text: `${saved.title}\n\n${saved.body}`.slice(0, 5000), logs: saved.includeLogs }, system, saved.logs ?? '');
      return resultFor('workspace', { status: 'submitted', destination: 'private', ref, note: 'Private report sent to chort maintainers.' });
    }
    return resultFor('workspace', {
      status: 'ready_to_submit',
      destination: 'github',
      title,
      labels,
      body,
      githubUrl,
      instruction: 'Share githubUrl with the user so they can review and submit the public GitHub issue under their own account.',
    });
  });

  return { tools, call };
}
