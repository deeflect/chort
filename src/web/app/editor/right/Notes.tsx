// Developer notes: the inspector's Notes section (one node, or the page when nothing is selected) and the Notes tab,
// which lists the current page's notes in canvas order and copies them as Markdown. Notes are plain text, never HTML.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { NOTE_MAX } from '../../../../shared/config.ts';
import type { Doc, Node } from '../../../../shared/types.ts';
import { client, getUi } from '../../store.ts';
import { useCopy } from '../../ui/Agents.tsx';
import { Button, TextArea } from '../../ui/controls.tsx';
import { notesMarkdown, pageNotes } from '../logic.ts';
import { reveal, run, select, useEditor } from '../state.ts';
import { Section } from './styles/Section.tsx';

// Blur, ⌘Enter and unmount (selection, tab or page change; the field is keyed by id) commit a changed note; Escape reverts the unsaved text.
export function NoteField({ id, note = '' }: { id: string; note?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const unsaved = useRef<string | null>(null);
  // The file this field was mounted for: an unmount caused by switching files still saves to it, never to the new one.
  const file = useRef(getUi().active);
  const commit = (text: string) => {
    unsaved.current = null;
    if (text === note) return setDraft(null);
    void run({ name: 'setNote', args: { id, note: text } }).then(() => setDraft(null));
  };
  useEffect(() => () => {
    if (unsaved.current === null) return;
    const operation = { name: 'setNote', args: { id, note: unsaved.current } } as const;
    if (file.current === getUi().active) void run(operation);
    else if (file.current) void client.op(file.current, operation).catch(() => {});
  }, [id]);
  return <Section title="Notes">
    <TextArea className="ins-note" aria-label="Note" maxLength={NOTE_MAX} placeholder="Motion, states, anything the build should know"
      value={draft ?? note} onChange={event => { unsaved.current = event.currentTarget.value; setDraft(unsaved.current); }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); commit(event.currentTarget.value); }
        else if (event.key === 'Escape') { event.preventDefault(); unsaved.current = null; setDraft(null); const el = event.currentTarget; requestAnimationFrame(() => el.blur()); }
      }}
      onBlur={event => commit(event.currentTarget.value)} />
  </Section>;
}

export function BriefField({ brief = '' }: { brief?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const unsaved = useRef<string | null>(null);
  const file = useRef(getUi().active);
  const commit = (text: string) => {
    unsaved.current = null;
    if (text === brief) return setDraft(null);
    void run({ name: 'setBrief', args: { brief: text } }).then(() => setDraft(null));
  };
  useEffect(() => () => {
    if (unsaved.current === null) return;
    const operation = { name: 'setBrief', args: { brief: unsaved.current } } as const;
    if (file.current === getUi().active) void run(operation);
    else if (file.current) void client.op(file.current, operation).catch(() => {});
  }, []);
  return <Section title="Brief">
    <TextArea className="ins-note brief-note" aria-label="Brief" maxLength={NOTE_MAX}
      placeholder="Goal, direction, tone"
      value={draft ?? brief} onChange={event => { unsaved.current = event.currentTarget.value; setDraft(unsaved.current); }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); commit(event.currentTarget.value); }
        else if (event.key === 'Escape') { event.preventDefault(); unsaved.current = null; setDraft(null); const el = event.currentTarget; requestAnimationFrame(() => el.blur()); }
      }}
      onBlur={event => commit(event.currentTarget.value)} />
  </Section>;
}

function Entry({ node, label, text, kind, selected }: { node?: Node; label: string; text?: string; kind: 'page' | 'board' | 'layer'; selected: boolean }) {
  return <button type="button" className={`note-entry interactive is-${kind}${selected ? ' is-selected' : ''}`}
    onClick={() => { if (!node) return select([]); select([node.id]); reveal(node.id); }}>
    <span className={kind === 'layer' ? 'mono note-label' : 'note-label'}>{label}</span>
    {text && <span className="note-text">{text}</span>}
  </button>;
}

export function NotesView({ file, doc, rev, page, selection }: { file: string; doc: Doc | null; rev?: number; page: string | null; selection: string[] }) {
  const [copied, copy] = useCopy();
  const current = doc && page ? doc.pages[page] : undefined;
  // The client patches doc in place, so changes to notes or tree order invalidate by revision.
  const boards = useMemo(() => doc && page ? pageNotes(doc, page) : [], [doc, page, rev]);
  if (!doc || !current) return <div className="right-body" />;
  return <div className="right-body">
    <BriefField key={file} brief={doc.brief} />
    {!current.note && !boards.length
      ? <div className="notes-empty">
          <p>No notes on this page</p>
          <p className="notes-dim">Select a layer and write one in the inspector.</p>
        </div>
      : <>
          <div className="notes-head"><Button icon={copied ? Check : Copy} onClick={() => copy(notesMarkdown(doc, current.id, boards))}>Copy as Markdown</Button></div>
          {current.note && <div className="note-group"><Entry label={current.name} text={current.note} kind="page" selected={false} /></div>}
          {boards.map(({ node, layers }) => <div key={node.id} className="note-group">
            <Entry node={node} label={node.name} text={node.note} kind="board" selected={selection.includes(node.id)} />
            {layers.map(layer => <Entry key={layer.id} node={layer} label={layer.name} text={layer.note} kind="layer" selected={selection.includes(layer.id)} />)}
          </div>)}
        </>}
  </div>;
}

export function Notes() {
  const { file, doc, page, selection } = useEditor();
  return <NotesView file={file} doc={doc} rev={client.documents.get(file)?.rev} page={page} selection={selection} />;
}
