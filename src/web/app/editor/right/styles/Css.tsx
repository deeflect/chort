import { useMemo, useState } from 'react';
import { Check, Copy, Download, Minus, Package, X } from 'lucide-react';
import { videoSeconds } from '../../../../../shared/motion.ts';
import type { Node } from '../../../../../shared/types.ts';
import { api } from '../../../../client/api.ts';
import { standaloneHtml } from '../../../../client/standalone.ts';
import { unclaimed } from '../../../../inspect/model.ts';
import { client } from '../../../store.ts';
import { Button, IconButton } from '../../../ui/controls.tsx';
import { Menu, type MenuItem } from '../../../ui/Menu.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { copyAsJsx, copyAsPng, copyAsStyle, mod } from '../../NodeMenu.tsx';
import { liveBoard } from '../../alternatives.ts';
import { run } from '../../state.ts';
import { apply, type Ctx } from './context.ts';
import { NumberField, Select } from './NumberField.tsx';
import { Section } from './Section.tsx';

// Raw declarations no control claims. Edits replace the declaration on every selected node.
export function Css(ctx: Ctx & { rev?: number; selectionKey?: string; editingKey?: string }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const rows = useMemo(() => open ? unclaimed(ctx.nodes[0], ctx.facts.parent ?? null) : [], [open, ctx.nodes[0], ctx.facts.parent, ctx.rev, ctx.selectionKey, ctx.editingKey]);
  const set = (property: string, value: string) => apply(() => ({ ids: ctx.ids, set: [[property, value]], remove: [property] }));
  return <Section title="CSS" count={open ? rows.length : undefined} open={open} onToggle={() => setOpen(!open)}
    onAdd={open ? () => setAdding(true) : undefined} addLabel="Add declaration">
    {rows.map(([property, value], index) => <div key={`${property}${index}`} className="ins-css-row">
      <span className="code-sample ins-css-prop" title={property}>{property}</span>
      <NumberField label={property} value={value} format={css => css} parse={text => text.trim() || null} onCommit={css => set(property, css)} />
      <Tooltip label="Remove"><IconButton icon={X} label={`Remove ${property}`} size={14} onClick={() => apply(() => ({ ids: ctx.ids, remove: [property] }))} /></Tooltip>
    </div>)}
    {adding && <form className="ins-css-row" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const property = String(data.get('property')).trim().toLowerCase(), value = String(data.get('value')).trim();
      if (property && value) set(property, value);
      setAdding(false);
    }} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setAdding(false); } }}>
      <input name="property" className="code-sample ins-css-prop" aria-label="Property" placeholder="property" autoFocus spellCheck={false} />
      <label className="field field-row ins-field"><input name="value" className="code-sample" aria-label="Value" spellCheck={false}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} /></label>
      <button type="submit" hidden />
    </form>}
  </Section>;
}

const FORMATS = ['png', 'jpg', 'webp', 'svg', 'pdf', 'mp4', 'webm', 'handoff'] as const;
const FORMAT_LABEL = { png: 'PNG', jpg: 'JPG', webp: 'WebP', svg: 'SVG', pdf: 'PDF', mp4: 'MP4', webm: 'WebM', handoff: 'JSX bundle' } as const;
const isVideo = (format: string) => format === 'mp4' || format === 'webm';
const SCALES = ['0.5x', '1x', '2x', '3x', '4x'];
type Exports = NonNullable<Node['exports']>;
export const EXPORT_KEYS = `⇧${mod}E`;

function downloadBlob(blob: Blob, download: string) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function BoardHtml({ file, board }: { file: string; board: Node }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const download = async () => {
    setBusy(true); setError(''); setNotes([]);
    try {
      const { mirror } = client;
      if (mirror.file !== file) throw Error('Board is no longer open.');
      const result = await standaloneHtml(mirror.renderer, file, board.id);
      const name = /[\\/:]/.test(board.name) ? 'Board' : board.name;
      downloadBlob(new Blob([result.html], { type: 'text/html;charset=utf-8' }), `${name}.html`);
      setNotes([...(result.fonts.length ? [`Local fonts required · ${result.fonts.join(', ')}`] : []), ...(result.note ? [result.note] : [])]);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setBusy(false); }
  };
  return <>
    <Button className="ins-export-button" title="Animated images export as stills" icon={Download} disabled={busy} aria-busy={busy} onClick={download}>Export standalone HTML</Button>
    {notes.map(note => <span key={note} className="menu-hint" role="status">{note}</span>)}
    {error && <p className="import-url-error ins-export-error" role="alert">{error}</p>}
  </>;
}

