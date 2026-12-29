import type { FileInfo } from './types.ts';
import { z } from 'zod';

export const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
export const sourcePath = z.string().max(1024).refine(path =>
  path.split('/').every(part => !!part && !part.startsWith('.') && !/[\\:\x00-\x1f?#]/.test(part)));
export const viewport = z.object({ width: z.int().min(320).max(3840), height: z.int().min(1).max(8000) });
const selector = z.string().min(1).max(512);
export const stepsSchema = z.array(z.union([
  z.strictObject({ hover: selector }), z.strictObject({ click: selector }), z.strictObject({ focus: selector }),
  z.strictObject({ key: z.string().min(1).max(40) }), z.strictObject({ at: z.int().min(0).max(10000) }),
])).max(32);
const boardLink = z.object({ to: id, label: z.string().min(1).max(60).optional() });
export const DRIFT_THRESHOLD_PCT = 15;
export const acceptedDrift = z.object({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/), reason: z.string().trim().min(1).max(500) });
export const originSchema = z.object({
  file: z.string().min(1).max(1024),
  nodeId: z.string().min(1).max(128),
  nodeName: z.string().min(1).max(200).optional(),
  rev: z.int().nonnegative(),
  portId: id.optional(),
  seeded: z.boolean().optional(),
  acceptedDrift: acceptedDrift.optional(),
});
export type Origin = z.infer<typeof originSchema>;
const board = z.object({
  id, name: z.string().min(1), module: sourcePath, export: z.string().regex(/^[A-Za-z_$][\w$]*$/),
  group: z.string().optional(), variant: z.string().optional(),
  parent: id.optional(), via: z.string().min(1).max(60).optional(),
  links: z.array(boardLink).max(16).optional(),
  viewports: z.array(viewport).min(1).max(24), states: z.record(id, stepsSchema).optional(),
  origin: originSchema.optional(),
});
const systemElement = z.object({
  id, name: z.string().min(1), group: z.string().min(1).max(60).optional(),
  module: sourcePath, export: z.string().regex(/^[A-Za-z_$][\w$]*$/),
  source: sourcePath.optional(), height: z.int().min(24).max(1200).optional(),
  states: z.record(id, stepsSchema).optional(),
  origin: originSchema.optional(),
});
const systemComponent = z.object({
  id, name: z.string().min(1), group: z.string().min(1).max(60).optional(),
  module: sourcePath, export: z.string().regex(/^[A-Za-z_$][\w$]*$/),
  source: sourcePath.optional(),
  widths: z.array(z.int().min(320).max(3840)).min(1).max(6).optional(),
  height: z.int().min(24).max(1600).optional(),
  states: z.record(id, stepsSchema).optional(),
  origin: originSchema.optional(),
});
const systemSchema = z.object({
  elements: z.array(systemElement).max(128).optional(),
  components: z.array(systemComponent).max(128).optional(),
});
// Astro files several pages import: the page layout and Draft mains' components. hash is what Chort last wrote, so later edits show.
const sharedFile = z.object({
  key: z.string().min(1).max(1200),
  path: z.string().regex(/^src\/(?:components\/chort|layouts)\/[A-Za-z][A-Za-z0-9]*\.astro$/),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  props: z.array(z.string().regex(/^[A-Za-z_$][\w$]*$/)).max(256),
  states: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)).max(64),
  boards: z.array(id).max(512),
});
export const manifestSchema = z.object({ version: z.literal(1), linkedRoot: id.optional(), boards: z.array(board).max(512), system: systemSchema.optional(),
  shared: z.array(sharedFile).max(1024).optional() })
  .refine(m => !m.shared || new Set(m.shared.map(s => s.key)).size === m.shared.length && new Set(m.shared.map(s => s.path)).size === m.shared.length, 'Duplicate shared file')
  .refine(m => new Set(m.boards.map(b => b.id)).size === m.boards.length, 'Duplicate board ID')
  .refine(m => !m.system?.elements || new Set(m.system.elements.map(e => e.id)).size === m.system.elements.length, 'Duplicate system element ID')
  .refine(m => !m.system?.components || new Set(m.system.components.map(c => c.id)).size === m.system.components.length, 'Duplicate system component ID')
  .refine(m => {
    const els = m.system?.elements ?? [], cmps = m.system?.components ?? [];
    return new Set([...els.map(e => e.id), ...cmps.map(c => c.id)]).size === els.length + cmps.length;
  }, 'Duplicate system ID across elements and components');
export type Manifest = z.infer<typeof manifestSchema>;
export type Board = z.infer<typeof board>;
export type SystemElement = z.infer<typeof systemElement>;
export type SystemComponent = z.infer<typeof systemComponent>;
export type Steps = z.infer<typeof stepsSchema>;

