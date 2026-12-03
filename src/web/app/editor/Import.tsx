import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { NewNode } from '../../../shared/ops.ts';
import { placeNextBoard } from '../../../shared/layout.ts';
import { api } from '../../client/api.ts';
import { client } from '../store.ts';
import { Button, Field, IconButton, Segmented } from '../ui/controls.tsx';
import { classifyPaste, clipMarker, fitSize, placeImport, textNode, uploadMime, type ImportWhere } from './logic.ts';
import { created, isCopied, paste } from './NodeMenu.tsx';
import { boardRects, fail, reveal, run, select, setTool } from './state.ts';

type Size = { width: number; height: number };
const renderer = client.mirror.renderer;

// Copy and cut also fill the system clipboard: the marker (so our own paste stays internal), the rendered nodes, their text.
export function writeClipboard(data: DataTransfer, ids: string[]) {
  const file = client.current, els = ids.flatMap(id => { const el = renderer.element(id); return el ? [el] : []; });
  if (!file || !els.length) return;
  data.setData('text/html', clipMarker({ file, ids }) + els.map(el => el.outerHTML).join(''));
  data.setData('text/plain', els.map(el => el.innerText).join('\n'));
}

async function upload(file: string, image: File, room?: Size): Promise<NewNode> {
  const mime = uploadMime(image);
  const response = await fetch(`/files/${encodeURIComponent(file)}/assets`, { method: 'POST', headers: { 'content-type': mime }, body: image });
  const result = await response.json() as { url?: string; error?: string };
  if (!result.url) throw Error(result.error ?? 'Upload failed');
  const video = mime.startsWith('video/');
  const assetUrl = `/files/${encodeURIComponent(file)}/${result.url}`;
  const size = fitSize(video ? await videoSize(assetUrl) : await imageSize(assetUrl), room);
  return { type: video ? 'video' : 'image', name: image.name.replace(/\.[^.]+$/, '') || (video ? 'Video' : 'Image'), src: result.url, styles: [['width', `${size.width}px`], ['height', `${size.height}px`]] };
}

// The size is read from the uploaded copy: the page CSP (default-src 'self') does not allow blob: media.
async function imageSize(url: string): Promise<Size> {
  const image = new Image();
  await new Promise((done, failed) => { image.onload = done; image.onerror = () => failed(Error('Image could not be read')); image.src = url; });
  return { width: image.naturalWidth || 100, height: image.naturalHeight || 100 };
}
async function videoSize(url: string): Promise<Size> {
  const video = document.createElement('video');
  video.muted = true; video.preload = 'metadata';
  await new Promise((done, failed) => { video.onloadedmetadata = done; video.onerror = () => failed(Error('Video could not be read')); video.src = url; });
  const size = { width: video.videoWidth, height: video.videoHeight };
  video.removeAttribute('src'); video.load();
  if (!size.width || !size.height) throw Error('Video has no picture');
  return size;
}

// A paste or drop from outside: classify, build the nodes, insert them in one op (one undo step), select the top level.
export async function importData(data: { html: string; text: string; files: File[] }, where: ImportWhere & { room?: Size }) {
  const file = client.current, plan = classifyPaste(data, isCopied);
  if (!file || !plan) return;
  if (plan.kind === 'internal') return paste();
  if (plan.kind === 'unsupported') return fail(plan.reason);
  try {
    let nodes: NewNode[], warnings: string[] = [];
    if (plan.kind === 'images') nodes = await Promise.all(plan.files.map(image => upload(file, image, where.room)));
    else if (plan.kind === 'text') nodes = [textNode(plan.text)];
    else ({ nodes, warnings } = await api('nodes.import', { file, html: plan.kind === 'html' ? plan.html : plan.svg ?? await plan.file!.text(), parent: where.parent }));
    if (warnings.length) console.warn('Import:', warnings.join('; '));
    if (client.current !== file) return;
    created(await run({ name: 'insertNodes', args: placeImport(nodes, where) }));
  } catch (error) { fail((error as Error).message); }
}

const WIDTHS = [{ value: '1440', label: 'Desktop 1440' }, { value: '834', label: 'Tablet 834' }, { value: '393', label: 'Phone 393' }];

// Import from URL (empty-canvas menu): a live page as one new artboard beside the others. Esc closes; Tab stays inside.
export function ImportUrl({ page, onClose }: { page: string; onClose: () => void }) {
  const [url, setUrl] = useState(''), [width, setWidth] = useState('1440'), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const root = useRef<HTMLFormElement>(null), open = useRef(true);
  useEffect(() => () => { open.current = false; }, []);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const file = client.current, doc = file ? client.documents.get(file)?.doc : undefined;
    if (!file || !doc || busy || !url.trim()) return;
    setBusy(true); setError('');
    try {
      const typed = url.trim(), target = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `${/^(?:localhost|127\.|\[::1\])/i.test(typed) ? 'http' : 'https'}://${typed}`;
      const { nodes, warnings } = await api('nodes.snapshot', { file, url: target, width: Number(width), parent: page });
      if (warnings.length) console.warn('Snapshot:', warnings.join('; '));
      // The dialog closed while the page loaded: drop the result rather than insert behind the user's back.
      if (!open.current || client.current !== file) return;
      const rects = boardRects(client.documents.get(file)?.doc ?? doc, page);
      const { x, y } = placeNextBoard(rects, { width: Number(width), height: 900 }), board = nodes[0];
      const clean = board.styles.filter(([prop]) => prop !== 'left' && prop !== 'top');
      const ids = await run({ name: 'insertNodes', args: { parent: page, nodes: [{ ...board, styles: [...clean, ['left', `${x}px`], ['top', `${y}px`]] }] } });
      if (!ids?.length) { setError('The page could not be added to the canvas'); return; }
      setTool('select'); select([ids[0]]);
      if (!rects.length) requestAnimationFrame(() => window.dispatchEvent(new Event('chort:fit-page')));
      else reveal(ids[0]);
      onClose();
    } catch (failure) { if (open.current) setError((failure as Error).message); }
    finally { if (open.current) setBusy(false); }
  }
  return createPortal(<div className="shortcuts-scrim" onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <form ref={root} className="import-url" role="dialog" aria-modal="true" aria-labelledby="import-url-title" onSubmit={submit}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
        if (event.key !== 'Tab') return;
        const focusable = [...root.current!.querySelectorAll<HTMLElement>('input, button:not(:disabled):not([tabindex="-1"])')];
        const at = focusable.indexOf(document.activeElement as HTMLElement), next = (at + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length;
        event.preventDefault();
        focusable[next].focus();
      }}>
      <div className="import-url-head">
        <h2 id="import-url-title" className="shortcuts-title">Import from URL</h2>
        <IconButton icon={X} label="Close" onClick={onClose} />
      </div>
      <Field type="text" inputMode="url" spellCheck={false} placeholder="https://example.com" aria-label="URL" autoFocus value={url} disabled={busy} onChange={event => setUrl(event.target.value)} />
      <Segmented fill label="Width" value={width} onChange={setWidth} options={WIDTHS} />
      {error && <p className="import-url-error" role="alert">{error}</p>}
      <div className="import-url-actions">
        <Button variant="primary" type="submit" disabled={busy || !url.trim()}>{busy ? 'Importing…' : 'Import'}</Button>
      </div>
    </form>
  </div>, document.body);
}
