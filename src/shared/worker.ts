import type { Doc, Node, Patch, Shader } from './types.ts';
import type { NewNode } from './ops.ts';

export type ShaderPointer = { x: number; y: number; down?: boolean; clickTime?: number };
export type ShaderCompileError = { layer: number; pass: number; message: string };
export type ShaderCompileIssue = { index: number; errors: ShaderCompileError[] };

export type Box = { x: number; y: number; width: number; height: number };
export type Normalized = { nodes: NewNode[]; ignoredStyles: Record<string, string[]>; warnings: string[] };
export type Computed = { styles: Record<string, string>; box: Box };
export type DesignIssue = { rule: 'overflow' | 'artboard-fit' | 'tiny-text' | 'contrast' | 'lanes' | 'off-token' | 'spread' | 'missing-font' | 'missing-media' | 'restyle' | 'crowding' | 'shader-budget'; nodeId: string; message: string; status?: 'unchecked'; width?: number };
export type DesignReport = { issues: DesignIssue[] };
export type NormalizeTarget = { parent: string; mode: 'insert-children' | 'replace'; nodeId?: string };
export type NormalizeItem = { html: string; target: NormalizeTarget };
export type Markup = { text?: string; svg?: string };
export type MarkupItem = { id: string; text?: string; svg?: string };
export type MountOptions = { assetPrefix?: string; fontFaces?: string; editor?: boolean };
export type WorkerBridge = {
  mount(doc: Doc, options?: MountOptions): void;
  setFontFaces(css: string): void;
  apply(patches: Patch[]): void;
  normalize(html: string, target: NormalizeTarget): Normalized;
  normalizeBatch(items: NormalizeItem[]): Normalized[];
  sanitizeMarkup(markup: Markup): Markup;
  sanitizeMarkupBatch(items: MarkupItem[]): Record<string, Markup>;
  measure(ids: string[]): Record<string, Box | null>;
  measureCanvas(ids: string[]): Record<string, Box | null>;
  standaloneHtml(file: string, id: string): Promise<{ html: string; fonts: string[]; note?: string }>;
  computed(ids: string[]): Record<string, Computed | null>;
  check(rootId: string, platformFonts?: Record<string, string[]>, widths?: number[], only?: string[]): DesignReport;
  rect(id: string): Box | null;
  paintBounds(id: string): Box | null;
  measureContent(id: string, axes: 'height' | 'width' | 'both'): { width: number; height: number } | null;
  previewWidth(id: string, width?: number): void;
  previewState(mainId: string | null, state?: string): void;
  previewTheme(rootId: string | null, theme?: string): void;
  // root limits it to the board holding that node; draw: false leaves the one draw of the frame to drawShaders.
  setTime(seconds: number | null, root?: string, draw?: boolean): Promise<void>;
  setPointer(pointer: ShaderPointer | null): void;
  compileShaders(shaders: Shader[]): ShaderCompileIssue[];
  drawShaders(ratio?: number, nodeId?: string): string[];
  estimateDepth(imageUrl: string): Promise<{ dataUrl: string; provider: 'webgpu' | 'wasm'; width: number; height: number; ms: number }>;
};

export type { Doc, Node, Patch };
