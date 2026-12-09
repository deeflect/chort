import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History as HistoryIcon, MessageCircle, SlidersHorizontal, StickyNote } from 'lucide-react';
import type { PromoteMode } from '../../../shared/code.ts';
import { stripDocumentSuffix } from '../../../shared/document-path.ts';
import type { Doc } from '../../../shared/types.ts';
import { client } from '../store.ts';
import { CountIcon, IconButton, Tabs } from '../ui/controls.tsx';
import { PANEL_BOUNDS, ResizeHandle, setPanelLayout, usePanelLayout } from '../ui/PanelResize.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { Canvas } from './Canvas.tsx';
import { FileChip, LeftPanel } from './LeftPanel.tsx';
import { SendToCodeDialog } from './SendToCodeDialog.tsx';
import { Comments } from './right/Comments.tsx';
import { History } from './right/History.tsx';
import { Notes } from './right/Notes.tsx';
import { Styles } from './right/Styles.tsx';
import { openCount } from './logic.ts';
import { getPreview, getTextEdit, revealUi, showTab, startPreview, stopPreview, useBare, useEditor, type Tab } from './state.ts';
import './Editor.css';

function previewBoardOf(doc: Doc | null, selection: string[]): string | null {
  if (!doc || !selection.length) return null;
  let node = doc.nodes[selection[0]];
  while (node && !doc.pages[node.parent]) node = doc.nodes[node.parent];
  return node?.id ?? null;
}

function useWidth(): number {
  const [width, setWidth] = useState(innerWidth);
  useEffect(() => { const resize = () => setWidth(innerWidth); addEventListener('resize', resize); return () => removeEventListener('resize', resize); }, []);
  return width;
}

function tabs(comments: number) {
  return [
    { value: 'styles' as Tab, icon: SlidersHorizontal, label: 'Styles' },
    { value: 'comments' as Tab, icon: MessageCircle, label: comments ? `Comments, ${comments}` : 'Comments', count: comments },
    { value: 'notes' as Tab, icon: StickyNote, label: 'Notes' },
    { value: 'history' as Tab, icon: HistoryIcon, label: 'History' },
  ];
}

function RightPanel({ over }: { over: boolean }) {
  const { doc, selection, tab } = useEditor();
  const { rightWidth } = usePanelLayout();
  const comments = openCount(doc);
  return <aside className={`panel panel-right${over ? ' is-over' : ''}`} style={{ width: rightWidth }} aria-label="Inspector">
    <div className="panel-header right-header">
      <Tabs fill label="Panel" value={tab} onChange={showTab} options={tabs(comments)} />
    </div>
    <div className="panel-body">
      {tab === 'styles' ? <Styles selection={selection} /> : tab === 'comments' ? <Comments /> : tab === 'notes' ? <Notes /> : <History />}
    </div>
    <ResizeHandle
      axis="x"
      side="start"
      label="Resize inspector panel"
      value={rightWidth}
      min={PANEL_BOUNDS.right.min}
      max={PANEL_BOUNDS.right.max}
      onChange={(next, commit) => setPanelLayout({ rightWidth: next }, commit)}
      onReset={() => setPanelLayout({ rightWidth: PANEL_BOUNDS.right.default })}
    />
  </aside>;
}

function RightPill({ open }: { open: (tab: Tab) => void }) {
  const { doc } = useEditor();
  const comments = openCount(doc);
  return <div className="right-pill" role="group" aria-label="Inspector">
    {tabs(comments).map(item => <Tooltip key={item.value} label={item.label.replace(/,.*/, '')}>
      {item.count !== undefined
        ? <button type="button" className="pill-button pill-count" aria-label={item.label} onClick={() => open(item.value)}>
            <CountIcon icon={item.icon} count={item.count} />
          </button>
        : <IconButton icon={item.icon} label={item.label} className="pill-button" onClick={() => open(item.value)} />}
    </Tooltip>)}
  </div>;
}