export type SystemItemUsage = {
  id: string;
  kind: 'element' | 'component';
  source?: string;
  usedBy: string[];
  composes: string[];
  missingSource?: boolean;
};
export type UnregisteredRepeat = {
  source: string;
  usedBy: string[];
  suggestedKind: 'element' | 'component';
};
export type LayerViolation = {
  file: string;
  target: string;
  rule: 'layer-violation' | 'cross-board-import';
};
export type AstroComponentUsage = {
  source: string;
  kind: 'element' | 'component';
  usedBy: string[];
};
export type SystemUsage = {
  items: Record<string, SystemItemUsage>;
  unregisteredRepeats: UnregisteredRepeat[];
  unusedItems: string[];
  layerViolations?: LayerViolation[];
  orphanModules?: string[];
  astroComponents?: AstroComponentUsage[];
};

type Project = { file: string };
type View = z.infer<typeof viewport>;
export type Target = { boardId: string; source: string; instanceHint?: number };
type Edit = { prop: string; from: string; to: string };
export type ReviewChange = Edit & { index: number; nodeId: string; name: string; requested: boolean };
// A framed region: x/y are relative to the anchor element's top-left, like a pin offset, so it follows zoom, scroll and reload.
// page is the same corner in document coordinates at viewport; inside lists the outermost sources the frame covers (bounded).
export type CodeArea = { x: number; y: number; width: number; height: number; page: { x: number; y: number }; viewport: View; inside: Omit<Target, 'boardId'>[] };
// state is what the board or System card was showing: a declared state's name, or a forced one such as hover.
export type Thread = Target & { call?: FrameCall; sourceHash?: string; id: string; offset: { x: number; y: number }; area?: CodeArea; state?: string; status: 'open' | 'resolved'; messages: { text: string; at: string }[]; edit?: Edit };
type Inspect = Project & { boardId?: string; width?: number; height?: number; state?: string; steps?: Steps };
type Call<P,R> = { params: P; result: R };
type ThumbSize = { width: number; height: number };
type Layout = Project & { shared?: Manifest['shared']; trusted: boolean; unlinked?: boolean; boards: (Board & { row: number; columns: View[] })[]; system?: Manifest['system']; systemUsage?: SystemUsage; boardThumbs?: Record<string, string>; boardThumbSizes?: Record<string, ThumbSize>; portRefs?: Record<string, string> };
// changes: the last source files changed on disk, by whoever wrote them.
export type Status = { revision?: number; changes?: { revision: number; path: string }[]; running: boolean; origin: string | null; error: string | null };
export type CodeToken = { name: string; theme?: string; value: string; group: 'Colors' | 'Radius' | 'Type' | 'Spacing' | 'Motion' | 'Other'; uses: number };
export type ControlSample = {
  kind: 'button' | 'field' | 'badge' | 'component' | 'disclosure' | 'link';
  label: string; variant: string; states: string[];
};
export type OutlineNode = { sample?: ControlSample; source: string; tag: string; label: string; depth: number; instanceHint: number };
export type FrameRect = { x: number; y: number; width: number; height: number };
// The JSX call that rendered the picked element's component: where it is, the caller file's rendered hash, and how many live instances share it.
export type FrameCall = { source: string; hash: string; count: number };
export type LayerInfo = { tag: string; width: number; height: number; states: string[] };
export type FramePick = { layer?: LayerInfo; content?: {value:string; expression:string | null}; editable?: boolean; hash?: string; offset?: {x:number;y:number}; source: string; instanceHint: number; rect: FrameRect; styles: Record<string,string>; tokens: Record<string,string>; call?: FrameCall };
type PatchResult = { conflict: true } | { conflict: false; hash: string; uses?: number; revert?: string };
export type PropRefusal = 'stale' | 'computed' | 'ambiguous' | 'repeated' | 'unregistered';
// value is the literal in source; a blocked prop is read-only and keeps its expression for display.
export type PropLiteral = boolean | string | number;
export type PropValue = PropLiteral | PropLiteral[];
export type PropScalar = { kind: 'boolean' | 'string' | 'number' | 'enum'; options?: (string | number)[] };
export type CallProp = {
  name: string; kind: PropScalar['kind'] | 'array' | 'unsupported'; options?: PropScalar['options']; item?: PropScalar;
  optional?: boolean; value?: PropValue; expression?: string; blocked?: 'computed' | 'ambiguous' | 'unsupported';
};
export type CallProps = { conflict: true; reason: PropRefusal } | { conflict: false; hash: string; component: { id: string; name: string; kind: 'element' | 'component' }; repeated: boolean; props: CallProp[] };
type MountInfo = { id: string; url: string; mountId: string; frame: string };
export type PromoteMode = 'board' | 'element' | 'component' | 'pin';
export type PromoteResult = {
  root: string;
  file: string;
  created: boolean;
  items: { id: string; kind: PromoteMode; module?: string; portId: string; threadId?: string }[];
  tokensAdded: number;
  assetsCopied: number;
  warnings: string[];
};
// What a promote would write, computed by the same code that writes it. id guards a stale preview: pass it back as `expect`.
export type PromotePlan = {
  existing?: Implementation[];
  id: string;
  source: { file: string; rev: number };
  destination: { file: string; created: boolean; root: string; linked: boolean };
  mode: PromoteMode;
  items: { nodeId: string; name: string; id: string; module?: string; portId: string; width?: number; height?: number; board?: { id: string; name: string } }[];
  files: { path: string; where: 'repo' | 'project'; change: 'create' | 'modify'; starter?: true }[];
  assets: { path: string; bytes: number; state: 'copy' | 'exists' | 'packet' }[];
  tokens: { policy: 'astro' | 'merge' | 'packet' | 'none'; count: number; added: number };
  warnings: string[];
};
export type Implementation = { file: string; id: string; name: string; kind: Exclude<PromoteMode, 'pin'>; module: string; nodeId: string; rev: number };
export type HandoffContext = { sourceFile: string; rev: number; drafts: { nodeId: string; name: string; page: string; returnTo?: { file: string; boardId: string } }[]; implementations: Implementation[] };
type PromoteParams = { framework?: 'astro' | 'react'; sourceFile: string; nodeIds?: string[]; target?: { file: string; mode?: PromoteMode; targetBoardId?: string }; name?: string; includeTokens?: boolean };
export type ReviewResult = {
  errors: string[];
  findings: { rule: string; detail: string; heuristic?: boolean }[];
  portDrift?: { diffPct: number; worstRegion?: FrameRect; fingerprint: string; accepted?: string };
};
export type CheckRun = View & { state?: string; reference?: boolean; errors: number; findings: number };
export type CheckedTarget = ReviewResult & { runs: CheckRun[]; skippedStates: string[] };
export type RepoCandidate = { plan: string; module: string; export: string; name: string; reasons: string[]; wrapper?: { path: string; code: string; exists: boolean } };
// A folder outside the linked app that the app imports as a local package. Approved by path and folder identity.
export type LocalPackage = { root: string; identity: string };
export type RepoSetup = {
  root: string; identity: string; name: string;
  blockers: string[]; limits: string[];
  deps: { ready: boolean; command: string; auto: boolean };
  existing: { file: string; name: string }[];
  packages: (LocalPackage & { name: string })[];
  // Set when a project already linked to this folder may not run every package above.
  unapproved?: true;
  candidates: RepoCandidate[]; truncated: boolean;
  // What the project option would run, read from disk without running it.
  project?: { config: string | null; packages: string[] };
};
// Offered only for a trusted Astro project: what it runs now, and the folder and site code the project option would run.
export type ProjectMode = { project: boolean; root: string; identity: string; config: string | null; packages: string[] };
export type ImpactBaseline = { source: string; rev: string; at: string; replays: number; skipped: number };
// boards are known consumers; uncovered lists importers that no board or system preview renders.
export type EditScope = {
  source: string;
  item?: { id: string; kind: 'element' | 'component'; name: string };
  boards: string[];
  uncovered: string[];
  coverage: 'known' | 'partial' | 'unknown';
  replays: number;
  skipped: number;
  baseline?: ImpactBaseline;
};
export type SelectionContext = Target & { hash?: string; rect?: FrameRect; call?: FrameCall; threadId?: string; area?: CodeArea;
  stale?: boolean; unverified?: boolean; sourceLine?: string; callLine?: string; props?: CallProps; scope?: EditScope; callScope?: EditScope };
