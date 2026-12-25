import { useTokenFilter, setTokenFilter } from './layerFilter.ts';
import { takeDraft } from '../ProjectNav.tsx';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { History as HistoryIcon, MessageCircle, SlidersHorizontal } from 'lucide-react';
import { stripDocumentSuffix } from '../../../shared/document-path.ts';
import type { Doc } from '../../../shared/types.ts';
import { client, setUi, useUi } from '../store.ts';
import { ControlRail, CountIcon, IconButton, PlainButton, SkeletonShell, Tabs } from '../ui/controls.tsx';
import { PANEL_BOUNDS, ResizeHandle, setPanelLayout, usePanelLayout } from '../ui/PanelResize.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { useModeMotion } from '../ui/motion.ts';
import { LiveStatus, PagesPill, ReviewActions, ReviewPanel, type ReviewPane } from './Review.tsx';
import { pageColor } from './live.ts';
import { Canvas } from './Canvas.tsx';
import { stopMotion } from './Motion.tsx';
import { FileChip, LeftPanel } from './LeftPanel.tsx';
import { defaultKind, takeExploration, type HandoffIntent } from './handoff.ts';
import { SendToCodeDialog } from './SendToCodeDialog.tsx';
import { Comments } from './right/Comments.tsx';
import { History } from './right/History.tsx';
import { Styles } from './right/Styles.tsx';
import { jumpToNode, revealUi, setPage, showTab, useBare, useEditor, useOpenCount, type Tab } from './state.ts';
import { UpdateCard } from '../ui/updates/UpdateCard.tsx';
import './Editor.css';

// Fit room: 48 at the sides, clear of the top pills (rail 20 + 12 + 36 + 8) plus the artboard label, and of the dock.
const INSET = { top: 100, right: 48, bottom: 72, left: 48 };

function boardOf(doc: Doc | null, selection: string[]): string | null {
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

function tabs({ count: comments, scope }: { count: number; scope: string }) {
  return [
    { value: 'styles' as Tab, icon: SlidersHorizontal, label: 'Inspect' },
    { value: 'comments' as Tab, icon: MessageCircle, label: comments ? `Comments, ${comments}${scope}` : 'Comments', count: comments },
    { value: 'history' as Tab, icon: HistoryIcon, label: 'History' },
  ];
}

function RightPanel({ over }: { over: boolean }) {
  const { selection, tab } = useEditor();
  const { rightWidth } = usePanelLayout();
  const comments = useOpenCount();
  return <aside className={`panel panel-right${over ? ' is-over' : ''}`} style={{ width: rightWidth }} aria-label="Inspector">
    <div className="panel-header right-header">
      <Tabs fill label="Panel" value={tab} onChange={showTab} options={tabs(comments)} />
    </div>
    <div className="panel-body">
      {tab === 'styles' ? <Styles selection={selection} /> : tab === 'comments' ? <Comments /> : <History />}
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
  const comments = useOpenCount();
  // Arrow keys move between the pill's buttons, as they do between the open panel's tabs.
  const key = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    const buttons = [...event.currentTarget.querySelectorAll('button')], at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (!step || at < 0) return;
    event.preventDefault();
    buttons[(at + step + buttons.length) % buttons.length].focus();
  };
  return <ControlRail label="Inspector" className="float-pill right-pill" onKeyDown={key}>
    {tabs(comments).map(item => <Tooltip key={item.value} label={item.label.replace(/,.*/, '')}>
      {item.count !== undefined
        ? <PlainButton className="float-button pill-count interactive" aria-label={item.label} onClick={() => open(item.value)}>
            <CountIcon icon={item.icon} count={item.count} />
          </PlainButton>
        : <IconButton icon={item.icon} label={item.label} className="float-button" onClick={() => open(item.value)} />}
    </Tooltip>)}
  </ControlRail>;
}

