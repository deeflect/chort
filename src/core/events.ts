import type { Commit, Turn } from '../shared/types.ts';

export type Events = {
  commit: { file: string; commit: Commit };
  codeComment: { file: string; kind: 'comment' | 'reply'; threadId: string; boardId: string; text: string; at: string; source?: string; fileHash?: string; edit?: { prop: string; from: string; to: string } };
  codeSelection: { file: string; boardId: string; source: string; rect?: { x: number; y: number; width: number; height: number }; fileHash?: string; at: string };
  codeEdit: { file: string; kind: 'token' | 'text' | 'style' | 'prop'; at: string };
  turn: { file: string; turn: Turn | null; turns?: Turn[] };
  agents: { list: { id: string; name: string; firstSeen: string; lastSeen: string; turn: { file: string; status?: Turn['status']; targets?: string[] } | null }[] };
  files: Record<string, never>;
  fileMoved: { from: string; to: string | null };
  history: { file: string; undo: boolean; redo: boolean };
  opened: { file: string; by: string };
  reloaded: { file: string };
  saveError: { file: string; state: { message: string; conflict: boolean } | null };
};

export function createEvents() {
  const listeners = new Map<keyof Events, Set<(data: never) => void>>();
  return {
    on<K extends keyof Events>(name: K, fn: (data: Events[K]) => void) {
      const set = listeners.get(name) ?? new Set();
      set.add(fn as (data: never) => void); listeners.set(name, set);
      return () => set.delete(fn as (data: never) => void);
    },
    emit<K extends keyof Events>(name: K, data: Events[K]) {
      for (const fn of listeners.get(name) ?? []) fn(data as never);
    },
  };
}
