// Comments tab, Paper boards 05 and 22: a search field and a filter popover (sort, authors, page, resolved) over the threads.
// The selected thread shows its replies and a reply field (Enter sends, Shift+Enter breaks the line, Escape leaves).
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { ArrowUp, Check, ListFilter, Paperclip, Trash2, User, X } from 'lucide-react';
import type { Operation } from '../../../../shared/ops.ts';
import type { Actor, Attachment, Comment, Doc } from '../../../../shared/types.ts';
import { getUi } from '../../store.ts';
import { relativeTime } from '../../logic.ts';
import { IconButton, SearchField, Switch, TextArea } from '../../ui/controls.tsx';
import { Dialog } from '../../ui/Dialog.tsx';
import { Logo } from '../../ui/Logo.tsx';
import { Menu, type MenuItem } from '../../ui/Menu.tsx';
import { Tooltip } from '../../ui/Tooltip.tsx';
import { attachmentName, authorKey, clipboardImages, filterThreads, IMAGE_ACCEPT, nodeLabel, pageOfNode, threadAuthors, uploadMime, type ThreadFilter } from '../logic.ts';
import './comments.css';
import { fail, getPrefs, keepReply, lastError, notify, replyOf, run, selectThread, setPrefs, useEditor, usePrefs, useReply, type Reply } from '../state.ts';

// The server stamps author, time and actor; the shared Operation type still lists them (contract gap).
const send = (name: string, args: Record<string, unknown>) => run({ name, args } as unknown as Operation);
const MAX_ATTACHMENTS = 8;
const asset = (file: string, url: string) => `/files/${encodeURIComponent(file)}/${url}`;

// Upload one image as an asset of the file, the same way Paint's image fill does.
async function uploadAttachment(file: string, image: File): Promise<Attachment | null> {
  try {
    const response = await fetch(`/files/${encodeURIComponent(file)}/assets`, { method: 'POST', headers: { 'content-type': uploadMime(image) }, body: image });
    const result = await response.json() as { url?: string; error?: string };
    if (!response.ok || !result.url) { fail(result.error ?? 'Image upload failed'); return null; }
    return { url: result.url, name: attachmentName(image) };
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Image upload failed');
    return null;
  }
}

function pickImageFile(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = IMAGE_ACCEPT;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

export function AuthorTile({ actor }: { actor: Actor }) {
  return <span className="author-tile" aria-hidden>{actor.kind === 'agent' ? <Logo client={actor.id} size={12} /> : <User size={12} strokeWidth={1.5} />}</span>;
}

const emptyReply: Reply = {text:'',files:[]};
// onBlurEmpty: leaving the field with nothing typed (the draft composer closes then). The text and images stay until onSubmit succeeds;
// when it resolves false (a failed post) they are kept and the reason shows under them. initial and onDraft carry the unsent ones in and out.
export function ReplyField({ file, threadId, placeholder, label, onSubmit, onEscape, onBlurEmpty, autoFocus, initial, onDraft }: { file: string; threadId?: string; placeholder: string; label: string; onSubmit: (text: string, attachments: Attachment[]) => Promise<boolean>; onEscape?: () => void; onBlurEmpty?: () => void; autoFocus?: boolean; initial?: { text?: string; files?: Attachment[] }; onDraft?: (text: string, files: Attachment[]) => void }) {
  const [local, setLocal] = useState<Reply>(() => ({text:initial?.text ?? '',files:initial?.files ?? []}));
  const reply = useReply(file,threadId);
  const {text,files} = threadId ? reply ?? emptyReply : local;
  const update = (edit: (current: Reply) => Reply) => {
    if (!threadId) return setLocal(edit);
    const next = edit(replyOf(file,threadId) ?? emptyReply);
    keepReply(file,threadId,next.text,next.files);
  };
  useEffect(() => onDraft?.(text, files), [text, files]);
  const busy = useRef(0);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  const mounted = useRef(true);
  const filesRef = useRef(files);
  filesRef.current = files;
  useEffect(() => () => { mounted.current = false; }, []);
  const changePending = (delta: number) => {
    busy.current += delta;
    if (mounted.current) setPending(busy.current > 0);
  };
  const canSend = !pending && (!!text.trim() || files.length > 0);
  const submit = () => {
    if (!canSend || busy.current) return;
    changePending(1);
    setFailure('');
    void onSubmit(text.trim(), files).then(ok => {
      if (ok) update(current => current.text === text && current.files === files ? emptyReply : current); // anything typed since stays
      else setFailure(`Not sent. ${lastError()}`);
    }).finally(() => changePending(-1));
  };
  const key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onEscape ? onEscape() : event.currentTarget.blur(); }
  };
  const addImages = async (images: File[]) => {
    const room = MAX_ATTACHMENTS - filesRef.current.length;
    if (room <= 0) { fail(`Up to ${MAX_ATTACHMENTS} images per comment`); return; }
    changePending(1);
    try {
      const uploaded = (await Promise.all(images.slice(0, room).map(image => uploadAttachment(file, image)))).filter((item): item is Attachment => !!item);
      if (!mounted.current || !uploaded.length) return;
      update(current => {
        const next = [...current.files];
        for (const item of uploaded) if (next.length < MAX_ATTACHMENTS && !next.some(existing => existing.url === item.url)) next.push(item);
        return { ...current, files:next };
      });
    } finally { changePending(-1); }
  };
  const attach = async () => {
    changePending(1);
    try {
      const image = await pickImageFile();
      if (image && mounted.current) await addImages([image]);
    } finally { changePending(-1); }
  };
  const paste = (event: ClipboardEvent<HTMLDivElement>) => {
    const images = clipboardImages(event.clipboardData);
    if (!images.length) return;
    event.preventDefault();
    void addImages(images);
  };
  return <div className="reply-box" onPaste={paste}>
    {files.length > 0 && <ul className="attachments">{files.map((item, index) => <li key={`${item.url}-${index}`} className="attachment">
      <img className="attachment-thumb" src={asset(file, item.url)} alt="" />
      <span className="mono attachment-name">{item.name}</span>
      <IconButton icon={X} size={12} className="attachment-remove" label={`Remove ${item.name}`} onMouseDown={event => event.preventDefault()}
        onClick={() => update(current => ({...current,files:current.files.filter((_, at) => at !== index)}))} />
    </li>)}</ul>}
    <TextArea className="reply-field" value={text} placeholder={placeholder} aria-label={label} autoFocus={autoFocus}
      onChange={event => { const text = event.target.value; setFailure(''); update(current => ({...current,text})); }} onKeyDown={key} onBlur={() => { if (!text.trim() && !files.length && !busy.current) onBlurEmpty?.(); }} trailing={<>
      <IconButton icon={Paperclip} size={14} className="reply-attach" label="Attach image" disabled={files.length >= MAX_ATTACHMENTS}
        onMouseDown={event => event.preventDefault()} onClick={() => void attach()} />
      <IconButton icon={ArrowUp} size={14} className="reply-send" label="Send" disabled={!canSend} onMouseDown={event => event.preventDefault()} onClick={() => void submit()} />
    </>} />
    {failure && <p className="import-url-error ins-export-error" role="alert">{failure}</p>}
  </div>;
}

