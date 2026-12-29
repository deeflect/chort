import { apply, create } from 'mutative';
import type { Actor, Commit, Doc, Patch } from '../../shared/types.ts';
import type { Operation } from '../../shared/ops.ts';
import type { WorkerBridge } from '../../shared/worker.ts';
import { label } from '../../shared/labels.ts';
import { applyOperation, commentAnchors, type OpResult } from './ops.ts';
import { syncComponents } from './components.ts';
import { validate } from './validate.ts';

type Stage = { apply: (doc: Doc, patches: Patch[], signal: AbortSignal) => Promise<void>; rollback: (inverse: Patch[]) => Promise<void>; mount?: (doc: Doc) => Promise<void>; commit?: (doc: Doc) => void; interrupt?: () => Promise<void> | void; measureCanvas?: (ids: string[]) => Promise<ReturnType<WorkerBridge['measureCanvas']>> };
type Dependencies = { doc: Doc; file: string; stage?: Stage; beforePublish?: (previous: Doc, next: Doc, commit: Commit) => Promise<void | (() => Promise<void>)>; afterPublish?: (commit: Commit) => void; onObserverError?: (error: unknown) => void };
const localActor: Actor = { kind: 'human', id: 'local', name: 'You' };
const MAX_STACK = 200;
const DOC_MAPS = ['pages', 'dividers', 'nodes', 'tokens', 'tokenMeta', 'comments'] as const;
const UNDO_REFUSED = "Can't undo: an agent changed the same layers since. Use History to step back.";
const REDO_REFUSED = "Can't redo: the same layers changed since.";
const pushCapped = <T>(stack: T[], entry: T) => { stack.push(entry); if (stack.length > MAX_STACK) stack.splice(0, stack.length - MAX_STACK); };
const raceSignal = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> => {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'));
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason ?? new Error('Aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() => { if (onAbort) signal.removeEventListener('abort', onAbort); });
};
// A patch's place: up to the first array index, so any two writes inside one array meet. nextId is written by most commits and left out.
const places = (commit: Commit) => [...commit.patches, ...commit.inverse].filter(patch => patch.path[0] !== 'nextId').map(patch => { const at = patch.path.findIndex(key => typeof key === 'number'); return at < 0 ? patch.path : patch.path.slice(0, at); });
// The document is frozen (mutative's auto-freeze keeps commits frozen), so readers share it instead of cloning.
const freeze = <T>(value: T): T => { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const item of Object.values(value)) freeze(item); } return value; };
const overlaps = (commit: Commit, later: Commit[]) => {
  const mine = places(commit);
  return later.some(other => places(other).some(path => mine.some(own => own.length <= path.length ? own.every((key, i) => key === path[i]) : path.every((key, i) => key === own[i]))));
};