export type ImpactShot = {
  boardId: string; viewport: View; state?: string;
  diffPct: number; diffPixels: number; region?: FrameRect;
  before?: string; after?: string; error?: string;
};
export type ImpactReport = { rev: string; shots: ImpactShot[] };
type CheckResult = {
  ok: boolean; rev: string; runnerRevision?: number; scope: 'quick' | 'final' | 'custom'; diagnostics: string; validation?: string;
  lint: { file: string; line: number; rule: string; message?: string }[];
  conventions?: { file: string; line: number; rule: string; message?: string }[];
  boards: (CheckedTarget & { boardId: string })[];
  elements?: (CheckedTarget & { elementId: string })[];
  components?: (CheckedTarget & { componentId: string })[];
  coverage?: { unregisteredRepeats: UnregisteredRepeat[]; unusedItems: string[]; layerViolations?: LayerViolation[]; orphanModules?: string[] }; seeded?: string[]; linked?: true;
};
export type CodeMethods = {
  'code/create': Call<{ name: string },FileInfo>;
  'code/setup-inspect': Call<{ root: string },RepoSetup>;
  'code/setup-open': Call<{ astro?: boolean; project?: boolean; plan: string; root: string; identity: string; module: string; export: string; wrapper?: boolean; install?: boolean; trust: true },{ file: string; wrote: string[]; installed: boolean }>;
  'code/setup-packages': Call<{ root: string; identity: string; packages: LocalPackage[] },{ files: string[] }>;
  'code/open': Call<Project,Project & { trusted: boolean; manifest: Manifest; projectMode?: ProjectMode; systemUsage?: SystemUsage; thumb: string | null; boardThumbs?: Record<string, string>; boardThumbSizes?: Record<string, ThumbSize>; portRefs?: Record<string, string>; folder: string; packages: number | null }>;
  'code/promote': Call<PromoteParams & { expect?: string },PromoteResult>;
  'code/promote-preview': Call<PromoteParams,PromotePlan>;
  'code/handoff': Call<{ sourceFile: string },HandoffContext>;
  'code/origin': Call<Project & { id: string; action: 'status' | 'refresh' | 'clear-seeded' | 'unlink' | 'accept-drift' | 'diff' | 'request'; offset?: number; changes?: number[]; review?: string; rev?: string; accept?: z.infer<typeof acceptedDrift> },{ ok: true; origin?: Origin; review?: string; changes?: ReviewChange[]; next?: string; task?: string; offset?: number; warnings?: string[]; total?: number; nextOffset?: number; created?: number; skipped?: number; threads?: Thread[] }>;
  'code/to-canvas': Call<Project & { boardId: string; targetFile?: string; name?: string; width?: number; height?: number; state?: string },{ file: string; nodeIds: string[]; warnings: string[] }>;
  'code/trust': Call<Project & { trusted?: boolean; astro?: boolean; project?: boolean },{ trusted: boolean }>;
  'code/project-mode': Call<Project & { project: boolean; identity: string },{ project: boolean }>;
  'code/link': Call<Project & { root: string },{ linkedRoot: string; root: string; packages?: string[] }>;
  'code/boards': Call<Partial<Project>,Layout | FileInfo[]>;
  'code/layout': Call<Project,Layout>;
  'code/start': Call<Project,{ origin: string; boards: MountInfo[]; elements?: MountInfo[]; components?: MountInfo[] }>;
  'code/status': Call<Project,Status>;
  'code/stop': Call<Project,Status>;
  'code/restart': Call<Project,Status>;
  'code/selection': Call<Project & Partial<Target> & { hash?: string; rect?: FrameRect; threadId?: string; call?: FrameCall },SelectionContext | null>;
  'code/anchors': Call<Project & { nodes: { source: string; hash?: string }[] },({ source: string; hash: string } | null)[]>;
  'code/comments': Call<Project & { boardId?: string },Thread[]>;
  'code/comment': Call<Project & Target & { call?: FrameCall; sourceHash?: string; text: string; offset?: { x: number; y: number }; area?: CodeArea; state?: string; edit?: Edit },Thread>;
  'code/reply': Call<Project & { id: string; text: string },Thread>;
  'code/resolve': Call<Project & { id: string; resolved?: boolean },Thread>;
  'code/delete-comment': Call<Project & { id: string },Thread>;
  'code/text': Call<Project & { source: string; hash: string; text: string },PatchResult>;
  'code/style': Call<Project & { source: string; prop?: string; value?: string; hash: string; revert?: string },PatchResult>;
  'code/props': Call<Project & { source: string; hash: string },CallProps>;
  'code/prop': Call<Project & { source: string; hash: string; name?: string; value?: PropValue; reset?: boolean; instances?: number; revert?: string },PatchResult & { reason?: PropRefusal }>;
  'code/tokens': Call<Project,{ hash: string; source?: string; tokens: CodeToken[] }>;
  'code/token': Call<Project & { name: string; theme?: string; value: string; hash?: string },PatchResult>;
  'code/capture': Call<Inspect & { boardId: string; threadId?: string; format?: 'png' | 'webp'; fullPage?: boolean; inline?: boolean; reference?: boolean },{ boardId: string; path: string; rev: string; viewport: View; steps: Steps; mime: string; fullPage?: boolean; data?: string }>;
  'code/drift': Call<Project & { id: string; rev: string; fingerprint: string },{
    draft: string; implementation: string; draftCrop: string; implementationCrop: string }>;
  'code/impact': Call<Project & { source: string },EditScope>;
  'code/compare': Call<Project & { source?: string; baseline?: boolean },{ baseline: ImpactBaseline; report?: ImpactReport }>;
  'code/check': Call<Inspect & { final?: boolean }, CheckResult>;
  'code/finish': Call<Project & { boardId: string }, CheckResult & { quality?: { format: { ok: boolean; diagnostics?: string }; build?: { ok: boolean; diagnostics?: string } } }>;
};