// Editor shell: resizable left and right panels flanking the canvas (bounds in PANEL_BOUNDS). Under 1200 the left panel
// closes to a chip, under 1024 the right panel closes to a pill; an opened closed panel floats over the canvas.
// At 1200 both default panels (240 + 280) leave 680 for the board.
export function Editor({ file }: { file: string }) {
  const width = useWidth();
  const wide = width >= 1200, mid = width >= 1024;
  const [initial] = useState(() => takeDraft(file));
  const addRequested = useRef(!!initial && !initial.page);
  const destination = useRef(initial);
  const create = useCallback(() => {
    const requested = addRequested.current;
    addRequested.current = false;
    return requested;
  }, []);
  const [editLeft, setEditLeft] = useState(wide);
  const [right, setRight] = useState(mid);
  const [rename, setRename] = useState<{ id: string; file: string; consume: () => void }>();
  const [handoff, setHandoff] = useState<{ ids: string[]; intent: HandoffIntent } | null>(null);
  const { doc, page, selection, tab, tabSeq } = useEditor();
  const { manualEditing, reviewLeft } = useUi();
  const setReviewLeft = useCallback((open: boolean) => setUi({ reviewLeft: open }), []);
  const left = manualEditing ? editLeft : reviewLeft;
  const setLeft = manualEditing ? setEditLeft : setReviewLeft;
  // Review / Edit and the panel buttons: side panels and their chip and pill slide in from and out toward their own edges, the
  // canvas painting up to an incoming panel's edge; other pills fade, and a pill that takes another's corner grows from its width.
  const shell = useRef<HTMLDivElement>(null), area = useRef<HTMLDivElement>(null), panels = `${manualEditing} ${left} ${right}`;
  useModeMotion(shell, panels, { move: false, leave: true, slide: '.panel', unclip: '.canvas-area, .viewport, .underlay, .overlay' });
  const [review, setReview] = useState<ReviewPane | null>(null);
  useModeMotion(area, `${panels} ${!manualEditing && !!review}`, { move: false, leave: true, slide: '.panel, .file-chip, .review-nav, .right-pill' });
  useEffect(() => { setReview(null); setRename(undefined); setHandoff(null); }, [manualEditing, file]);
  const bare = useBare();
  const selectedBoard = boardOf(doc, selection);
  useEffect(() => { setEditLeft(wide); }, [wide]);
  useEffect(() => { setRight(mid); }, [mid]);
  useEffect(() => {
    client.open(file);
    const target = destination.current;
    destination.current = undefined;
    if (target?.file !== file) return;
    if (target.page) setPage(target.page);
    else setEditLeft(true);
  }, [file]);
  // Leaving a file, or the editor, ends its play before the next file mounts.
  useEffect(() => stopMotion, [file]);
  useEffect(() => {
    if (!doc) return;
    const nodeId = takeExploration(file);
    if (nodeId) jumpToNode(nodeId);
  }, [file, doc]);

  const openLeft = useCallback(() => {
    if (manualEditing) { setEditLeft(true); if (!mid) setRight(false); }
    else { setReviewLeft(true); if (!mid) setReview(null); }
  }, [manualEditing, mid]);
  const tokenFilter = useTokenFilter();
  useEffect(() => {
    if (!tokenFilter) return;
    if (!manualEditing || tokenFilter.doc !== doc || tokenFilter.page !== page) setTokenFilter(null);
    else openLeft();
  }, [tokenFilter, doc, page, manualEditing, openLeft]);
  useEffect(() => {
    const request = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!manualEditing || !client.documents.get(file)?.doc.nodes[id]) return;
      revealUi();
      openLeft();
      setRename({ id, file, consume: () => setRename(undefined) });
    };
    window.addEventListener('chort:rename', request);
    const onSend = (event: Event) => {
      const detail = (event as CustomEvent<{ ids: string[]; intent: HandoffIntent }>).detail;
      if (detail?.ids?.length && client.current === file) setHandoff(detail);
    };
    window.addEventListener('chort:send-to-code', onSend);
    return () => {
      window.removeEventListener('chort:rename', request);
      window.removeEventListener('chort:send-to-code', onSend);
    };
  }, [file, openLeft, manualEditing]);
  const openRight = (next: Tab) => showTab(next);
  // Any showTab (pill, pin click, posted comment) opens the right panel; under 1024 it replaces the left one.
  const seen = useRef(tabSeq);
  useEffect(() => {
    if (tabSeq === seen.current) return;
    seen.current = tabSeq;
    if (!manualEditing) { if (tab === 'comments') setReview('comments'); return; }
    setRight(true);
    if (!mid) setLeft(false);
  }, [tabSeq, tab, mid, manualEditing]);
  const { leftWidth, rightWidth } = usePanelLayout();
  const leftOver = left && !wide, rightOver = manualEditing && right && !mid;
  const closeOver = useCallback(() => {
    if (leftOver) setLeft(false);
    if (rightOver) setRight(false);
    if (review) setReview(null);
    return leftOver || rightOver || !!review;
  }, [leftOver, rightOver, review, setLeft]);

  // Paint behind the whole sliding panel, including the part outside the final viewport.
  const background = doc && page ? pageColor(doc.pages[page].background, doc.tokens) : '';
  return <div ref={shell} className="editor" style={background ? { background } : undefined}>
    {!bare && left && wide && <LeftPanel create={create} over={false} onCollapse={() => setLeft(false)} rename={rename?.file === file ? rename : undefined} />}
    <div ref={area} className="canvas-area" style={{ '--over-left': !bare && leftOver ? `${leftWidth}px` : '0px', '--over-right': bare ? '0px' : rightOver ? `${rightWidth}px` : !manualEditing && review ? 'var(--container-panel)' : '0px' } as CSSProperties}>
      {/* Before the canvas, so Tab goes through the top controls first and its bottom toolbar after. */}
      {!bare && !manualEditing && <>
        {!left && <PagesPill onOpenLeft={openLeft} />}
        {review ? <ReviewPanel pane={review} selected={selectedBoard} close={closeOver} /> : <ReviewActions open={pane => { setReview(pane); if (!mid) setReviewLeft(false); }} />}
      </>}
      {!bare && manualEditing && <>
        {!left && <FileChip onExpand={openLeft} />}
        {!right && <RightPill open={openRight} />}
        {rightOver && <RightPanel over />}
      </>}
      <Canvas key={file} panels={panels} background={background} inset={INSET} onCanvas={closeOver} onEscape={closeOver} />
      {!doc && <div className="new-artboard-slot empty-state"><SkeletonShell label="Loading draft" /></div>}
      {!bare && !manualEditing && <LiveStatus />}
      {!bare && <UpdateCard />}
      {!bare && leftOver && <LeftPanel create={create} over onCollapse={() => setLeft(false)} rename={rename?.file === file ? rename : undefined} />}
    </div>
    {!bare && manualEditing && right && mid && <RightPanel over={false} />}
    {handoff && doc && (() => {
      const nodes = handoff.ids.map(id => doc.nodes[id]).filter(Boolean);
      if (!nodes.length) return null;
      const defaultMode = defaultKind(nodes, doc.pages);
      const defaultName = nodes.length === 1 ? nodes[0].name : stripDocumentSuffix(file.split('/').pop() ?? 'Untitled');
      const summary = nodes.length === 1
        ? nodes[0].name
        : `${nodes.length} layers (${nodes.slice(0, 3).map(n => n.name).join(', ')}${nodes.length > 3 ? '…' : ''})`;
      return (
        <SendToCodeDialog
          key={`${handoff.ids.join()}:${handoff.intent}`}
          sourceFile={file}
          nodeIds={nodes.map(n => n.id)}
          defaultName={defaultName}
          defaultMode={defaultMode}
          intent={handoff.intent}
          summary={summary}
          onClose={() => setHandoff(null)}
        />
      );
    })()}
  </div>;
}
