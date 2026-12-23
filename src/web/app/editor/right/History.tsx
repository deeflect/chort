// History tab, Paper board 06: checkpoints newest first, grouped by day. Hover or focus shows Restore and Diff;
// "Undo turn" shows while the newest checkpoint is an agent's. No confirmations: restore and undo are undoable.
import { useEffect, useState } from 'react';
import { Columns2, ImageOff, RotateCcw, Undo2, User, X } from 'lucide-react';
import type { ApiMethods } from '../../../../shared/api.ts';
import type { HistoryRow } from '../../../../shared/types.ts';
import { api } from '../../../client/api.ts';
import { relativeTime } from '../../logic.ts';
import { client } from '../../store.ts';
import { Dialog } from '../../ui/Dialog.tsx';
import { Logo } from '../../ui/Logo.tsx';
import { Tooltip } from '../../ui/Tooltip.tsx';
import { Button, IconButton, Segmented } from '../../ui/controls.tsx';
import { useEditor } from '../state.ts';

type DiffResult = ApiMethods['history.diff']['result'];

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const day = (iso: string, now = new Date()) => new Date(iso).toDateString() === now.toDateString() ? 'Today' : relativeTime(iso, now);
const imgSrc = (value?: string) => !value ? undefined : /^(?:data:|https?:|\/|blob:)/i.test(value) ? value : `data:image/png;base64,${value}`;

// Bounding box of pixelmatch's red diff pixels, as fractions of the image; null when nothing changed.
async function changedBox(src: string): Promise<{ x: number; y: number; w: number; h: number } | null> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  const context = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d');
  if (!context || !width || !height) return null;
  context.drawImage(image, 0, 0);
  const data = context.getImageData(0, 0, width, height).data;
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4;
    if (data[at] === 255 && data[at + 1] === 0 && data[at + 2] === 0) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  }
  return right < 0 ? null : { x: left / width, y: top / height, w: (right - left + 1) / width, h: (bottom - top + 1) / height };
}

function DiffDialog({ file, row, onClose }: { file: string; row: HistoryRow; onClose: () => void }) {
  const [view, setView] = useState<'overlay' | 'side'>('overlay');
  const [data, setData] = useState<DiffResult | null>(null);
  const [box, setBox] = useState<Awaited<ReturnType<typeof changedBox>>>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setData(null); setBox(null); setError('');
    void api('history.diff', { file, turnId: row.id }).then(
      result => {
        if (!live) return;
        setData(result);
        const diff = imgSrc(result.diffImage);
        if (diff) void changedBox(diff).then(found => { if (live) setBox(found); }, () => {});
      },
      failure => { if (live) setError(failure instanceof Error ? failure.message : String(failure)); },
    );
    return () => { live = false; };
  }, [file, row.id]);
  const beforeImg = imgSrc(data?.beforeImage);
  const afterImg = imgSrc(data?.afterImage);
  const empty = <div className="turn-diff-frame">{data || error ? <ImageOff size={20} className="turn-diff-none" aria-label="No preview" /> : <span className="turn-diff-empty">Comparing…</span>}</div>;
  return <Dialog label={`Diff ${row.summary}`} className="turn-diff" onClose={onClose}>
    <div className="turn-diff-head">
      <span className="checkpoint-actor" aria-hidden>{row.actor.kind === 'agent' ? <Logo client={row.actor.id} size={14} /> : <User size={14} strokeWidth={1.5} />}</span>
      <h2 className="turn-diff-title">{row.summary}</h2>
      <span className="mono turn-diff-time">{clock(row.endedAt)}</span>
      <Segmented size="small" label="Diff view" value={view} onChange={setView} options={[{ value: 'overlay', label: 'Overlay' }, { value: 'side', label: 'Side by side' }]} />
      <Tooltip label="Close" keys="Esc"><IconButton icon={X} label="Close" onClick={onClose} /></Tooltip>
    </div>
    <div className="turn-diff-body">
      {!data || (view === 'overlay' ? !afterImg : !beforeImg && !afterImg) ? empty
        : view === 'overlay'
          ? <div className="turn-diff-frame">
              <div className="turn-diff-shot">
                <img src={afterImg} alt="After" />
                {box && <span className="turn-diff-region" style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }} />}
              </div>
            </div>
          : <div className="turn-diff-side">
              <figure className="turn-diff-pane"><figcaption>Before</figcaption>{beforeImg ? <img src={beforeImg} alt="Before" /> : <span className="turn-diff-blank" />}</figure>
              <figure className="turn-diff-pane"><figcaption>After</figcaption>{afterImg ? <img src={afterImg} alt="After" /> : <span className="turn-diff-blank" />}</figure>
            </div>}
    </div>
    <div className="turn-diff-foot">
      {error
        ? <p className="turn-diff-error" role="alert" title={error}>Couldn't compare this turn</p>
        : <span className="mono turn-diff-counts">{data && <>
            <span>+{data.added}</span><span>~{data.changed}</span><span>−{data.removed}</span>
            {data.diffPct !== null && <span>{data.diffPct.toFixed(1)}%</span>}
          </>}</span>}
      <Button variant="primary" icon={RotateCcw} disabled={row.current || (!data && !error)} onClick={() => { client.restore(file, row.id); onClose(); }}>Restore</Button>
    </div>
  </Dialog>;
}

