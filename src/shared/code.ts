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
export const originSchema = z.object({
  file: z.string().min(1).max(1024),
  nodeId: z.string().min(1).max(128),
  nodeName: z.string().min(1).max(200).optional(),
  rev: z.int().nonnegative(),
  portId: id.optional(),
  seeded: z.boolean().optional(),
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
  source: sourcePath.optional(), height: z.int().min(80).max(1200).optional(),
  states: z.record(id, stepsSchema).optional(),
  origin: originSchema.optional(),
});
const systemComponent = z.object({
  id, name: z.string().min(1), group: z.string().min(1).max(60).optional(),
  module: sourcePath, export: z.string().regex(/^[A-Za-z_$][\w$]*$/),
  source: sourcePath.optional(),
  widths: z.array(z.int().min(320).max(3840)).min(1).max(6).optional(),
  height: z.int().min(80).max(1600).optional(),
  states: z.record(id, stepsSchema).optional(),
  origin: originSchema.optional(),
});
const systemSchema = z.object({
  elements: z.array(systemElement).max(128).optional(),
  components: z.array(systemComponent).max(128).optional(),
});
export const manifestSchema = z.object({ version: z.literal(1), linkedRoot: id.optional(), boards: z.array(board).max(512), system: systemSchema.optional() })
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
export type SystemUsage = {
  items: Record<string, SystemItemUsage>;
  unregisteredRepeats: UnregisteredRepeat[];
  unusedItems: string[];
  layerViolations?: LayerViolation[];
  orphanModules?: string[];
};

type Project = { file: string };
type View = z.infer<typeof viewport>;
export type Target = { boardId: string; source: string; instanceHint?: number };
type Edit = { prop: string; from: string; to: string };
export type Thread = Target & { id: string; offset: { x: number; y: number }; status: 'open' | 'resolved'; messages: { text: string; at: string }[]; edit?: Edit };
type Inspect = Project & { boardId?: string; width?: number; height?: number; state?: string; steps?: Steps };
type Call<P,R> = { params: P; result: R };
type ThumbSize = { width: number; height: number };
type Layout = Project & { trusted: boolean; boards: (Board & { row: number; columns: View[] })[]; system?: Manifest['system']; systemUsage?: SystemUsage; boardThumbs?: Record<string, string>; boardThumbSizes?: Record<string, ThumbSize>; portRefs?: Record<string, string> };
export type Status = { revision?: number; running: boolean; origin: string | null; error: string | null };
export type CodeToken = { name: string; value: string; group: 'Colors' | 'Radius' | 'Type' | 'Spacing' | 'Motion' | 'Other'; uses: number };
export type OutlineNode = { source: string; tag: string; label: string; depth: number; instanceHint: number };
export type FrameRect = { x: number; y: number; width: number; height: number };
export type FramePick = { content?: {value:string; expression:string | null}; editable?: boolean; hash?: string; offset?: {x:number;y:number}; source: string; instanceHint: number; rect: FrameRect; styles: Record<string,string>; tokens: Record<string,string> };
type PatchResult = { conflict: true } | { conflict: false; hash: string; uses?: number; revert?: string };
type MountInfo = { id: string; url: string; mountId: string; frame: string };
export type PromoteMode = 'board' | 'element' | 'component' | 'pin';
export type PromoteResult = {
  file: string;
  created: boolean;
  items: { id: string; kind: PromoteMode; module?: string; portId: string; threadId?: string }[];
  tokensAdded: number;
  assetsCopied: number;
  warnings: string[];
};
export type CodeMethods = {
  'code/create': Call<{ name: string },FileInfo>;
  'code/open': Call<Project,Project & { trusted: boolean; manifest: Manifest; systemUsage?: SystemUsage; thumb: string | null; boardThumbs?: Record<string, string>; boardThumbSizes?: Record<string, ThumbSize>; portRefs?: Record<string, string>; folder: string; packages: number | null }>;
  'code/promote': Call<{ sourceFile: string; nodeIds?: string[]; target?: { file: string; mode?: PromoteMode; targetBoardId?: string }; name?: string; includeTokens?: boolean },PromoteResult>;
  'code/origin': Call<Project & { id: string; action: 'refresh' | 'clear-seeded' | 'unlink' },{ ok: true; origin?: Origin }>;
  'code/to-canvas': Call<Project & { boardId: string; targetFile?: string; name?: string },{ file: string; nodeIds: string[]; warnings: string[] }>;
  'code/trust': Call<Project & { trusted?: boolean },{ trusted: boolean }>;
  'code/link': Call<Project & { root: string },{ linkedRoot: string; root: string }>;
  'code/boards': Call<Partial<Project>,Layout | FileInfo[]>;
  'code/layout': Call<Project,Layout>;
  'code/start': Call<Project,{ origin: string; boards: MountInfo[]; elements?: MountInfo[]; components?: MountInfo[] }>;
  'code/status': Call<Project,Status>;
  'code/stop': Call<Project,Status>;
  'code/restart': Call<Project,Status>;
  'code/selection': Call<Project & Partial<Target>,(Target & { hash: string }) | null>;
  'code/comments': Call<Project & { boardId?: string },Thread[]>;
  'code/comment': Call<Project & Target & { text: string; offset?: { x: number; y: number }; edit?: Edit },Thread>;
  'code/reply': Call<Project & { id: string; text: string },Thread>;
  'code/resolve': Call<Project & { id: string; resolved?: boolean },Thread>;
  'code/delete-comment': Call<Project & { id: string },Thread>;
  'code/text': Call<Project & { source: string; hash: string; text: string },PatchResult>;
  'code/style': Call<Project & { source: string; prop?: string; value?: string; hash?: string; revert?: string },PatchResult>;
  'code/tokens': Call<Project,{ hash: string; tokens: CodeToken[] }>;
  'code/token': Call<Project & { name: string; value: string; hash?: string },PatchResult>;
  'code/capture': Call<Inspect & { boardId: string; format?: 'png' | 'webp'; fullPage?: boolean; inline?: boolean },{ boardId: string; path: string; rev: string; viewport: View; steps: Steps; mime: string; fullPage?: boolean; data?: string }>;
  'code/check': Call<Inspect,{ ok: boolean; rev: string; diagnostics: string; lint: { file: string; line: number; rule: string; message?: string }[]; boards: { boardId: string; errors: string[]; findings: { rule: string; detail: string; heuristic?: boolean }[] }[]; elements?: { elementId: string; errors: string[]; findings: { rule: string; detail: string; heuristic?: boolean }[] }[]; components?: { componentId: string; errors: string[]; findings: { rule: string; detail: string; heuristic?: boolean }[] }[]; coverage?: { unregisteredRepeats: UnregisteredRepeat[]; unusedItems: string[]; layerViolations?: LayerViolation[]; orphanModules?: string[] }; seeded?: string[] }>;
};