function Attachments({ file, items }: { file: string; items?: Attachment[] }) {
  const [preview, setPreview] = useState<Attachment | null>(null);
  if (!items?.length) return null;
  return <>
    <ul className="attachments">{items.map((item, index) => <li key={`${item.url}-${index}`}>
      <a className="attachment" href={asset(file, item.url)} onClick={event => { event.preventDefault(); setPreview(item); }}>
        <img className="attachment-thumb" src={asset(file, item.url)} alt="" />
        <span className="mono attachment-name">{item.name}</span>
      </a>
    </li>)}</ul>
    {preview && <Dialog label={preview.name} className="attachment-dialog" onClose={() => setPreview(null)}>
      <header className="attachment-dialog-head">
        <span className="mono attachment-name">{preview.name}</span>
        <IconButton icon={X} size={14} label="Close" onClick={() => setPreview(null)} />
      </header>
      <div className="attachment-dialog-body">
        <img src={asset(file, preview.url)} alt={preview.name} />
      </div>
    </Dialog>}
  </>;
}

// Author and time under a thread's head, on every reply and on the pin's hover card.
export function Byline({ message }: { message: Comment['messages'][number] }) {
  return <div className="thread-head">
    <AuthorTile actor={message.author} />
    <span className="thread-author">{message.author.name}</span>
    <time className="mono thread-time" dateTime={message.at}>{relativeTime(message.at)}</time>
  </div>;
}

// One message of a thread (author, time, text, attachments): the panel's replies and every message in the pin's popover.
export function Message({ file, message }: { file: string; message: Comment['messages'][number] }) {
  return <div className="thread-reply">
    <Byline message={message} />
    {message.text && <p className="thread-text">{message.text}</p>}
    <Attachments file={file} items={message.attachments} />
  </div>;
}

export async function setStatus(comment: Comment, status: Comment['status']) {
  if (await send('setCommentStatus', { id: comment.id, status }) && status === 'resolved') notify('Comment resolved');
}
export async function deleteThread(comment: Comment) {
  if (await send('deleteComment', { id: comment.id }) && !getUi().manualEditing) notify('Comment deleted');
}

// The unsent reply lives in state.ts by file and thread, so it outlives the field and goes only once it was sent.
export function ThreadReply({ file, comment, onEscape, autoFocus }: { file: string; comment: Comment; onEscape?: () => void; autoFocus?: boolean }) {
  const id = comment.id;
  const submit = async (text: string, attachments: Attachment[]) => !!await send('replyComment', { id, text, ...(attachments.length && { attachments }) });
  return <ReplyField key={`${file}:${id}`} file={file} placeholder="Reply" label="Reply" onEscape={onEscape} autoFocus={autoFocus}
    threadId={id} onSubmit={submit} />;
}