// Editor shell: resizable left and right panels flanking the canvas (bounds in PANEL_BOUNDS). Under 1280 the left panel
// closes to a chip, under 1024 the right panel closes to a pill; an opened closed panel floats over the canvas.
export function Editor({ file }: { file: string }) {
  const width = useWidth();
  const wide = width >= 1280, mid = width >= 1024;
  const [left, setLeft] = useState(wide);
  const [right, setRight] = useState(mid);
  const [rename, setRename] = useState<{ id: string; file: string; consume: () => void }>();
  const [promoteIds, setPromoteIds] = useState<string[] | null>(null);
  const { doc, selection, tabSeq } = useEditor();
  const bare = useBare();
  const selectedBoard = previewBoardOf(doc, selection);
  useEffect(() => { setLeft(wide); }, [wide]);
  useEffect(() => { setRight(mid); }, [mid]);
  useEffect(() => { client.open(file); }, [file]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.code !== 'KeyP') return;
      const origin = (event.composedPath?.()[0] ?? event.target) as HTMLElement | null;
      if (getTextEdit() || origin?.closest?.('input, textarea, [contenteditable], [role="dialog"], [role="menu"]') || document.querySelector('.menu')) return;
      if (getPreview()) { event.preventDefault(); stopPreview(); return; }
      if (selectedBoard) { event.preventDefault(); startPreview(selectedBoard); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedBoard]);

  const openLeft = useCallback(() => { setLeft(true); if (!mid) setRight(false); }, [mid]);
  useEffect(() => {
    const request = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!client.documents.get(file)?.doc.nodes[id]) return;
      revealUi();
      openLeft();
      setRename({ id, file, consume: () => setRename(undefined) });
    };
    window.addEventListener('chort:rename', request);
    const onSend = (event: Event) => {
      const ids = (event as CustomEvent<string[]>).detail;
      if (Array.isArray(ids) && ids.length && client.current === file) setPromoteIds(ids);
    };
    window.addEventListener('chort:send-to-code', onSend);
    return () => {
      window.removeEventListener('chort:rename', request);
      window.removeEventListener('chort:send-to-code', onSend);
    };
  }, [file, openLeft]);
  const openRight = (next: Tab) => showTab(next);
  // Any showTab (pill, pin click, posted comment) opens the right panel; under 1024 it replaces the left one.
  const seen = useRef(tabSeq);
  useEffect(() => { if (tabSeq === seen.current) return; seen.current = tabSeq; setRight(true); if (!mid) setLeft(false); }, [tabSeq, mid]);
  const leftOver = left && !wide, rightOver = right && !mid;
  const closeOver = useCallback(() => { let closed = false; if (leftOver) { setLeft(false); closed = true; } if (rightOver) { setRight(false); closed = true; } return closed; }, [leftOver, rightOver]);
  // Fit room: 48 at the sides, clear of the chip or pill (16 + 40 + 16) plus the artboard label, and of the dock.
  const inset = useMemo(() => ({ top: !left || !right ? 96 : 72, right: 48, bottom: 72, left: 48 }), [left, right]);

  return <div className="editor">
    {!bare && left && wide && <LeftPanel over={false} onCollapse={() => setLeft(false)} rename={rename?.file === file ? rename : undefined} />}
    <div className="canvas-area">
      <Canvas key={file} inset={inset} onCanvas={closeOver} onEscape={closeOver} />
      {!bare && <>
        {!left && <FileChip onExpand={openLeft} />}
        {!right && <RightPill open={openRight} />}
        {leftOver && <LeftPanel over onCollapse={() => setLeft(false)} rename={rename?.file === file ? rename : undefined} />}
        {rightOver && <RightPanel over />}
      </>}
    </div>
    {!bare && right && mid && <RightPanel over={false} />}
    {promoteIds && doc && (() => {
      const nodes = promoteIds.map(id => doc.nodes[id]).filter(Boolean);
      if (!nodes.length) return null;
      const allBoards = nodes.every(n => Boolean(doc.pages[n.parent]));
      const hasComponent = nodes.some(n => Boolean(n.component));
      const defaultMode: PromoteMode = allBoards ? 'board' : hasComponent ? 'element' : 'component';
      const defaultName = nodes.length === 1 ? nodes[0].name : stripDocumentSuffix(file.split('/').pop() ?? 'Untitled');
      const summary = nodes.length === 1
        ? `Selected: ${nodes[0].name}`
        : `Selected: ${nodes.length} layers (${nodes.slice(0, 3).map(n => n.name).join(', ')}${nodes.length > 3 ? '…' : ''})`;
      return (
        <SendToCodeDialog
          sourceFile={file}
          nodeIds={nodes.map(n => n.id)}
          defaultName={defaultName}
          defaultMode={defaultMode}
          summary={summary}
          onClose={() => setPromoteIds(null)}
        />
      );
    })()}
  </div>;
}