function Row({ file, row, onDiff }: { file: string; row: HistoryRow; onDiff: () => void }) {
  return <li className={`checkpoint interactive${row.current ? ' is-current' : ''}`}>
    <span className="checkpoint-actor" aria-hidden>{row.actor.kind === 'agent' ? <Logo client={row.actor.id} size={14} /> : <span className="author-tile"><User size={12} strokeWidth={1.5} /></span>}</span>
    <span className="checkpoint-text">
      <span className="checkpoint-summary">{row.summary}</span>
      <span className="mono checkpoint-meta">{clock(row.endedAt)} · {row.nodeCount} {row.nodeCount === 1 ? 'layer' : 'layers'}</span>
    </span>
    <span className="checkpoint-slot">
      <Tooltip label="Visual diff">
        <IconButton icon={Columns2} size={12} label={`Diff ${row.summary}`} className="checkpoint-diff" onClick={onDiff} />
      </Tooltip>
      {row.current
        ? <span className="checkpoint-current" aria-label="Current"><span /></span>
        : <button type="button" className="checkpoint-restore" aria-label={`Restore ${row.summary}`} onClick={() => client.restore(file, row.id)}>
            <RotateCcw size={12} strokeWidth={2} aria-hidden /><span>Restore</span>
          </button>}
    </span>
  </li>;
}

export function History() {
  const { file } = useEditor();
  const [diffRow, setDiffRow] = useState<HistoryRow | null>(null);
  useEffect(() => { void client.refreshHistory(file); setDiffRow(null); }, [file]);
  const loaded = client.history.get(file);
  const rows = [...(loaded ?? [])].sort((a, b) => b.endedAt.localeCompare(a.endedAt));
  const groups: [string, HistoryRow[]][] = [];
  for (const row of rows) { const label = day(row.endedAt); if (groups.at(-1)?.[0] === label) groups.at(-1)![1].push(row); else groups.push([label, [row]]); }
  const agentTurn = rows[0]?.actor.kind === 'agent';
  return <div className="right-body">
    {loaded && !rows.length && <p className="comp-none">No changes yet</p>}
    {groups.map(([label, items], index) => <section key={label} className="history-day" aria-label={label}>
      <div className="history-head">
        <h3 className="history-title">{label}</h3>
        {index === 0 && agentTurn && <Tooltip label="Undo turn"><IconButton icon={Undo2} label="Undo turn" className="history-undo" onClick={() => client.undoTurn(file)} /></Tooltip>}
      </div>
      <ul className="checkpoints">{items.map(row => <Row key={row.id} file={file} row={row} onDiff={() => setDiffRow(row)} />)}</ul>
    </section>)}
    {diffRow && <DiffDialog file={file} row={diffRow} onClose={() => setDiffRow(null)} />}
  </div>;
}
