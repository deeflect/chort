// Comments tab, Paper boards 05 and 22: a search field and a filter popover (sort, authors, page, resolved) over the threads.
// The selected thread shows its replies and a reply field (Enter sends, Shift+Enter breaks the line, Escape leaves).
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { ArrowUp, Check, ListFilter, Paperclip, Trash2, User, X } from 'lucide-react';
import type { Operation } from '../../../../shared/ops.ts';
import type { Actor, Attachment, Comment, Doc } from '../../../../shared/types.ts';
import { relativeTime } from '../../logic.ts';
import { IconButton, SearchField, Switch, TextArea } from '../../ui/controls.tsx';
import { Logo } from '../../ui/Logo.tsx';
import { Menu, type MenuItem } from '../../ui/Menu.tsx';
import { Tooltip } from '../../ui/Tooltip.tsx';
import { attachmentName, authorKey, clipboardImages, filterThreads, IMAGE_ACCEPT, nodeLabel, threadAuthors, uploadMime, type ThreadFilter } from '../logic.ts';
import { fail, getPrefs, run, selectThread, setPrefs, useEditor, usePrefs } from '../state.ts';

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

// onBlurEmpty: leaving the field with nothing typed (the draft composer closes then).
export function ReplyField({ file, placeholder, label, onSubmit, onEscape, onBlurEmpty, autoFocus }: { file: string; placeholder: string; label: string; onSubmit: (text: string, attachments: Attachment[]) => void; onEscape?: () => void; onBlurEmpty?: () => void; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const busy = useRef(0);
  const [pending, setPending] = useState(false);
  const mounted = useRef(true);
  const filesRef = useRef(files);
  filesRef.current = files;
  useEffect(() => () => { mounted.current = false; }, []);
  const changePending = (delta: number) => {
    busy.current += delta;
    if (mounted.current) setPending(busy.current > 0);
  };
  const canSend = !pending && (!!text.trim() || files.length > 0);
  const submit = () => { if (!canSend || busy.current) return; onSubmit(text.trim(), files); setText(''); setFiles([]); };
  const key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onEscape ? onEscape() : event.currentTarget.blur(); }
  };
  const addImages = async (images: File[]) => {
    const room = MAX_ATTACHMENTS - filesRef.current.length;
    if (room <= 0) { fail(`Up to ${MAX_ATTACHMENTS} images per comment`); return; }
    changePending(1);
    try {
      const uploaded = (await Promise.all(images.slice(0, room).map(image => uploadAttachment(file, image)))).filter((item): item is Attachment => !!item);
      if (!mounted.current || !uploaded.length) return;
      setFiles(current => {
        const next = [...current];
        for (const item of uploaded) if (next.length < MAX_ATTACHMENTS && !next.some(existing => existing.url === item.url)) next.push(item);
        return next;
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
        onClick={() => setFiles(files.filter((_, at) => at !== index))} />
    </li>)}</ul>}
    <TextArea className="reply-field" value={text} placeholder={placeholder} aria-label={label} autoFocus={autoFocus}
      onChange={event => setText(event.target.value)} onKeyDown={key} onBlur={() => { if (!text.trim() && !files.length && !busy.current) onBlurEmpty?.(); }} trailing={<>
      <IconButton icon={Paperclip} size={14} className="reply-attach" label="Attach image" disabled={files.length >= MAX_ATTACHMENTS}
        onMouseDown={event => event.preventDefault()} onClick={() => void attach()} />
      <IconButton icon={ArrowUp} size={12} stroke={2} className="reply-send" label="Send" disabled={!canSend} onMouseDown={event => event.preventDefault()} onClick={submit} />
    </>} />
  </div>;
}

function Attachments({ file, items }: { file: string; items?: Attachment[] }) {
  if (!items?.length) return null;
  return <ul className="attachments">{items.map((item, index) => <li key={`${item.url}-${index}`}>
    <a className="attachment" href={asset(file, item.url)} target="_blank" rel="noreferrer">
      <img className="attachment-thumb" src={asset(file, item.url)} alt="" />
      <span className="mono attachment-name">{item.name}</span>
    </a>
  </li>)}</ul>;
}