function Thread({ file, doc, comment, open, page }: { file: string; doc: Doc; comment: Comment; open: boolean; page: string | null }) {
  const [first, ...replies] = comment.messages;
  // All pages: a layer on another page carries that page's name (a canvas thread's label is already its page).
  const where = pageOfNode(doc, comment.nodeId);
  const label = (where && where !== page && doc.nodes[comment.nodeId] ? `${doc.pages[where].name} / ` : '') + nodeLabel(doc, comment.nodeId);
  const resolved = comment.status === 'resolved';
  return <li className={`thread${open ? ' is-open' : ''}`}>
    <button type="button" className="thread-hit interactive" aria-expanded={open} aria-label={`${first?.author.name ?? 'Comment'} on ${label}`} onClick={() => selectThread(open ? null : comment.id)} />
    <div className="thread-top">
      <span className="mono thread-node">{label}</span>
      {resolved && comment.resolvedBy?.kind === 'agent' && <span className="thread-agent" title={comment.resolvedBy.name}><Logo client={comment.resolvedBy.id} size={14} /></span>}
      <Tooltip label={resolved ? 'Reopen' : 'Resolve'}><IconButton icon={Check} size={14} className="thread-action" label={resolved ? 'Reopen' : 'Resolve'} pressed={resolved}
        onClick={() => void setStatus(comment, resolved ? 'open' : 'resolved')} /></Tooltip>
      <Tooltip label="Delete thread"><IconButton icon={Trash2} size={14} className="thread-action" label="Delete thread"
        onClick={() => { if (open) selectThread(null); void deleteThread(comment); }} /></Tooltip>
    </div>
    {first && <Byline message={first} />}
    {first?.text && <p className="thread-text">{first.text}</p>}
    {first && <Attachments file={file} items={first.attachments} />}
    {open && replies.map((message, index) => <Message key={index} file={file} message={message} />)}
    {open && <ThreadReply file={file} comment={comment} />}
  </li>;
}

const SORTS = [['newest', 'Newest'], ['oldest', 'Oldest'], ['unresolved', 'Unresolved first']] as const;
const section = (label: string): MenuItem => ({ label, content: <span className="menu-section">{label}</span> });

// Filter popover (board 22). It stays open while rows are toggled: each pick reopens it at the same anchor.
function filterItems(doc: Doc, filter: ThreadFilter, keep: () => void): MenuItem[] {
  const set = (next: Partial<ThreadFilter>) => { setPrefs({ threads: { ...getPrefs().threads, ...next } }); keep(); };
  const authors = threadAuthors(doc);
  return [
    section('Sort'),
    ...SORTS.map(([sort, label]): MenuItem => ({ label, checked: filter.sort === sort, onSelect: () => set({ sort }) })),
    ...authors.length ? ['separator' as const, section('Author'), ...authors.map((actor: Actor): MenuItem => {
      const key = authorKey(actor);
      return { label: actor.name, icon: actor.kind === 'agent' ? ({ size }) => <Logo client={actor.id} size={size} /> : User, checked: !filter.hidden.includes(key),
        onSelect: () => set({ hidden: filter.hidden.includes(key) ? filter.hidden.filter(item => item !== key) : [...filter.hidden, key] }) };
    })] : [],
    'separator', section('Page'),
    { label: 'This page', checked: filter.scope !== 'all', onSelect: () => set({ scope: 'page' }) },
    { label: 'All pages', checked: filter.scope === 'all', onSelect: () => set({ scope: 'all' }) },
    'separator',
    { label: 'Show resolved', content: <span className="menu-switch-row">
      <span id="show-resolved">Show resolved</span>
      <Switch label="Show resolved" checked={filter.resolved} onChange={() => setPrefs({ threads: { ...getPrefs().threads, resolved: !getPrefs().threads.resolved } })} />
    </span> },
  ];
}

export function Comments() {
  const { file, doc, page, thread } = useEditor();
  const filter = usePrefs().threads;
  const [query, setQuery] = useState('');
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  if (!doc) return <div className="right-body" />;
  const list = filterThreads(doc, filter, query, page);
  const filtered = filter.hidden.length > 0 || filter.resolved || filter.scope === 'all';
  const none = query.trim() ? 'No matches' : filter.hidden.length ? 'No comments match this filter'
    : `No ${filter.resolved ? '' : 'open '}comments${filter.scope === 'all' ? '' : ' on this page'}`;
  return <div className="right-body">
    <div className="comments-search">
      <SearchField className="field-flat" placeholder="Search comments" aria-label="Search comments" value={query} onChange={setQuery} />
      <IconButton icon={ListFilter} className="comments-filter" label="Filter" aria-description={filtered ? 'Filter active' : undefined} pressed={!!anchor} aria-pressed={undefined} aria-haspopup="menu" aria-expanded={!!anchor}
        onClick={event => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())} />
      {filtered && <span className="mark-dot comments-filter-dot" aria-hidden />}
    </div>
    {!list.length && <p className="comp-none comments-none">{none}</p>}
    <ul className="threads">{list.map(comment => <Thread key={comment.id} file={file} doc={doc} comment={comment} open={thread === comment.id} page={page} />)}</ul>
    {anchor && <Menu anchor={anchor} label="Filter comments" align="end" className="menu-filter" onClose={() => setAnchor(null)}
      items={filterItems(doc, filter, () => setAnchor(anchor))} />}
  </div>;
}
