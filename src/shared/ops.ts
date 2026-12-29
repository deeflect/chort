import type { Actor, DisabledStyle, Node, NodeId, Motion, Shader, Style, VideoFlags } from './types.ts';

// Background written onto a new top-level board created without one (the renderer paints a bare board white).
export const BOARD_BACKGROUND = '#ECECEC';

export type NewNode = Omit<Node, 'id' | 'order' | 'parent'> & { id?: string; order?: string; parent?: string; children?: NewNode[] };
export type Operation =
  | { name: 'batch'; args: { operations: Operation[] } }
  | { name: 'insertNodes'; args: { parent: string; nodes: NewNode[]; before?: string } }
  | { name: 'replaceNodes'; args: { target: string; nodes: NewNode[] } }
  | { name: 'removeNodes'; args: { ids: NodeId[] } }
  | { name: 'moveNodes'; args: { ids: NodeId[]; parent: string; before?: string } }
  | { name: 'duplicateNodes'; args: { ids: NodeId[]; parent?: string; before?: string; styles?: { set?: Style[]; remove?: string[] }[] } } // styles[i] is set on the copy of ids[i] (⌥ drag)
  | { name: 'lockNodes'; args: { ids: NodeId[]; locked: boolean } }
  | { name: 'groupNodes'; args: { ids: NodeId[]; name: string; styles: Style[]; updates?: { id: NodeId; set?: Style[]; remove?: string[] }[] } }
  | { name: 'setStyles'; screenPins?: { board: NodeId; image: NodeId; sx: number; sy: number }; args: { ids?: NodeId[]; set?: Style[]; remove?: string[]; off?: DisabledStyle[]; updates?: { id: NodeId; set?: Style[]; remove?: string[]; off?: DisabledStyle[] }[]; state?: string } } // state: write into node.states[state] on a main
  | { name: 'setText'; args: { id: NodeId; text: string } }
  | { name: 'setSvg'; args: { id: NodeId; svg: string } }
  | { name: 'setImage'; args: { updates: { id: NodeId; src: string; alt?: string }[] } }
  | { name: 'setDepth'; args: { id: NodeId; depthSrc: string | null } }
  | { name: 'setVideo'; args: { ids: NodeId[]; video: VideoFlags } }
  | { name: 'setShader'; args: { ids: NodeId[]; shader: Shader | null } }
  | { name: 'setMotion'; args: { ids: NodeId[]; motion: Motion[] | null } }
  | { name: 'renameNodes'; args: { ids: NodeId[]; name: string } }
  // Local components (src/core/doc/components.ts).
  | { name: 'setComponentProperty'; args: { id: NodeId; name: string | null } }
  | { name: 'createComponent'; args: { id: NodeId } }
  | { name: 'insertInstance'; args: { component: NodeId; parent: string; before?: string; styles?: { set?: Style[]; remove?: string[] } } }
  | { name: 'detachInstance'; args: { ids: NodeId[] } }
  | { name: 'editStates'; args: { id: NodeId; add?: string[]; remove?: string[] } } // id: a main root
  | { name: 'pickState'; args: { ids: NodeId[]; state: string | null } } // instance roots only
  | { name: 'resetOverrides'; args: { id: NodeId; keys?: string[]; deep?: boolean } }
  | { name: 'setTokens'; args: { createOnly?: boolean; set?: Record<string, string>; remove?: string[]; rename?: Record<string, string>; meta?: Record<string, { type?: string; description?: string }>; themes?: Record<string, Record<string, string | null> | null> } }
  | { name: 'setTheme'; args: { ids: NodeId[]; theme: string | null } }
  | { name: 'addPage'; args: { name: string; background?: string; icon?: string } }
  | { name: 'updatePage'; args: { id: string; name?: string; background?: string; icon?: string | null } }
  | { name: 'removePage'; args: { id: string } }
  | { name: 'duplicatePage'; args: { id: string } }
  | { name: 'arrangePages'; args: { order: (string | { type: 'divider' })[]; removeDividerIds?: string[] } }
  | { name: 'moveToPage'; args: { ids: NodeId[]; page: string | 'archive' } } // boards only; 'archive' creates the archive page when missing
  | { name: 'setNote'; args: { id: string; note: string } } // page or node id; empty note deletes it
  | { name: 'setGuides'; args: { id: string; guides: import('./types.ts').Guide[] } } // page (world px) or artboard (board px); empty deletes
  | { name: 'setGrids'; args: { id: NodeId; grids: import('./types.ts').LayoutGrid[] } } // artboards only; empty deletes
  | { name: 'setBrief'; args: { brief: string } } // document-level brief; empty deletes it
  | { name: 'setThumbnail'; args: { nodeId: NodeId | null } }
  | { name: 'setExports'; args: { id: NodeId; exports: NonNullable<Node['exports']> } }
  | { name: 'addComment'; args: { nodeId: NodeId; offset: { x: number; y: number }; region?: import('./types.ts').CommentRegion; author: Actor; text: string; at: string; attachments?: import('./types.ts').Attachment[] } }
  | { name: 'replyComment'; args: { id: string; author: Actor; text: string; at: string; attachments?: import('./types.ts').Attachment[] } }
  | { name: 'setCommentStatus'; args: { id: string; status: 'open' | 'resolved'; actor: Actor } }
  | { name: 'deleteComment'; args: { id: string } }
  | { name: 'restoreCheckpoint'; args: { doc: import('./types.ts').Doc } };
