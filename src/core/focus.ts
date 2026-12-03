type Focus = { file: string | null; page: string | null };

export function createFocus() {
  let value: Focus = { file: null, page: null };
  const sessions = new Map<string, Focus>();
  let selection: { owner: object; file: string; ids: string[] } | null = null;
  const current = (sessionId?: string) => (sessionId ? sessions.get(sessionId) : undefined) ?? value;
  return {
    get: (sessionId?: string) => current(sessionId),
    pageFor: (file: string, sessionId?: string) => { const cur = current(sessionId); return cur.file === file ? cur.page : null; },
    set: (file: string | null, page: string | null, sessionId?: string) => {
      if (sessionId) {
        sessions.delete(sessionId);
        sessions.set(sessionId, { file, page });
        if (sessions.size > 200) sessions.delete(sessions.keys().next().value!);
      } else {
        value = { file, page };
      }
    },
    getSelection: (file: string) => selection?.file === file ? selection.ids : [],
    select: (owner: object, file: string, ids: string[]) => { selection = { owner, file, ids }; },
    clearSelection: (owner: object) => { if (selection?.owner === owner) selection = null; },
    move: (from: string, to: string | null) => {
      if (value.file === from) value = { file: to, page: to ? value.page : null };
      for (const [id, entry] of sessions) if (entry.file === from) sessions.set(id, { file: to, page: to ? entry.page : null });
      if (selection?.file === from) selection = to ? { ...selection, file: to } : null;
    },
  };
}