// One message of a thread (author, time, text, attachments): the panel's replies and every message in the pin's popover.
export function Message({ file, message }: { file: string; message: Comment['messages'][number] }) {
  return <div className="thread-reply">
    <div className="thread-head">
      <AuthorTile actor={message.author} />
      <span className="thread-author">{message.author.name}</span>
      <time className="mono thread-time" dateTime={message.at}>{relativeTime(message.at)}</time>
    </div>
    {message.text && <p className="thread-text">{message.text}</p>}
    <Attachments file={file} items={message.attachments} />
  </div>;
}

export const setStatus = (comment: Comment, status: Comment['status']) => send('setCommentStatus', { id: comment.id, status });
export const deleteThread = (comment: Comment) => send('deleteComment', { id: comment.id }); // the person's ⌘Z restores it

export function ThreadReply({ file, comment, onEscape, autoFocus }: { file: string; comment: Comment; onEscape?: () => void; autoFocus?: boolean }) {
  return <ReplyField key={file} file={file} placeholder="Reply" label="Reply" onEscape={onEscape} autoFocus={autoFocus}
    onSubmit={(text, attachments) => void send('replyComment', { id: comment.id, text, ...(attachments.length && { attachments }) })} />;
}

function Thread({ file, doc, comment, open }: { file: string; doc: Doc; comment: Comment; open: boolean }) {
  const [first, ...replies] = comment.messages;
  const label = nodeLabel(doc, comment.nodeId);
  const resolved = comment.status === 'resolved';
  return <li className={`thread${open ? ' is-open' : ''}`}>
    <button type="button" className="thread-hit interactive" aria-expanded={open} aria-label={`${first?.author.name ?? 'Comment'} on ${label}`} onClick={() => selectThread(open ? null : comment.id)} />
    <div className="thread-head">
      {first && <AuthorTile actor={first.author} />}
      <span className="mono thread-node">{label}</span>
      {first && <time className="mono thread-time" dateTime={first.at}>{relativeTime(first.at)}</time>}
      {resolved && comment.resolvedBy?.kind === 'agent' && <span className="thread-agent" title={comment.resolvedBy.name}><Logo client={comment.resolvedBy.id} size={12} /></span>}
      <IconButton icon={Check} size={14} className={`thread-resolve${resolved ? ' is-resolved' : ''}`} label={resolved ? 'Reopen' : 'Resolve'} aria-pressed={resolved}
        onClick={() => void setStatus(comment, resolved ? 'open' : 'resolved')} />
      <Tooltip label="Delete thread"><IconButton icon={Trash2} size={14} className="thread-delete" label="Delete thread"
        onClick={() => { if (open) selectThread(null); void deleteThread(comment); }} /></Tooltip>
    </div>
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
    { label: 'This page', checked: !filter.allPages, onSelect: () => set({ allPages: false }) },
    { label: 'All pages', checked: filter.allPages, onSelect: () => set({ allPages: true }) },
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
  return <div className="right-body">
    <div className="comments-search">
      <SearchField className="field-flat" placeholder="Search comments" aria-label="Search comments" value={query} onChange={setQuery} />
      <IconButton icon={ListFilter} className="comments-filter" label="Filter" pressed={!!anchor} aria-pressed={undefined} aria-haspopup="menu" aria-expanded={!!anchor}
        onClick={event => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())} />
    </div>
    <ul className="threads">{list.map(comment => <Thread key={comment.id} file={file} doc={doc} comment={comment} open={thread === comment.id} />)}</ul>
    {anchor && <Menu anchor={anchor} label="Filter comments" align="end" className="menu-filter" onClose={() => setAnchor(null)}
      items={filterItems(doc, filter, () => setAnchor(anchor))} />}
  </div>;
}
