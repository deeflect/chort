import type { Actor, Commit, Doc, NodeId, Notice, Patch, Turn } from './types.ts';
import type { Operation } from './ops.ts';
import type { ApiMethods } from './api.ts';

export type ClientMessage =
  | { type: 'watch'; file: string }
  | { type: 'unwatch'; file: string }
  | { type: 'focus'; file: string | null; page: string | null }
  | { type: 'select'; file: string; ids: string[] }
  | (Operation & { type: 'op'; id: string; file: string })
  | { type: 'undo' | 'redo' | 'undoTurn'; file: string }
  | { type: 'restore'; file: string; turnId: string }
  | { type: 'stop'; file: string; actorId: string; turnId?: string }
  | { type: 'retrySave'; file: string };
export type ServerMessage =
  | { type: 'snapshot'; file: string; doc: Doc; rev: number; turn: Turn | null; turns?: Turn[] }
  | { type: 'commit'; file: string; rev: number; id: string; actor: Actor; label: string; patches: Patch[]; touched: Record<NodeId, string[] | '*'>; created: NodeId[] }
  | { type: 'result'; id: string; ok: boolean; error?: string; created?: NodeId[]; notices?: Notice[] }
  // turn is the one that changed; turns is every agent turn still running in the file, oldest first.
  | { type: 'turn'; file: string; turn: Turn | null; turns?: Turn[] }
  | { type: 'agents'; list: ApiMethods['agents.list']['result'] }
  | { type: 'files' }
  | { type: 'fileMoved'; from: string; to: string | null }
  | { type: 'history'; file: string; undo: boolean; redo: boolean }
  | { type: 'opened'; file: string; by: string }
  | { type: 'saveError'; file: string; state: { message: string; conflict: boolean } | null }
  | { type: 'saveErrors'; list: { file: string; state: { message: string; conflict: boolean } }[] };

export const commitMessage = (file: string, commit: Commit): ServerMessage => ({ type: 'commit', file, rev: commit.rev, id: commit.id, actor: commit.actor, label: commit.label, patches: commit.patches, touched: commit.touched, created: commit.created });