export function createStore(deps: Dependencies) {
  validate(deps.doc);
  let doc = freeze(structuredClone(deps.doc));
  let fileName = deps.file;
  let stage = deps.stage;
  let rev = 0;
  let highWater = doc.nextId;
  let chain: Promise<unknown> = Promise.resolve();
  let closing = false;
  // at: when the commit was first made (kept through undo / redo); undone: when a redo entry was undone. Redo checks the commits with at > undone.
  let clock = 0;
  const undoStack: { commit: Commit; at: number }[] = [];
  const redoStack: { commit: Commit; at: number; undone: number; stale?: true }[] = [];
  const listeners = new Set<(commit: Commit) => void>();
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    if (closing) return Promise.reject(Error('Document is closing'));
    const run = () => { if (closing) throw Error('Document is closing'); return fn(); };
    const next = chain.then(run, run);
    chain = next.catch(() => {});
    return next;
  };
  const publish = (next: Doc, commit: Commit) => {
    doc = next; rev = commit.rev; highWater = Math.max(highWater, next.nextId);
    stage?.commit?.(next);
    for (const observer of [deps.afterPublish, ...listeners]) {
      try { observer?.(commit); } catch (error) { deps.onObserverError?.(error); }
    }
  };
  // Takes back a refused commit. Neither step stops the other or hides the refusal: a failure here is reported beside it.
  const undoStaged = async (rollbackHistory: void | (() => Promise<void>), inverse?: Patch[]) => {
    for (const step of [rollbackHistory, inverse && (() => stage!.rollback(inverse))]) {
      try { await step?.(); } catch (error) { (deps.onObserverError ?? console.error)(error); }
    }
  };
  // refusal: the message thrown when the stored patches no longer fit the current document (nothing changes). settle moves the stacks before publish, so observers see them current.
  // turn: the person's current turn, so undo / redo join its History row instead of starting their own.
  const transition = async (base: Commit, patches: Patch[], verb: string, refusal: string, settle: () => void, turn: () => string = () => crypto.randomUUID(), actor = localActor): Promise<Commit> => {
    let next: Doc, actual: Patch[], undo: Patch[];
    try {
      const patched = apply(doc, patches) as Doc;
      [next, actual, undo] = create(doc, draft => {
        for (const field of DOC_MAPS) {
          const prev = doc[field] as Record<string, unknown>;
          const nextMap = patched[field] as Record<string, unknown>;
          if (prev === nextMap) continue;
          const target = draft[field] as Record<string, unknown>;
          for (const key of Object.keys(prev)) if (!Object.hasOwn(nextMap, key)) delete target[key];
          for (const key of Object.keys(nextMap)) if (!Object.hasOwn(prev, key) || prev[key] !== nextMap[key]) target[key] = nextMap[key];
        }
        if (patched.themes !== doc.themes) {
          if (patched.themes === undefined) delete draft.themes;
          else if (!doc.themes) draft.themes = structuredClone(patched.themes);
          else {
            for (const theme of Object.keys(doc.themes)) if (!Object.hasOwn(patched.themes, theme)) delete draft.themes![theme];
            for (const [theme, overrides] of Object.entries(patched.themes)) {
              const prev = Object.hasOwn(doc.themes, theme) ? doc.themes[theme] : undefined;
              if (!prev) draft.themes![theme] = structuredClone(overrides);
              else if (prev !== overrides) {
                const target = draft.themes![theme];
                for (const key of Object.keys(prev)) if (!Object.hasOwn(overrides, key)) delete target[key];
                for (const key of Object.keys(overrides)) if (!Object.hasOwn(prev, key) || prev[key] !== overrides[key]) target[key] = overrides[key];
              }
            }
          }
        }
        if (patched.thumbnail !== doc.thumbnail) {
          if (patched.thumbnail === undefined) delete draft.thumbnail; else draft.thumbnail = patched.thumbnail;
        }
        if (patched.brief !== doc.brief) {
          if (patched.brief === undefined) delete draft.brief; else draft.brief = patched.brief;
        }
        draft.nextId = Math.max(patched.nextId, highWater);
      }, { enablePatches: true, enableAutoFreeze: true }) as unknown as [Doc, Patch[], Patch[]];
      validate(next);
    } catch (error) { throw new Error(refusal, { cause: error }); }
    const commit: Commit = { ...base, id: crypto.randomUUID(), rev: rev + 1, actor, turn: turn(), label: `${verb} ${base.label}`, patches: actual, inverse: undo, created: Object.keys(next.nodes).filter(id => !Object.hasOwn(doc.nodes, id)) };
    let staged = false;
    let rollbackHistory: void | (() => Promise<void>) = undefined;
    try {
      if (stage) { staged = true; await stage.apply(next, actual, new AbortController().signal); }
      rollbackHistory = await deps.beforePublish?.(doc, next, commit);
    } catch (error) {
      await undoStaged(rollbackHistory, staged ? undo : undefined);
      throw error;
    }
    settle();
    publish(next, commit);
    return commit;
  };
  return {
    seal: () => { closing = true; },
    unseal: () => { closing = false; },
    isClosing: () => closing,
    get file() { return fileName; },
    moveFile: (file: string) => { fileName = file; },
    setStage: (next: Stage | undefined) => { stage = next; },
    get rev() { return rev; },
    snapshot: () => doc,
    stacks: () => ({ undo: undoStack.map(entry => entry.commit.id), redo: redoStack.map(entry => entry.commit.id) }),
    can: () => ({ undo: undoStack.some(entry => entry.commit.actor.kind === 'human'), redo: redoStack.length > 0 }),
    subscribe(listener: (commit: Commit) => void) { listeners.add(listener); return () => listeners.delete(listener); },
    run: <T>(read: (doc: Doc) => Promise<T> | T, signal?: AbortSignal, onActiveAbort?: () => void): Promise<T> => {
      if (!signal) return enqueue(async () => read(doc));
      let active = false, settled = false;
      let resolveCaller!: (value: T) => void, rejectCaller!: (error: unknown) => void;
      const caller = new Promise<T>((resolve, reject) => { resolveCaller = resolve; rejectCaller = reject; });
      const abort = () => {
        if (settled) return;
        settled = true;
        rejectCaller(signal.reason ?? Error('Aborted'));
        if (active) { try { onActiveAbort?.(); } catch { /* the read still drains the queue */ } }
      };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      void enqueue(async () => {
        if (signal.aborted) return;
        active = true;
        try { const value = await read(doc); if (!settled) { settled = true; resolveCaller(value); } }
        catch (error) { if (!settled) { settled = true; rejectCaller(error); } }
        finally { active = false; signal.removeEventListener('abort', abort); }
      }).catch(error => { if (!settled) { settled = true; rejectCaller(error); } signal.removeEventListener('abort', abort); });
      return caller;
    },
    exclusive: <T>(fn: () => Promise<T>) => enqueue(fn),
    commit(actor: Actor, turn: string | (() => string), op: Operation | ((doc: Doc) => Promise<Operation>), signal: AbortSignal = new AbortController().signal, inspect?: (next: Doc, result: OpResult) => Promise<void>, options?: { clonePlan?: boolean }) {
      const at = fileName;
      return enqueue(async () => {
        if (at !== fileName) throw new Error('File moved during write');
        if (signal.aborted) throw signal.reason ?? new Error('Aborted');
        const abortStage = () => { void stage?.interrupt?.(); };
        signal.addEventListener('abort', abortStage, { once: true });
        let planned: Operation;
        let measured: ReturnType<WorkerBridge['measureCanvas']> | undefined;
        try {
          planned = typeof op === 'function' ? await raceSignal(op(options?.clonePlan === false ? doc : structuredClone(doc)), signal) : op; // planners may apply ops to their copy unless clonePlan is false
          if (signal.aborted) throw signal.reason ?? new Error('Aborted');
          if (planned.name === 'moveToPage' && stage?.measureCanvas) {
            const page = planned.args.page === 'archive' ? Object.values(doc.pages).find(page => page.archive)?.id : planned.args.page;
            const moving = planned.args.ids.filter(id => doc.nodes[id] && Object.hasOwn(doc.pages, doc.nodes[id].parent) && doc.nodes[id].parent !== page);
            if (moving.length) {
              const existing = Object.values(doc.nodes).filter(node => node.parent === page).map(node => node.id);
              if (moving.length + existing.length > 1) measured = await raceSignal(stage.measureCanvas([...existing, ...moving]).catch(() => undefined), signal);
            }
          }
          const anchors = stage?.measureCanvas ? commentAnchors(doc, planned) : [];
          if (anchors.length) measured = await raceSignal(stage!.measureCanvas!(anchors).catch(() => undefined), signal);
        } catch (error) {
          signal.removeEventListener('abort', abortStage);
          throw error;
        }
        let result: ReturnType<typeof applyOperation> | undefined;
        let next: Doc, patches: Patch[], inverse: Patch[];
        try {
          [next, patches, inverse] = create(doc, draft => {
            draft.nextId = Math.max(draft.nextId, highWater);
            result = applyOperation(draft, planned, measured);
            syncComponents(doc, draft, planned, result, measured);
          }, { enablePatches: true, enableAutoFreeze: true }) as unknown as [Doc, Patch[], Patch[]];
          validate(next);
        } catch (error) {
          signal.removeEventListener('abort', abortStage);
          throw error;
        }
        if (signal.aborted) { signal.removeEventListener('abort', abortStage); throw signal.reason ?? new Error('Aborted'); }
        const commit: Commit = { id: crypto.randomUUID(), rev: rev + 1, actor, turn: typeof turn === 'function' ? turn() : turn, label: label(planned, doc), patches, inverse, touched: result!.touched, created: result!.created, ...(result!.notices && { notices: result!.notices }) };
        let staged = false;
        let rollbackHistory: void | (() => Promise<void>) = undefined;
        try {
          if (stage) { staged = true; await raceSignal(stage.apply(next, patches, signal), signal); }
          if (signal.aborted) throw signal.reason ?? new Error('Aborted');
          if (inspect) await raceSignal(inspect(next, result!), signal);
          signal.removeEventListener('abort', abortStage);
          if (signal.aborted) throw signal.reason ?? new Error('Aborted');
          rollbackHistory = await deps.beforePublish?.(doc, next, commit);
          if (signal.aborted) throw signal.reason ?? new Error('Aborted');
        } catch (error) {
          signal.removeEventListener('abort', abortStage);
          await undoStaged(rollbackHistory, staged ? inverse : undefined);
          throw error;
        }
        // An agent working in the background keeps the person's redo.
        // A conflicting agent commit can later fall off the capped undo stack, so its redo refusal is recorded now.
        pushCapped(undoStack, { commit, at: ++clock }); if (actor.kind === 'human') redoStack.length = 0; else for (const entry of redoStack) if (!entry.stale && overlaps(entry.commit, [commit])) entry.stale = true;
        publish(next, commit);
        return commit;
      });
    },
    undo(turn?: () => string) {
      return enqueue(async () => {
        let index = undoStack.length - 1;
        while (index >= 0 && undoStack[index].commit.actor.kind !== 'human') index--;
        if (index < 0) return null;
        const { commit, at } = undoStack[index];
        if (overlaps(commit, undoStack.slice(index + 1).map(entry => entry.commit))) throw new Error(UNDO_REFUSED);
        return transition(commit, commit.inverse, 'Undo', UNDO_REFUSED, () => { undoStack.splice(index, 1); pushCapped(redoStack, { commit, at, undone: ++clock }); }, turn);
      });
    },
    redo(turn?: () => string) {
      return enqueue(async () => {
        const entry = redoStack.at(-1);
        if (!entry) return null;
        const { commit } = entry;
        if (entry.stale || overlaps(commit, undoStack.filter(later => later.at > entry.undone).map(later => later.commit))) throw new Error(REDO_REFUSED);
        return transition(commit, commit.patches, 'Redo', REDO_REFUSED, () => { redoStack.pop(); pushCapped(undoStack, { commit, at: entry.at }); }, turn);
      });
    },
    undoTurn() {
      return enqueue(async () => {
        const turn = undoStack.at(-1)?.commit.turn;
        if (!turn) return [];
        let start = undoStack.length - 1;
        while (start > 0 && undoStack[start - 1].commit.turn === turn) start--;
        const group = undoStack.slice(start).map(entry => entry.commit);
        const touched: Commit['touched'] = Object.create(null);
        for (const commit of group) for (const [id, properties] of Object.entries(commit.touched)) {
          touched[id] = touched[id] === '*' || properties === '*' ? '*' : [...new Set([...(touched[id] ?? []), ...properties])];
        }
        const combined: Commit = {
          ...group[0],
          label: group.length === 1 ? group[0].label : `${group.length} changes`,
          patches: group.flatMap(c => c.patches),
          inverse: [...group].reverse().flatMap(c => c.inverse),
          created: group.flatMap(c => c.created),
          touched,
        };
        // The turn is on top, so only the validation in transition can refuse; that throws instead of returning [].
        const at = undoStack.at(-1)!.at;
        return [await transition(combined, combined.inverse, 'Undo', UNDO_REFUSED, () => { undoStack.splice(start); pushCapped(redoStack, { commit: combined, at, undone: ++clock }); })];
      });
    },
    async reloadInExclusive(next: Doc) {
        validate(next);
        const replacement = structuredClone(next);
        replacement.nextId = Math.max(highWater, replacement.nextId);
        freeze(replacement);
        if (stage?.mount) {
          try { await stage.mount(replacement); }
          catch (error) { await stage.mount(doc); throw error; }
        }
        doc = replacement;
        highWater = Math.max(highWater, doc.nextId);
        stage?.commit?.(doc);
        rev++;
        undoStack.length = 0; redoStack.length = 0;
        return doc;
    },
  };
}
