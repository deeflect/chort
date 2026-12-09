import { useCallback, useEffect, useRef, useState } from 'react';
import type { CodeMethods, CodeToken, Status, Thread } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import type { Draft, Pick } from './model.ts';

type Result<K extends keyof CodeMethods> = CodeMethods[K]['result'];
type Change =
  | { kind: 'token' | 'text'; key: string; value: string; hash: string }
  | { kind: 'style'; key: string; value: string; hash: string };
export function useProject(file: string) {
  const [project, setProject] = useState<Result<'code/open'> | null>(null);
  const [mounts, setMounts] = useState<Result<'code/start'>['boards']>([]);
  const [elementMounts, setElementMounts] = useState<Result<'code/start'>['boards']>([]);
  const [componentMounts, setComponentMounts] = useState<Result<'code/start'>['boards']>([]);
  const [status, setStatus] = useState<Status>({ running: false, origin: null, error: null });
  const [theme, setTheme] = useState<Result<'code/tokens'>>({ hash: '', tokens: [] });
  const [threads, setThreads] = useState<Thread[]>([]);
  const [report, setReport] = useState<Result<'code/check'> | null>(null);
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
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
      revision: number | undefined;
    let manifest = project.manifest.boards;
    let elements = project.manifest.system?.elements ?? [];
    let components = project.manifest.system?.components ?? [];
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
          setReport(null);
          setError('');
          setProject(await api('code/open', { file }));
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
        const metaChanged = nextThumbs !== lastThumbs || nextUsage !== lastUsage;
        const restarted = lastOrigin !== undefined && lastOrigin !== next.origin;
        if (changed || metaChanged) {
          setProject(
            (p) =>
              p && {
                ...p,
                manifest: { ...p.manifest, boards, system: layout.system },
                systemUsage: layout.systemUsage,
                boardThumbs: layout.boardThumbs,
                boardThumbSizes: layout.boardThumbSizes,
                portRefs: layout.portRefs,
              },
          );
          lastThumbs = nextThumbs;
          lastUsage = nextUsage;
        }
        if (next.running && (changed || restarted)) {
          const updated = await api('code/start', { file });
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
        if (passes++ % 4 === 0) await refreshThreads();
        if (revision !== next.revision || passes === 1 || restarted) {
          await refreshTheme();
          revision = next.revision;
        }
      } catch (e) {
        if (live) fail(e);
      }
      if (live) timer = window.setTimeout(refresh, 1500);
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [file, project?.trusted, start, refreshTheme, refreshThreads, fail]);
  const trust = async () => {
    try {
      await api('code/trust', { file });
      setProject((p) => p && { ...p, trusted: true });
    } catch (e) {
      fail(e);
    }
  };
  async function edit(change: Change, next: string) {
    if (change.kind === 'token') return api('code/token', { file, name: change.key, value: next, hash: change.hash });
    if (change.kind === 'text') return api('code/text', { file, source: change.key, text: next, hash: change.hash });
    return api('code/style', { file, source: change.key, revert: next, hash: change.hash });
  }
  async function commit(change: Change, next: string, conflict?: () => void) {
    if (change.value === next) return true;
    if (lock.current) return false;
    lock.current = true;
    setEditing(true);
    try {
      const result = await edit(change, next);
      if (result.conflict) {
        if (conflict) conflict();
        else setError('The token changed. Review its current value.');
      } else setHistory((h) => [...h, { ...change, hash: result.hash }]);
      if (change.kind === 'token') await refreshTheme();
      return !result.conflict;
    } catch (e) {
      fail(e);
      return false;
    } finally {
      lock.current = false;
      setEditing(false);
    }
  }
  async function styleEdit(source: string, prop: string, value: string) {
    if (lock.current) return false;
    lock.current = true;
    setEditing(true);
    try {
      const result = await api('code/style', { file, source, prop, value });
      if (result.conflict) {
        setError('This element cannot be styled directly. Leave a comment instead.');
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
  async function undo() {
    const last = history.at(-1);
    if (!last || lock.current) return;
    lock.current = true;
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
  async function comment(pick: Pick, text: string) {
    await api('code/comment', {
      file,
      boardId: pick.boardId,
      source: pick.source,
      instanceHint: pick.instanceHint,
      offset: pick.offset,
      text,
    });
    await refreshThreads();
  }
  async function threadAction(t: Thread, action: 'reply' | 'resolve' | 'delete', text?: string) {
    if (action === 'reply') await api('code/reply', { file, id: t.id, text: text! });
    else if (action === 'resolve') await api('code/resolve', { file, id: t.id, resolved: t.status !== 'resolved' });
    else await api('code/delete-comment', { file, id: t.id });
    await refreshThreads();
  }
  async function originAction(id: string, action: 'refresh' | 'clear-seeded' | 'unlink') {
    try {
      await api('code/origin', { file, id, action });
      const layout = await api('code/layout', { file });
      const boards = layout.boards.map(({ columns, row, ...board }) => board);
      setProject((p) => p && {
        ...p,
        manifest: { ...p.manifest, boards, system: layout.system },
        portRefs: layout.portRefs,
      });
    } catch (e) {
      fail(e);
    }
  }
  async function check() {
    setChecking(true);
    try {
      setReport(await api('code/check', { file }));
    } catch (e) {
      fail(e);
    } finally {
      setChecking(false);
    }
  }
  return {
    project,
    mounts,
    elementMounts,
    componentMounts,
    status,
    theme,
    threads,
    report,
    starting,
    editing,
    checking,
    history,
    error,
    setError,
    fail,
    trust,
    start,
    check,
    comment,
    threadAction,
    originAction,
    undo,
    style: styleEdit,
    token: (token: CodeToken, value: string, hash: string) => commit({ kind: 'token', key: token.name, value: token.value, hash }, value),
    text: (draft: Extract<Draft, { kind: 'text' }>, value: string, conflict: () => void) =>
      commit({ kind: 'text', key: draft.pick.source, value: draft.text, hash: draft.hash }, value, conflict),
    literal: (source: string, from: string, next: string, hash: string, conflict?: () => void) =>
      commit({ kind: 'text', key: source, value: from, hash }, next, conflict),
  };
}
export type ProjectState = ReturnType<typeof useProject>;
