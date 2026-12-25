// Developer notes in the Inspect tab: one selected layer's or board's note near the top, and Brief & notes when nothing is selected
// (file brief, page note, then the page's noted boards and layers, which jump to the layer). Notes are plain text, never HTML.
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronRight, Code2, Ellipsis, MessageCircle, StickyNote } from 'lucide-react';
import { NOTE_MAX } from '../../../../shared/config.ts';
import type { Operation } from '../../../../shared/ops.ts';
import type { Doc, Node } from '../../../../shared/types.ts';
import { useLinkedProject } from '../../ProjectNav.tsx';
import { Menu } from '../../ui/Menu.tsx';
import { client, getUi } from '../../store.ts';
import { Field, IconButton, ItemRow, PlainButton, Row, TextArea } from '../../ui/controls.tsx';
import { Tooltip } from '../../ui/Tooltip.tsx';
import { icon } from '../Layers.tsx';
import { pageNotes } from '../logic.ts';
import { jumpToNode } from '../state.ts';
import { editLayers } from '../editLayers.ts';
import { Fields, Locked, Section } from './styles/Section.tsx';

// Blur, ⌘Enter and unmount (callers key the field by file, page or node) commit a changed note; Escape reverts the unsaved text.
function NoteText({ value = '', save, label, placeholder, className = '', autoFocus, onBlur }: {
  value?: string; save: (text: string) => Operation; label: string; placeholder: string; className?: string; autoFocus?: boolean; onBlur?: (text: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const unsaved = useRef<string | null>(null);
  // The file this field was mounted for: an unmount caused by switching files still saves to it, never to the new one.
  const file = useRef(getUi().active);
  const commit = (text: string) => {
    unsaved.current = null;
    if (text === value) return setDraft(null);
    void editLayers(save(text)).then(() => setDraft(null));
  };
  useEffect(() => () => {
    if (unsaved.current === null) return;
    const operation = save(unsaved.current);
    if (file.current === getUi().active) void editLayers(operation);
    else if (file.current) void client.op(file.current, operation).catch(() => {});
  }, []);
  return <TextArea className={`ins-note ${className}`} aria-label={label} maxLength={NOTE_MAX} placeholder={placeholder} autoFocus={autoFocus}
    value={draft ?? value} onChange={event => { unsaved.current = event.currentTarget.value; setDraft(unsaved.current); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); commit(event.currentTarget.value); }
      else if (event.key === 'Escape') { event.preventDefault(); unsaved.current = null; setDraft(null); const el = event.currentTarget; requestAnimationFrame(() => el.blur()); }
    }}
    onBlur={event => { commit(event.currentTarget.value); onBlur?.(event.currentTarget.value); }} />;
}

const NOTE_PLACEHOLDER = 'Motion, states, anything the build should know';
const noteOf = (id: string) => (text: string): Operation => ({ name: 'setNote', args: { id, note: text } });

// The selection's name: a click edits it in place; Enter or blur saves, Escape keeps the old name.
function LayerName({ node }: { node: Node }) {
  const [renaming, setRenaming] = useState(false);
  if (useContext(Locked)) return <h3 className="ins-title">{node.name}</h3>;
  if (!renaming) return <h3 className="ins-title"><Tooltip label="Rename" keys="F2">
    <PlainButton className="ins-name interactive" aria-label={`Rename ${node.name}`} onClick={() => setRenaming(true)}>{node.name}</PlainButton>
  </Tooltip></h3>;
  return <Field className="field-inline ins-rename" aria-label="Name" defaultValue={node.name} autoFocus onFocus={event => event.currentTarget.select()}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Enter') event.currentTarget.blur();
      if (event.key === 'Escape') { event.currentTarget.value = node.name; event.currentTarget.blur(); }
    }}
    onBlur={event => {
      const name = event.currentTarget.value.trim();
      setRenaming(false);
      if (name && name !== node.name) void editLayers({ name: 'renameNodes', args: { ids: [node.id], name } });
    }} />;
}

