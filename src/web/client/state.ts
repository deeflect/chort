import type { Doc, FileInfo, HistoryRow, Notice, Patch, Turn } from '../../shared/types.ts';
import type { ApiMethods } from '../../shared/api.ts';
import type { Operation } from '../../shared/ops.ts';
import type { ServerMessage } from '../../shared/wire.ts';
import { fontKey } from '../../shared/font-family.ts';
import { setDocRev } from '../app/editor/logic.ts';
import { api } from './api.ts';
import { ClientMirror } from './mirror.ts';
import { ClientSocket } from './socket.ts';

type OpenDocument = { doc: Doc; rev: number; turn: Turn | null; undo: boolean; redo: boolean };
type Agent = ApiMethods['agents.list']['result'][number];
export type CommitMessage = Extract<ServerMessage, { type: 'commit' }>;

function patchDoc(doc: Doc, patch: Patch): void {
  if (!patch.path.length) { Object.assign(doc, structuredClone(patch.value as Doc)); return; }
  let owner: any = doc;
  for (const key of patch.path.slice(0, -1)) owner = owner[key];
  const key = patch.path.at(-1)!;
  if (patch.op === 'remove') Array.isArray(owner) ? owner.splice(Number(key), 1) : delete owner[key];
  else if (Array.isArray(owner) && patch.op === 'add') owner.splice(Number(key), 0, structuredClone(patch.value));
  else owner[key] = structuredClone(patch.value);
}

export class WorkspaceClient {
  readonly socket = new ClientSocket();
  readonly mirror: ClientMirror;
  readonly documents = new Map<string, OpenDocument>();
  readonly history = new Map<string, HistoryRow[]>();
  files: FileInfo[] = [];
  filesLoaded = false;
  agents: Agent[] = [];
  current: string | null = null;
  connected = false;
  error = '';
  readonly saveErrors = new Map<string, { message: string; conflict: boolean }>();
  private listeners = new Set<() => void>();
  private commitListeners = new Set<(commit: CommitMessage) => void>();
  private fontRules = new Map<string, string>();
  // Families whose lookup failed: not asked again until a file is (re)opened, when fonts may have been added.
  private fontFailures = new Set<string>();
  private throttled = new Map<string, { again: boolean; timer: ReturnType<typeof setTimeout> }>();

  constructor(container: HTMLElement) {
    this.mirror = new ClientMirror(container);
    this.socket.onMessage(message => this.message(message));
    this.socket.onStatus((connected, error) => { this.connected = connected; this.error = error ?? ''; this.emit(); });
  }

  async start(): Promise<void> {
    await Promise.all([this.refreshFiles(), this.refreshAgents()]);
    this.socket.connect();
  }

