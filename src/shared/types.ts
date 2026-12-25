export type NodeId = string;
export type Actor = { kind: 'human' | 'agent'; id: string; name: string };
export type Style = [string, string];
export type DisabledStyle = [property: string, value: string, layerIndex?: number];
export type Node = {
  id: NodeId; type: 'frame' | 'text' | 'svg' | 'image' | 'video'; name: string;
  parent: string; order: string; styles: Style[]; off?: DisabledStyle[];
  tag?: string; text?: string; svg?: string; src?: string; depthSrc?: string; alt?: string; inputType?: string; placeholder?: string; video?: VideoFlags; shader?: Shader; motion?: Motion[]; exports?: { format: 'png' | 'jpg' | 'webp' | 'pdf' | 'svg' | 'mp4' | 'webm' | 'handoff'; scale: string; seconds?: number }[];
  layoutSet?: string;
  locked?: boolean; // editor-only: not selectable or draggable on the canvas, never CSS
  note?: string; // developer note: plain text handoff intent, never rendered
  propertyName?: string; // exposed text or icon on a main layer, read through source by its copies
  component?: true; source?: NodeId; over?: string[]; // local components: see src/core/doc/components.ts
  states?: Record<string, Style[]>; // per-state style deltas on a main's nodes, mirrored to its instances (src/shared/states.ts)
  state?: string; // instance roots only: the state this instance is shown in; instance-local
  theme?: string; // frame nodes only: token theme override name (e.g. "dark"); omitted inherits parent/default
  guides?: Guide[]; grids?: LayoutGrid[]; // set on artboards (kept if the board is nested later): editor guides in board px and layout grids, document data, never CSS or output
};
export type Guide = { axis: 'x' | 'y'; at: number }; // x: a vertical line at that x; y: a horizontal one; whole px
export type LayoutGrid = { kind: 'columns' | 'rows'; count: number; gutter: number; margin: number } | { kind: 'grid'; size: number };
export type VideoFlags = { loop?: boolean; muted?: boolean; autoplay?: boolean }; // video nodes only
export type MotionEffect = 'fade' | 'rise' | 'slide' | 'grow' | 'drift' | 'draw' | 'hue' | 'control';
export type MotionEase = 'smooth' | 'out' | 'in' | 'linear' | 'overshoot';
// One bar in time (src/shared/motion.ts). control and from: a numeric shader control and the value it starts at; every move ends on the authored design.
export type Motion = { effect: MotionEffect; control?: string; from?: number; start: number; duration: number; ease: MotionEase };
export type ShaderLegacyKind = 'mesh' | 'grain' | 'waves' | 'dots';
export type ShaderPresetKind =
  | ShaderLegacyKind
  | 'aurora' | 'nebula' | 'liquid' | 'sdf-glass' | 'grid-glow' | 'caustics'
  | 'fluted-glass' | 'ascii' | 'halftone' | 'chromatic' | 'ripple' | 'bloom'
  | 'god-rays' | 'window-light' | 'light-trail' | 'recursive-grid' | 'glass-ribbon' | 'halation' | 'guilloche' | 'bokeh'
  | 'depth-relight';
export type ShaderKind = ShaderPresetKind | 'custom';
export type ShaderDownsample = 0.25 | 0.5 | 1;
export type ShaderControl =
  | { name: string; label?: string; type: 'float'; min: number; max: number; step?: number; default: number }
  | { name: string; label?: string; type: 'color'; default: string }
  | { name: string; label?: string; type: 'bool'; default: boolean }
  | { name: string; label?: string; type: 'vec2'; min?: number; max?: number; default: [number, number] };
export type ShaderParamValue = number | string | boolean | [number, number];
export type ShaderPass = { fragment: string; downsample?: ShaderDownsample; feedback?: boolean };
export type ShaderLayer = {
  kind: ShaderKind;
  name?: string;
  enabled?: boolean;
  colors: string[];
  speed: number;
  scale: number;
  passes?: ShaderPass[];
  controls?: ShaderControl[];
  params?: Record<string, ShaderParamValue>;
  downsample?: ShaderDownsample;
};
export type ShaderStack = { kind: 'stack'; layers: ShaderLayer[] };
export type Shader = ShaderLayer | ShaderStack; // frame, image, and video nodes
export type Page = { id: string; name: string; order: string; background: string; icon?: string; archive?: true; note?: string; guides?: Guide[] }; // archive: the one page holding superseded boards
export type Comment = { id: string; nodeId: NodeId; offset: { x: number; y: number }; region?: CommentRegion; status: 'open' | 'resolved'; resolvedBy?: Actor; messages: { author: Actor; text: string; at: string; attachments?: Attachment[] }[] }; // nodeId may be a node ID or a page ID (canvas world offset)
export type CommentRegion = { x: number; y: number; width: number; height: number }; // an area comment, in the same space as offset (board px, or canvas px on a page); the pin sits at its top-right corner
export type Attachment = { url: string; name: string }; // url is an asset path of the same file
export type Doc = {
  schema: number; nextId: number; pages: Record<string, Page>; nodes: Record<NodeId, Node>;
  dividers: Record<string, { id: string; order: string }>;
  tokens: Record<string, string>; tokenMeta: Record<string, { type?: string; description?: string }>;
  themes?: Record<string, Record<string, string>>; // per-theme token overrides (keyed by theme slug, e.g. "dark")
  comments: Record<string, Comment>;
  brief?: string; // document-level brief: product context, visual direction and rules for agents and handoff
  thumbnail?: NodeId; // node shown as the file's thumbnail; missing or deleted falls back to the first artboard
};
export type Patch = { op: 'add' | 'replace' | 'remove'; path: (string | number)[]; value?: unknown };
export type Commit = {
  id: string; rev: number; actor: Actor; turn: string; label: string;
  patches: Patch[]; inverse: Patch[]; touched: Record<NodeId, string[] | '*'>; created: NodeId[]; notices?: Notice[];
};
export type ComponentNotice = { kind: 'instancesUpdated' | 'overridesLost' | 'instancesDetached'; component: NodeId; name: string; instances: number; roots: NodeId[]; layers?: string[] };
export type Notice = ComponentNotice | { kind: 'commentsReanchored'; comments: { id: string; nodeId: NodeId }[] }; // threads whose layer went away, and the layer or page that holds them now
export type Turn = { id: string; file: string; actor: Actor; startedAt: string; state: 'running' | 'idle'; status: 'drawing' | 'reading' | 'checking' | 'waiting'; artboards: NodeId[]; targets: NodeId[]; touched: Record<NodeId, string[] | '*'>; ended?: { at: string; by: 'done' | 'stopped' } };
export type FileInfo = { kind?: 'canvas' | 'code'; damaged?: true; draftFile?: string; projectIndex?: import('./project-nav.ts').ProjectIndex; file: string; name: string; parent: string | null; archived: boolean; modifiedAt: string; openedAt: string | null; pages: number; artboards: number; thumb: string | null; legacyFile?: string };
export type HistoryRow = { id: string; actor: Actor; startedAt: string; endedAt: string; summary: string; nodeCount: number; current: boolean };