// One selected layer or board: its name, then its note, or one quiet row that adds it.
export function LayerNote({ doc, node }: { doc: Doc; node: Node }) {
  const [adding, setAdding] = useState(false);
  const Icon = icon(doc, node);
  const kind = doc.pages[node.parent] ? 'Board note' : 'Layer note';
  const project = useLinkedProject(client.current ?? '');
  const [anchor, setAnchor] = useState<DOMRect>();
  // A linked child can open its own implementation or the closest implemented ancestor.
  let target: Node | undefined = node;
  while (target && !project?.origins?.includes(target.id)) target = doc.nodes[target.parent];
  const send = (intent: 'open' | 'implement' | 'suggest') => {
    const ids = [target?.id ?? node.id];
    window.dispatchEvent(new CustomEvent('chort:send-to-code', { detail: { ids, intent } }));
  };
  return <section className="ins-section" aria-label={doc.pages[node.parent] ? 'Board' : 'Layer'}>
    <div className="ins-head">
      <Icon size={14} strokeWidth={1.5} className="ins-note-icon" aria-hidden />
      <LayerName node={node} />
      {project && <Tooltip label="Code actions"><IconButton icon={Ellipsis} label="Code actions" aria-haspopup="menu" aria-expanded={!!anchor}
        onClick={event => setAnchor(event.currentTarget.getBoundingClientRect())} /></Tooltip>}
    </div>
    {anchor && <Menu anchor={anchor} label="Code actions" align="end" onClose={() => setAnchor(undefined)} items={[
      target ? { label: 'Open implementation', icon: ArrowUpRight, onSelect: () => send('open') }
        : { label: 'Create from draft…', icon: Code2, onSelect: () => send('implement') },
      { label: 'Comment on screen…', icon: MessageCircle, onSelect: () => send('suggest') },
    ]} />}
    <Fields className="ins-body">
      {adding || node.note
        ? <NoteText key={node.id} label={kind} placeholder={NOTE_PLACEHOLDER} value={node.note} save={noteOf(node.id)} autoFocus={adding}
            onBlur={text => { if (!text) setAdding(false); }} />
        : <Row size="small" className="ins-note-add" icon={StickyNote} label="Add note" aria-label={`Add ${kind.toLowerCase()}`} onClick={() => setAdding(true)} />}
    </Fields>
  </section>;
}

// Session-wide, so jumping to a noted layer and back keeps Brief & notes open.
let briefOpen = false;

// Nothing selected: the file brief, the page note and the page's noted boards and layers, folded under one row with their count.
export function BriefNotes({ file, doc, page }: { file: string; doc: Doc; page: string }) {
  const [open, setOpen] = useState(briefOpen);
  const rev = client.documents.get(file)?.rev;
  // The client patches doc in place, so changes to notes or tree order invalidate by revision.
  const boards = useMemo(() => pageNotes(doc, page), [doc, page, rev]);
  const noted = boards.flatMap(({ node, layers }) => node.note ? [node, ...layers] : layers);
  const count = (doc.pages[page]?.note ? 1 : 0) + noted.length;
  return <Section title="Brief & notes" count={count || undefined} open={open} onToggle={() => { briefOpen = !open; setOpen(briefOpen); }}>
    <span className="ins-note-label" aria-hidden>File brief</span>
    <NoteText key={file} className="brief-note" label="File brief" placeholder="Goal, direction, tone" value={doc.brief} save={brief => ({ name: 'setBrief', args: { brief } })} />
    <span className="ins-note-label" aria-hidden>Page note</span>
    <NoteText key={`${file}:${page}`} label="Page note" placeholder={NOTE_PLACEHOLDER} value={doc.pages[page]?.note} save={noteOf(page)} />
    {noted.length > 0 && <div className="ins-note-rows">
      {noted.map(node => <ItemRow key={node.id} className="ins-note-row" label={node.note!}
        lead={<span className="ins-note-name">{node.name}</span>} trailing={<ChevronRight size={14} strokeWidth={1.5} aria-hidden />}
        onClick={() => jumpToNode(node.id)} />)}
    </div>}
  </Section>;
}
