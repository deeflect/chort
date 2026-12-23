import type { ClientMessage, ServerMessage } from '../../shared/wire.ts';
import type { Operation } from '../../shared/ops.ts';
import type { Notice } from '../../shared/types.ts';

export class ClientSocket {
  private socket: WebSocket | null = null;
  private watched = new Set<string>();
  private focusFile: string | null = null;
  private focusPage: string | null = null;
  private callbacks = new Set<(message: ServerMessage) => void>();
  private statusCallbacks = new Set<(connected: boolean, error?: string) => void>();
  private pending = new Map<string, { resolve: (value: string[]) => void; reject: (error: Error) => void; onNotices?: (notices: Notice[]) => void; done: Promise<unknown> }>();
  private retry: number | null = null;
  private closed = false;
  private nextId = 0;

  connect(): void {
    if (this.closed || this.socket && this.socket.readyState <= WebSocket.OPEN) return;
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.socket = socket;
    socket.addEventListener('open', () => {
      for (const file of this.watched) this.send({ type: 'watch', file });
      this.send({ type: 'focus', file: this.focusFile, page: this.focusPage });
      this.statusCallbacks.forEach(callback => callback(true));
    });
    socket.addEventListener('message', event => {
      let message: ServerMessage;
      try { message = JSON.parse(event.data) as ServerMessage; }
      catch { this.statusCallbacks.forEach(callback => callback(false, 'Invalid server message')); return; }
      if (message.type === 'result') {
        const request = this.pending.get(message.id);
        if (request) {
          this.pending.delete(message.id);
          if (message.ok && message.notices?.length) request.onNotices?.(message.notices);
          message.ok ? request.resolve(message.created ?? []) : request.reject(new Error(message.error ?? 'Operation failed'));
        }
      }
      this.callbacks.forEach(callback => callback(message));
    });
    socket.addEventListener('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      for (const request of this.pending.values()) request.reject(new Error('Connection lost'));
      this.pending.clear();
      this.statusCallbacks.forEach(callback => callback(false, 'Connection lost; reconnecting'));
      if (!this.closed) this.retry = window.setTimeout(() => this.connect(), 1000);
    });
    socket.addEventListener('error', () => this.statusCallbacks.forEach(callback => callback(false, 'WebSocket error')));
  }

  onMessage(callback: (message: ServerMessage) => void): () => void { this.callbacks.add(callback); return () => this.callbacks.delete(callback); }
  onStatus(callback: (connected: boolean, error?: string) => void): () => void { this.statusCallbacks.add(callback); return () => this.statusCallbacks.delete(callback); }
  watching(file: string): boolean { return this.watched.has(file); }
  watch(file: string): void { this.watched.add(file); this.send({ type: 'watch', file }); }
  unwatch(file: string): void { this.watched.delete(file); this.send({ type: 'unwatch', file }); }
  focus(file: string | null, page: string | null = null): void { this.focusFile = file; this.focusPage = page; this.send({ type: 'focus', file, page }); }
  select(file: string, ids: string[]): void { this.send({ type: 'select', file, ids }); }
  undo(file: string): void { this.send({ type: 'undo', file }); }
  redo(file: string): void { this.send({ type: 'redo', file }); }
  undoTurn(file: string): void { this.send({ type: 'undoTurn', file }); }
  restore(file: string, turnId: string): void { this.send({ type: 'restore', file, turnId }); }
  stop(file: string, actorId: string, turnId?: string): void { this.send({ type: 'stop', file, actorId, ...(turnId ? { turnId } : {}) }); }
  retrySave(file: string): void { this.send({ type: 'retrySave', file }); }

  op(file: string, operation: Operation, onNotices?: (notices: Notice[]) => void): Promise<string[]> {
    const id = String(++this.nextId);
    let resolve!: (value: string[]) => void, reject!: (error: Error) => void;
    const done = new Promise<string[]>((res, rej) => { resolve = res; reject = rej; });
    this.pending.set(id, { resolve, reject, onNotices, done });
    if (!this.send({ type: 'op', id, file, ...operation })) {
      this.pending.delete(id);
      reject(new Error('Connection unavailable'));
    }
    return done;
  }

  flush(): Promise<void> { return Promise.allSettled([...this.pending.values()].map(item => item.done)).then(() => {}); }

  close(): void {
    this.closed = true;
    if (this.retry !== null) clearTimeout(this.retry);
    this.socket?.close();
    for (const request of this.pending.values()) request.reject(new Error('Connection closed'));
    this.pending.clear();
  }

  private send(message: ClientMessage): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }
}
