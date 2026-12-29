import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodeArea, CodeMethods, CodeToken, FrameCall, OutlineNode, PropRefusal, PropValue, Status, Thread } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import { getUi, useUi } from '../store.ts';
import { astroElements } from './astro-elements.ts';
import type { Draft, Pick } from './model.ts';
import { changesSince } from './presence.ts';

type Result<K extends keyof CodeMethods> = CodeMethods[K]['result'];
type Change =
  | { kind: 'token' | 'text'; theme?: string; key: string; value: string; hash: string }
  | { kind: 'style' | 'prop'; key: string; value: string; hash: string };
const PROP_REFUSALS: Record<PropRefusal, string> = {
  stale: 'The source changed since this preview rendered. Select the element again.',
  computed: 'This prop is computed in code. Leave a comment to change it.',
  ambiguous: 'A spread or repeated attribute also sets this prop. Leave a comment to change it.',
  repeated: 'This call renders more than one instance. Leave a comment to change it.',
  unregistered: 'Chort could not locate this component’s props in the project.',
};
export function useProject(file: string, outlines: Record<string, OutlineNode[]>) {
  const { manualEditing } = useUi();
  const [project, setProject] = useState<Result<'code/open'> | null>(null);
  const [mounts, setMounts] = useState<Result<'code/start'>['boards']>([]);
  const [elementMounts, setElementMounts] = useState<Result<'code/start'>['boards']>([]);
  const [componentMounts, setComponentMounts] = useState<Result<'code/start'>['boards']>([]);
  const [status, setStatus] = useState<Status>({ running: false, origin: null, error: null });
  const [theme, setTheme] = useState<Result<'code/tokens'>>({ hash: '', tokens: [] });
  const [threads, setThreads] = useState<Thread[]>([]);
  const [resolved, setResolved] = useState<Thread | null>(null);
  useEffect(() => {
    if (!resolved) return;
    const timer = setTimeout(() => setResolved(null), 6000);
    return () => clearTimeout(timer);
  }, [resolved]);
  const [report, setReport] = useState<Result<'code/check'> | null>(null);
  const checkGeneration = useRef(0);
  const clearReport = useCallback(() => {
    checkGeneration.current++;
    setReport(null);
  }, []);
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [changed, setChanged] = useState<string[]>([]); // source files just changed on disk, not by an edit made here
  const edited = useRef(0);
  useEffect(() => { edited.current = Date.now(); }, [editing]);
  useEffect(() => {
    if (!changed.length) return;
    const timer = setTimeout(() => setChanged([]), 4000);
    return () => clearTimeout(timer);
  }, [changed]);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState(''); // of the status poll alone: the next good poll clears it
  const closedPollError = useRef(''); // the poll repeats every pass: once closed, the same message stays closed
  const [history, setHistory] = useState<Change[]>([]);
  const lock = useRef(false);
  const fail = useCallback((e: unknown) => setError(e instanceof Error ? e.message : String(e)), []);
  const refreshThreads = useCallback(async () => {
    const next = await api('code/comments', { file });
    setThreads((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [file]);
  const refreshTheme = useCallback(async () => {
    const next = await api('code/tokens', { file });
    setTheme((prev) => (prev.hash === next.hash && JSON.stringify(prev.tokens) === JSON.stringify(next.tokens) ? prev : next));
  }, [file]);
  const start = useCallback(async () => {
    setStarting(true);
    setError('');
    try {
      const result = await api('code/start', { file });
      setMounts(result.boards);
      setElementMounts(result.elements ?? []);
      setComponentMounts(result.components ?? []);
      setStatus({ running: true, origin: result.origin, error: null });
    } catch (e) {
      fail(e);
    } finally {
      setStarting(false);
    }
  }, [file, fail]);
  useEffect(() => {
    let live = true;
    api('code/open', { file }).then((p) => {
      if (live) setProject(p);
    }, fail);
    return () => {
      live = false;
    };
  }, [file, fail]);
  useEffect(() => {
    if (!project?.trusted) return;
    void start();
    let live = true,
      timer: number,
      passes = 0,
      pollFailures = 0,
      revision: number | undefined;
    let manifest = project.manifest.boards;
    let elements = project.manifest.system?.elements ?? [];
    let components = project.manifest.system?.components ?? [];
    let lastShared = JSON.stringify(project.manifest.shared);
    let lastUsage = JSON.stringify(project.systemUsage ?? null);
    let lastThumbs = JSON.stringify([project.boardThumbs ?? {}, project.boardThumbSizes ?? {}, project.portRefs ?? {}]);
    let lastOrigin: string | null | undefined;
    async function refresh() {
      try {
        const layout = await api('code/layout', { file });
        if (!live) return;
        if (!layout.trusted) {
          setMounts([]);
          setElementMounts([]);
          setComponentMounts([]);
          setTheme({ hash: '', tokens: [] });
          setThreads([]);
          setHistory([]);
          clearReport();
          setError('');
          const reopened = await api('code/open', { file });
          if (live) setProject(reopened);
          return;
        }
        if (layout.unlinked) {
          const message = 'Link the trusted repo checkout first';
          setStatus({ running: false, origin: null, error: null });
          if (live && message !== closedPollError.current) setPollError(message);
          pollFailures = Math.min(pollFailures + 1, 4);
          if (live) timer = window.setTimeout(refresh, 1500 * 2 ** pollFailures);
          return;
        }
        const next = await api('code/status', { file });
        if (!live) return;
        setStatus((prev) =>
          prev.running === next.running && prev.origin === next.origin && prev.error === next.error && prev.revision === next.revision ? prev : next,
        );
        const boards = layout.boards.map(({ columns, row, ...board }) => board);
        const nextElements = layout.system?.elements ?? [];
        const nextComponents = layout.system?.components ?? [];
        const nextUsage = JSON.stringify(layout.systemUsage ?? null);
        const nextThumbs = JSON.stringify([layout.boardThumbs ?? {}, layout.boardThumbSizes ?? {}, layout.portRefs ?? {}]);
        const changed =
          JSON.stringify(boards) !== JSON.stringify(manifest) ||
          JSON.stringify(nextElements) !== JSON.stringify(elements) ||
          JSON.stringify(nextComponents) !== JSON.stringify(components);
        const nextShared = JSON.stringify(layout.shared);
        const metaChanged = nextShared !== lastShared || nextThumbs !== lastThumbs || nextUsage !== lastUsage;
        const paths = changesSince(revision, next);
        if (paths.length && !lock.current && Date.now() - edited.current > 3000) setChanged(paths);
        const restarted = lastOrigin !== undefined && lastOrigin !== next.origin;
        if (changed || restarted) clearReport();
        else if (revision !== undefined && revision !== next.revision) {
          // Polling can first observe an edit after a fresh check for that edit has started.
          // The service checks the source revision again when the run finishes.
          setReport(prev => prev && prev.runnerRevision === next.revision ? prev : null);
        }
        if (changed || metaChanged) {
          setProject(
            (p) =>
              p && {
                ...p,
                manifest: { ...p.manifest, boards, shared: layout.shared, system: layout.system },
                systemUsage: layout.systemUsage,
                boardThumbs: layout.boardThumbs,
                boardThumbSizes: layout.boardThumbSizes,
                portRefs: layout.portRefs,
              },
          );
          lastThumbs = nextThumbs;
          lastUsage = nextUsage;
          lastShared = nextShared;
        }
        if (next.running && (changed || restarted)) {
          const updated = await api('code/start', { file });
          if (!live) return;
          const previous = manifest,
            prevEls = elements,
            prevCmps = components;
          setMounts((old) =>
            updated.boards.map((m) => {
              const before = previous.find((b) => b.id === m.id),
                after = boards.find((b) => b.id === m.id);
              return !restarted && before && before.module === after?.module && before.export === after.export
                ? (old.find((b) => b.id === m.id) ?? m)
                : m;
            }),
          );
          setElementMounts((old) =>
            (updated.elements ?? []).map((m) => {
              const before = prevEls.find((e) => e.id === m.id),
                after = nextElements.find((e) => e.id === m.id);
              return !restarted && before && before.module === after?.module && before.export === after.export
                ? (old.find((e) => e.id === m.id) ?? m)
                : m;
            }),
          );
          setComponentMounts((old) =>
            (updated.components ?? []).map((m) => {
              const before = prevCmps.find((c) => c.id === m.id),
                after = nextComponents.find((c) => c.id === m.id);
              return !restarted && before && before.module === after?.module && before.export === after.export
                ? (old.find((c) => c.id === m.id) ?? m)
                : m;
            }),
          );
        }
        manifest = boards;
        elements = nextElements;
        components = nextComponents;
        lastOrigin = next.origin;
        if (passes++ % 4 === 0 || revision !== next.revision) await refreshThreads();
        if (revision !== next.revision || passes === 1 || restarted) {
          await refreshTheme();
          revision = next.revision;
        }
        closedPollError.current = '';
        pollFailures = 0;
        if (live) setPollError('');
      } catch (e) {
        pollFailures = Math.min(pollFailures + 1, 4);
        const message = e instanceof Error ? e.message : String(e);
        if (live && message !== closedPollError.current) setPollError(message);
      }
      if (live) timer = window.setTimeout(refresh, pollFailures ? 1500 * 2 ** pollFailures : 1500);
    }
    void refresh();
    return () => {
      live = false;
      setPollError('');
      clearTimeout(timer);
    };
  }, [file, project?.trusted, start, refreshTheme, refreshThreads, fail]);
  const trust = async () => {
    try {
      await api('code/trust', { file, astro: project?.manifest.boards.some(board => board.module.endsWith('.astro')) });
      setProject((p) => p && { ...p, trusted: true });
    } catch (e) {
      fail(e);
    }
  };
  // The grant is for the folder the owner just reviewed: the core refuses if it changed underneath.
  const setProjectMode = async (on: boolean) => {
    const mode = project?.projectMode;
    if (!mode) return;
    setError('');
    try {
      await api('code/project-mode', { file, project: on, identity: mode.identity });
      clearReport();
      setProject(await api('code/open', { file }));
      await start();
    } catch (e) {
      fail(e);
      api('code/open', { file }).then(setProject, () => {});
    }
  };
  async function edit(change: Change, next: string) {
    if (change.kind === 'token') return api('code/token', { file, name: change.key, theme: change.theme, value: next, hash: change.hash });
    if (change.kind === 'text') return api('code/text', { file, source: change.key, text: next, hash: change.hash });
    if (change.kind === 'prop') return api('code/prop', { file, source: change.key, revert: next, hash: change.hash });
    return api('code/style', { file, source: change.key, revert: next, hash: change.hash });
  }
  async function commit(change: Change, next: string, conflict?: () => void) {
    if (change.value === next) return change.hash;
    if (!getUi().manualEditing || lock.current) return null;
    lock.current = true;
    clearReport();
    setEditing(true);
    try {
      const result = await edit(change, next);
      if (result.conflict) {
        if (conflict) conflict();
        else setError('The token changed. Review its current value.');
      } else setHistory((h) => [...h, { ...change, hash: result.hash }]);
      if (change.kind === 'token') await refreshTheme();
      return result.conflict ? null : result.hash;
    } catch (e) {
      fail(e);
      return null;
    } finally {
      lock.current = false;
      setEditing(false);
    }
  }
  async function styleEdit(source: string, hash: string | undefined, prop: string, value: string) {
    if (!hash) {
      setError('Select this element again to edit its current source.');
      return false;
    }
    if (!getUi().manualEditing || lock.current) return false;
    lock.current = true;
    clearReport();
    setEditing(true);
    try {
      const result = await api('code/style', { file, source, hash, prop, value });
      if (result.conflict) {
        setError('Select the element again. If its style is dynamic, leave a comment.');
        return false;
      }
      if (result.revert !== undefined) setHistory((h) => [...h, { kind: 'style', key: source, value: result.revert!, hash: result.hash }]);
      return true;
    } catch (e) {
      fail(e);
      return false;
    } finally {
      lock.current = false;
      setEditing(false);
    }
  }
  async function propEdit(call: FrameCall, name: string, value: PropValue | undefined) {
    if (!getUi().manualEditing || lock.current) return false;
    lock.current = true;
    clearReport();
    setEditing(true);
    try {
      const result = await api('code/prop', { file, source: call.source, hash: call.hash, name, value, reset: value === undefined, instances: call.count });
      if (result.conflict) {
        setError(PROP_REFUSALS[result.reason ?? 'stale']);
        return false;
      }
      if (result.revert !== undefined) setHistory((h) => [...h, { kind: 'prop', key: call.source, value: result.revert!, hash: result.hash }]);
      return true;
    } catch (e) {
      fail(e);
      return false;
    } finally {
      lock.current = false;
      setEditing(false);
    }
  }
  async function undo() {
    const last = history.at(-1);
    if (!getUi().manualEditing || !last || lock.current) return;
    lock.current = true;
    clearReport();
    setEditing(true);
    try {
      const result = await edit(last, last.value);
      if (result.conflict) setError('The source changed. This edit cannot be undone.');
      setHistory((h) => h.slice(0, -1));
      if (last.kind === 'token') await refreshTheme();
    } catch (e) {
      fail(e);
    } finally {
      lock.current = false;
      setEditing(false);
    }
  }
  async function comment(pick: Pick, text: string, area?: CodeArea, state?: string) {
    setError(''); // the last try's failure
    await api('code/comment', {
      file,
      boardId: pick.boardId,
      source: pick.source,
      sourceHash: pick.hash,
      call: pick.call,
      instanceHint: pick.instanceHint,
      offset: pick.offset,
      area,
      state: state || undefined,
      text,
    });
    await refreshThreads();
  }
  async function threadAction(t: Thread, action: 'reply' | 'resolve' | 'delete', text?: string) {
    setError('');
    if (action === 'reply') await api('code/reply', { file, id: t.id, text: text! });
    else if (action === 'resolve') {
      await api('code/resolve', { file, id: t.id, resolved: t.status !== 'resolved' });
      setResolved(t.status === 'open' ? t : null);
    }
    else {
      await api('code/delete-comment', { file, id: t.id });
      setResolved((prev) => (prev?.id === t.id ? null : prev));
    }
    await refreshThreads();
  }
  async function undoResolve() {
    if (!resolved) return;
    setResolved(null);
    try {
      await api('code/resolve', { file, id: resolved.id, resolved: false });
      await refreshThreads();
    } catch (e) {
      fail(e);
    }
  }
  async function originAction(id: string, action: 'refresh' | 'clear-seeded' | 'unlink') {
    try {
      const result = await api('code/origin', { file, id, action });
      clearReport();
      if (result.warnings?.length) setError(result.warnings.join('\n'));
      const layout = await api('code/layout', { file });
      const boards = layout.boards.map(({ columns, row, ...board }) => board);
      setProject((p) => p && {
        ...p,
        manifest: { ...p.manifest, boards, shared: layout.shared, system: layout.system },
        portRefs: layout.portRefs,
      });
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }
  async function check(final = false) {
    clearReport();
    setChecking(true);
    try {
      const generation = checkGeneration.current;
      const result = await api('code/check', { file, final });
      if (generation === checkGeneration.current) setReport(result);
    } catch (e) {
      fail(e);
    } finally {
      setChecking(false);
    }
  }
  const display = useMemo(() => astroElements(project, mounts, outlines), [project, mounts, outlines]);
  return {
    manualEditing,
    ...display,
    elementMounts,
    mounts,
    componentMounts,
    status,
    theme,
    threads,
    report,
    starting,
    editing,
    changed,
    checking,
    history,
    error: error || pollError,
    setError: (next: string) => {
      setError(next);
      if (next) return;
      if (pollError) closedPollError.current = pollError;
      setPollError('');
    },
    fail,
    trust,
    setProjectMode,
    start,
    check,
    comment,
    threadAction,
    resolved,
    undoResolve,
    refreshThreads,
    originAction,
    undo,
    style: styleEdit,
    prop: propEdit,
    token: (token: CodeToken, value: string, hash: string) => commit({ kind: 'token', key: token.name, theme: token.theme, value: token.value, hash }, value),
    text: (draft: Extract<Draft, { kind: 'text' }>, value: string, conflict: () => void) =>
      commit({ kind: 'text', key: draft.pick.source, value: draft.text, hash: draft.hash }, value, conflict),
    literal: (source: string, from: string, next: string, hash: string, conflict?: () => void) =>
      commit({ kind: 'text', key: source, value: from, hash }, next, conflict),
  };
}
export type ProjectState = ReturnType<typeof useProject>;
export const idleHint = (state: ProjectState) => (state.project?.trusted === false ? 'Trust this project to inspect' : 'Start preview to inspect');