// Export (⇧⌘E): downloads each of the node's export settings through the server export, a 1x PNG when it has none.
// Handoff rows write the handoff folder and copy its path; resolves to that path when one was copied.
export async function exportNode(file: string, node: Node): Promise<string | null> {
  const list: Exports = node.exports?.length ? node.exports : [{ format: 'png', scale: '1x' }];
  const doc = client.documents.get(file)?.doc;
  let copied: string | null = null;
  for (const item of list) {
    if (item.format === 'handoff') {
      try { copied = (await api('export.handoff', { file, nodeId: node.id })).path; }
      catch (failure) { throw Object.assign(new Error("Couldn't write the folder"), { cause: failure }); }
      await navigator.clipboard?.writeText(copied).catch(() => {});
      continue;
    }
    const bytes = await api('export', { file, nodeId: node.id, format: item.format, scale: parseFloat(item.scale) || 1, ...(isVideo(item.format) ? { seconds: item.seconds ?? (doc ? videoSeconds(doc, node.id) : 5) } : {}) });
    downloadBlob(new Blob([bytes as BlobPart]), `${node.name}${item.scale === '1x' ? '' : `@${item.scale}`}.${item.format}`);
  }
  return copied;
}

// Header Copy menu: the same copies as the layer menu's Copy as, with their shortcuts.
function CopyMenu({ id }: { id: string }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  return <>
    <Tooltip label="Copy as"><IconButton icon={Copy} label="Copy as" pressed={!!anchor} aria-haspopup="menu" aria-expanded={!!anchor}
      onClick={event => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())} /></Tooltip>
    {anchor && <Menu anchor={anchor} align="end" label="Copy as" className="menu-wide" onClose={() => setAnchor(null)} items={[
      { label: 'Copy as PNG', onSelect: () => copyAsPng(id) },
      { label: 'Copy as JSX', keycap: `⇧${mod}C`, onSelect: () => copyAsJsx(id) },
      { label: 'Copy as Tailwind', keycap: '⌥T', onSelect: () => copyAsJsx(id, 'tailwind') },
      { label: 'Copy as React style', keycap: '⌥R', onSelect: () => copyAsStyle(id) },
    ]} />}
  </>;
}

export function Export(ctx: Ctx & { file: string }) {
  const node = ctx.single!;
  const list: Exports = node.exports ?? [];
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<{ text: string; detail?: string } | null>(null);
  const save = (exports: Exports) => void run({ name: 'setExports', args: { id: node.id, exports } });
  const add = () => save([...list, { format: 'png', scale: list.length ? `${list.length + 1}x` : '1x' }]);
  const actions = <CopyMenu id={node.id} />;
  const download = async () => {
    setBusy(true); setError(null);
    try {
      if (await exportNode(ctx.file, node)) { setCopied(true); setTimeout(() => setCopied(false), 1800); }
    } catch (failure) {
      const text = failure instanceof Error ? failure.message : String(failure), cause = failure instanceof Error ? failure.cause : undefined;
      setError({ text, detail: cause instanceof Error ? cause.message : undefined });
    } finally { setBusy(false); }
  };
  return <Section title="Export" onAdd={add} actions={actions}>
    {list.map((item, index) => {
      const video = isVideo(item.format), handoff = item.format === 'handoff';
      const change = (next: Partial<Exports[number]>) => save(list.map((row, at) => { if (at !== index) return row; const merged = { ...row, ...next }; if (merged.seconds === undefined) delete merged.seconds; return merged; }));
      return <div key={index} className={`ins-export${video ? ' is-video' : handoff ? ' is-handoff' : ''}`}>
        {handoff ? <span className="ins-export-package" aria-hidden><Package size={14} /></span> : <Select label="Scale" className="mono" value={item.scale} items={() => SCALES.filter(scale => !video || parseFloat(scale) <= 2).map((scale): MenuItem => ({ label: scale, checked: scale === item.scale, onSelect: () => change({ scale }) }))} />}
        {video && <NumberField label="Export seconds" value={String(item.seconds ?? videoSeconds(ctx.doc, node.id))} format={css => `${css}s`} min={1}
          parse={text => { const seconds = Math.round(parseFloat(text)); return Number.isFinite(seconds) ? String(Math.min(60, Math.max(1, seconds))) : null; }}
          onCommit={css => change({ seconds: Number(css) })} />}
        <Select label="Format" value={FORMAT_LABEL[item.format]} items={() => FORMATS.filter(format => format !== 'svg' || node.type === 'svg').flatMap((format): MenuItem[] => [...(format === 'svg' || format === 'mp4' || format === 'handoff' ? ['separator' as const] : []),
          // Video scale is capped at 2x and the seconds field only applies to video.
          { label: FORMAT_LABEL[format], checked: format === item.format, onSelect: () => change(isVideo(format) ? { format, ...(parseFloat(item.scale) > 2 ? { scale: '2x' } : {}) } : { format, seconds: undefined, ...(format === 'handoff' ? { scale: '1x' } : {}) }) }])} />
        <Tooltip label="Remove"><IconButton icon={Minus} label="Remove export" onClick={() => save(list.filter((_, at) => at !== index))} /></Tooltip>
      </div>;
    })}
    {list.length > 0 && <Button className="ins-export-button" icon={copied ? Check : undefined} keys={copied ? undefined : EXPORT_KEYS} aria-busy={busy} onClick={() => { if (!busy) void download(); }}>{copied ? 'Path copied' : `Export ${node.name}`}</Button>}
    {error && <p className="import-url-error ins-export-error" role="alert" title={error.detail}>{error.text}</p>}
    {liveBoard(ctx.doc, node.id) && <BoardHtml key={node.id} file={ctx.file} board={node} />}
  </Section>;
}