  onChange(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  // Each commit applied to the open file, after it is rendered.
  onCommit(listener: (commit: CommitMessage) => void): () => void { this.commitListeners.add(listener); return () => this.commitListeners.delete(listener); }
  open(file: string): void {
    this.current = file;
    this.fontFailures.clear();
    this.socket.watch(file);
    const state = this.documents.get(file);
    if (state) this.mirror.snapshot(file, state.doc, state.rev);
    else this.mirror.clear();
    if (state) void this.loadFonts();
    this.socket.focus(file);
    this.emit();
  }
  close(file: string): void {
    this.socket.unwatch(file);
    this.documents.delete(file);
    if (this.current === file) { this.current = null; this.socket.focus(null); this.mirror.clear(); }
    this.emit();
  }
  op(file: string, operation: Operation, onNotices?: (notices: Notice[]) => void): Promise<string[]> { return this.socket.op(file, operation, onNotices); }
  undo(file: string): void { this.socket.undo(file); }
  redo(file: string): void { this.socket.redo(file); }
  undoTurn(file: string): void { this.socket.undoTurn(file); }
  restore(file: string, turnId: string): void { this.socket.restore(file, turnId); }
  stop(file: string, actorId: string): void { this.socket.stop(file, actorId); }
  setError(error: unknown): void { this.fail(error); }
  dismissError(): void { this.error = ''; this.emit(); }
  async refreshFiles(): Promise<void> { try { this.files = await api('files.list', {}); this.filesLoaded = true; this.emit(); } catch (error) { this.fail(error); } }
  async refreshAgents(): Promise<void> { try { this.agents = await api('agents.list', {}); this.emit(); } catch (error) { this.fail(error); } }
  async refreshHistory(file: string): Promise<void> { try { this.history.set(file, await api('history.list', { file })); this.emit(); } catch (error) { this.fail(error); } }
  destroy(): void { this.socket.close(); this.mirror.dispose(); this.listeners.clear(); for (const { timer } of this.throttled.values()) clearTimeout(timer); this.throttled.clear(); }
  // At most one request per key a second; calls inside that second run once at its end, so the result is still current.
  private throttle(key: string, run: () => Promise<void>): void {
    const pending = this.throttled.get(key);
    if (pending) { pending.again = true; return; }
    const entry = { again: false, timer: setTimeout(() => { this.throttled.delete(key); if (entry.again) this.throttle(key, run); }, 1000) };
    this.throttled.set(key, entry);
    void run();
  }

  private message(message: ServerMessage): void {
    switch (message.type) {
      case 'snapshot': {
        const doc = structuredClone(message.doc);
        setDocRev(doc, message.rev);
        this.documents.set(message.file, { doc, rev: message.rev, turn: message.turn, undo: false, redo: false });
        this.fontFailures.clear();
        if (this.current === message.file) { this.mirror.snapshot(message.file, message.doc, message.rev); void this.loadFonts(); }
        break;
      }
      case 'commit': {
        const state = this.documents.get(message.file);
        if (!state || message.rev !== state.rev + 1 || this.current === message.file && !this.mirror.commit(message.rev, message.patches)) { this.socket.watch(message.file); break; }
        // Same gate as fontsMayChange in src/core/worker/bridge.ts, which the web side cannot import.
        const before = new Map(message.patches.filter(({ path }) => path[0] === 'nodes' && path.length > 2).map(({ path }) => [path[1], fontKey(state.doc.nodes[path[1]])]));
        for (const patch of message.patches) patchDoc(state.doc, patch);
        state.rev = message.rev;
        setDocRev(state.doc, message.rev);
        if (this.current === message.file && message.patches.some(({ op, path }) => !path.length || path[0] === 'tokens' || path[0] === 'themes' || path[0] === 'nodes' && (path.length < 3 ? op !== 'remove' : before.get(path[1]) !== fontKey(state.doc.nodes[path[1]])))) void this.loadFonts();
        if (this.current === message.file) for (const listener of this.commitListeners) listener(message);
        break;
      }
      case 'turn': {
        const state = this.documents.get(message.file);
        if (state) state.turn = message.turn;
        break;
      }
      case 'agents': void this.refreshAgents(); break;
      case 'files': this.throttle('files', () => this.refreshFiles()); break;
      case 'history': {
        const state = this.documents.get(message.file);
        if (state) { state.undo = message.undo; state.redo = message.redo; }
        this.throttle(`history\0${message.file}`, () => this.refreshHistory(message.file));
        break;
      }
      case 'fileMoved': {
        const state = this.documents.get(message.from);
        const history = this.history.get(message.from);
        this.socket.unwatch(message.from);
        this.documents.delete(message.from);
        this.history.delete(message.from);
        const saveError = this.saveErrors.get(message.from);
        this.saveErrors.delete(message.from);
        if (message.to && saveError) this.saveErrors.set(message.to, saveError);
        if (message.to && state) { this.documents.set(message.to, state); this.socket.watch(message.to); }
        if (message.to && history) this.history.set(message.to, history);
        if (this.current === message.from) {
          this.current = message.to;
          this.socket.focus(message.to);
          if (message.to && state) this.mirror.snapshot(message.to, state.doc, state.rev);
          else this.mirror.clear();
          if (message.to && state) void this.loadFonts();
        }
        void this.refreshFiles();
        break;
      }
      case 'result': if (!message.ok && !message.id) this.error = message.error ?? 'Operation failed'; break;
      case 'saveError': if (message.state) this.saveErrors.set(message.file, message.state); else this.saveErrors.delete(message.file); break;
      case 'saveErrors': this.saveErrors.clear(); for (const { file, state } of message.list) this.saveErrors.set(file, state); break;
    }
    this.emit();
  }
  private fail(error: unknown): void { this.error = error instanceof Error ? error.message : String(error); this.emit(); }
  private emit(): void { for (const listener of this.listeners) listener(); }

  private async loadFonts(): Promise<void> {
    if (!this.current) return;
    const doc = this.documents.get(this.current)?.doc;
    if (!doc) return;
    const families = new Set<string>();
    for (const node of Object.values(doc.nodes)) {
      if (node.type !== 'text') continue;
      const element = this.mirror.renderer.element(node.id);
      if (!element) continue;
      const family = getComputedStyle(element).fontFamily.split(',')[0]?.replace(/["']/g, '').trim();
      if (family && !/^(?:serif|sans-serif|monospace|system-ui|Arial|Helvetica|Times New Roman)$/i.test(family)) families.add(family);
    }
    for (const family of families) {
      if (this.fontRules.has(family) || this.fontFailures.has(family)) continue;
      try {
        const info = await api('fonts.info', { family }) as { source?: string; files?: { weight: number; style: string; url: string }[] };
        if (info.source === 'local' || info.source === 'system') { this.fontRules.set(family, ''); continue; }
        if (!info.files?.length) throw new Error(`Font ${family} has no cached file`);
        const css = info.files.filter(file => /^\/fonts\/[\w.-]+\.woff2$/.test(file.url) && /^(normal|italic)$/.test(file.style) && Number.isInteger(file.weight) && file.weight >= 100 && file.weight <= 900).map(file => `@font-face{font-family:${JSON.stringify(family)};font-style:${file.style};font-weight:${file.weight};src:url(${JSON.stringify(file.url)}) format("woff2")}`).join('');
        if (!css) throw new Error(`Font ${family} has no valid cached file`);
        this.fontRules.set(family, css);
      } catch (error) {
        // A family neither installed nor in the catalogue renders with the browser's fallback; check_design flags it, the person needs no error.
        if (/^Unknown font family/.test((error as Error).message)) this.fontRules.set(family, '');
        else { this.fontFailures.add(family); this.fail(error); }
      }
    }
    this.mirror.renderer.setFontFaces([...this.fontRules.values()].join(''));
    await document.fonts.ready;
    this.emit();
  }
}
