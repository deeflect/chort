import type { CodeMethods } from './code.ts';
import type { Doc, FileInfo, HistoryRow, Turn } from './types.ts';
import type { NewNode } from './ops.ts';
import type { TelemetryEventName, TelemetryProps, TelemetryState } from './telemetry.ts';

// Bug reports (Paper B10/B11): the core adds system info and, if asked, its own recent logs, then posts to the chort.design Worker.
export type SystemInfo = { version: string; commit: string; os: string; arch: string };
export type ReportInput = { text: string; email?: string; logs: boolean; screenshot?: string; crash?: string };

export type FolderInfo = { type: 'folder'; id: string; name: string; parentId: string | null; archived: boolean; open: boolean; active: boolean; modifiedAt: string };

export type ApiMethods = CodeMethods & {
  'info.get': { params: { profile?: 'code' }; result: { version: string; system: SystemInfo; browser: { found: boolean; name?: string }; workspace: { id: 'local'; name: string; path: string }; port: number; defaultPort?: number; mcpUrl: string; clients: { id: string; name: string; command: string; codeCommand?: string; found: boolean }[]; apps: { id: string; name: string; file: string; config: string; link?: string; codeConfig?: string; codeLink?: string; setup?: boolean; found: boolean }[] } };
  'telemetry.get': { params: Record<string, never>; result: TelemetryState };
  'telemetry.set': { params: { enabled: boolean }; result: TelemetryState };
  'telemetry.decide': { params: { enabled: boolean }; result: TelemetryState };
  'telemetry.track': { params: { event: TelemetryEventName; props?: TelemetryProps }; result: { ok: true } };
  'report.logs': { params: Record<string, never>; result: { text: string } };
  'report.send': { params: ReportInput; result: { ref: string } };
  'files.list': { params: Record<string, never>; result: FileInfo[] };
  'files.create': { params: { name?: string; template?: 'blank' | 'landing' | 'dashboard' | 'mobile' }; result: FileInfo };
  'files.importFrom': { params: { file: string; sourceFile: string; tokens?: boolean; components?: boolean; preview?: boolean }; result: { conflicts?: string[]; tokensImported: number; tokensSkipped: number; componentsImported: number } };
  'files.importPaper': { params: { name?: string; content: string; file?: string }; result: { file: string; pages: number; tokens: number; warnings: string[] } };
  'folders.list': { params: Record<string, never>; result: FolderInfo[] };
  'folders.create': { params: { name: string; parent?: string | null }; result: FolderInfo };
  'folders.delete': { params: { folder: string }; result: { ok: true } };
  'files.move': { params: { file: string; parent: string | null }; result: FileInfo };
  'files.rename': { params: { file: string; name: string }; result: FileInfo };
  'files.duplicate': { params: { file: string }; result: FileInfo };
  'files.archive': { params: { file: string; archived: boolean }; result: FileInfo };
  'files.reveal': { params: { file: string }; result: { ok: true } };
  'agents.list': { params: Record<string, never>; result: { id: string; name: string; firstSeen: string; lastSeen: string; turn: { file: string; status?: Turn['status']; targets?: string[] } | null }[] };
  'agents.connect': { params: { id: string; profile?: 'code' }; result: { outcome: 'connected' | 'already' | 'missing' | 'failed'; message?: string } };
  'history.list': { params: { file: string }; result: HistoryRow[] };
  'history.diff': { params: { file: string; turnId: string; nodeId?: string }; result: { summary: string; diffPct: number | null; diffImage?: string; beforeImage?: string; afterImage?: string; added: number; removed: number; changed: number; nodeId?: string } };
  'tokens.importCss': { params: { file: string; css: string; bind?: boolean }; result: { imported: number; warnings: string[] } };
  'files.unsaved': { params: { file: string }; result: Doc };
  'files.export': { params: { file: string }; result: Doc };
  'icons.list': { params: Record<string, never>; result: { name: string; svg: string }[] };
  'fonts.list': { params: Record<string, never>; result: unknown[] };
  'fonts.info': { params: { family: string; weights?: number[] }; result: unknown };
  'nodes.check': { params: { file: string; nodeId: string; mobile: boolean }; result: import('./worker.ts').DesignReport };
  'nodes.import': { params: { file: string; html: string; parent: string }; result: { nodes: NewNode[]; warnings: string[] } };
  'nodes.snapshot': { params: { file: string; url: string; width: number; parent: string }; result: { nodes: NewNode[]; warnings: string[] } };
  export: { params: { file: string; nodeId: string; format: 'png' | 'jpg' | 'webp' | 'pdf' | 'svg' | 'mp4' | 'webm'; scale: number; seconds?: number }; result: Uint8Array };
  'export.handoff': { params: { file: string; nodeId: string }; result: { path: string; files: string[]; rev: number; notes: number; assets: number; warnings: string[] } };
  'depth.status': { params: Record<string, never>; result: { ready: boolean; modelId: string; cachedBytes: number; approxMb: number } };
  'depth.prepare': { params: Record<string, never>; result: { ready: true; modelId: string; cachedBytes: number } };
  'depth.save': { params: { file: string; nodeId: string; dataUrl: string; applyShader?: boolean; expectedSrc?: string }; result: { depthSrc: string; rev: number } };
};
