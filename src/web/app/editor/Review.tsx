import { LocationPill, projectLocationItems } from '../LocationPill.tsx';
import { pageIcon, useLinkedProject } from '../ProjectNav.tsx';
import { useEffect, useRef } from 'react';
import { Archive, ChevronLeft, ChevronRight, MessageCircle, Wrench, X } from 'lucide-react';
import type { Doc, Turn } from '../../../shared/types.ts';
import { client } from '../store.ts';
import { ControlRail, CountIcon, IconButton, PlainButton, SelectTrigger, StopButton } from '../ui/controls.tsx';
import { useHeld } from '../ui/glyph/hold.ts';
import { LivePill } from '../ui/LivePill.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { AlternativesSection } from './Alternatives.tsx';
import { BoardCheck } from './BoardCheck.tsx';
import { agentTargetInfo, useTimer } from './LeftPanel.tsx';
import { END_SHOWN, endSeenAt, useWake } from './live.ts';
import { targetLabel } from './turns.ts';
import { childrenOf, footerState, pageStep } from './logic.ts';
import { Comments } from './right/Comments.tsx';
import { BoardHtml } from './right/styles/Css.tsx';
import { Section } from './right/styles/Section.tsx';
import { followAgent, jumpToNode, select, setAgentHover, setPage, useEditor, useOpenCount } from './state.ts';

export type ReviewPane = 'comments' | 'workflows';

const boardsOf = (doc: Doc, page: string) => doc.pages[page]?.archive ? [] : childrenOf(doc, page).filter(node => node.type === 'frame');

// Top left in review: the page you are on, with the project's other places one click away.
export function PagesPill() {
  const { file, doc, page, turns } = useEditor();
  const project = useLinkedProject(file);
  if (!doc || !page) return null;
  const previous = pageStep(doc, page, -1), next = pageStep(doc, page, 1), current = doc.pages[page];
  // Steppers sit first so they stay under the pointer while the page name changes width.
  return <LocationPill className="float-pill review-nav" menuLabel="Pages" surface={project ? 'Draft' : undefined} label={current.name} icon={current.archive ? Archive : pageIcon(current.icon)}
    leading={(previous || next) && <>
      <Tooltip label="Previous page" keys="Page Up"><IconButton icon={ChevronLeft} label="Previous page" className="float-button" disabled={!previous} onClick={() => previous && setPage(previous)} /></Tooltip>
      <Tooltip label="Next page" keys="Page Down"><IconButton icon={ChevronRight} label="Next page" className="float-button" disabled={!next} onClick={() => next && setPage(next)} /></Tooltip>
    </>}
    items={projectLocationItems({ project, draftDoc: doc, activeDraftPage: page, onSelectDraftPage: setPage, turns })} />;
}

export function ReviewActions({ open }: { open: (pane: ReviewPane) => void }) {
  const { doc, page } = useEditor();
  const { count, scope } = useOpenCount();
  return <ControlRail label="Review tools" className="float-pill review-comments">
    {doc && page && boardsOf(doc, page).length > 0 && <Tooltip label="Board tools"><IconButton icon={Wrench} label="Board tools" className="float-button" onClick={() => open('workflows')} /></Tooltip>}
    <Tooltip label="Comments"><PlainButton className="float-button pill-count interactive" aria-label={`Comments, ${count}${scope}`} onClick={() => open('comments')}>
      <CountIcon icon={MessageCircle} count={count} />
    </PlainButton></Tooltip>
  </ControlRail>;
}

// Bottom left in review, while an agent runs: its glyph, word and target (hover marks it, click frames it), the time and stop.
// Then what it did for END_SHOWN, if this client saw it run: hover marks the layers it changed, click goes to the first.
export function LiveStatusView({ file, doc, page, turn, turns = [] }: { file: string; doc: Doc | null; page?: string | null; turn: Turn | null; turns?: Turn[] }) {
  const running = turn?.state === 'running' && turn.actor.kind === 'agent' ? turn : null;
  const last = useRef<Turn | null>(null);
  if (running) last.current = running;
  const endSeen = turn && !running && turn.id === last.current?.id ? endSeenAt(turn) : undefined;
  useWake(endSeen && endSeen + END_SHOWN);
  const ended = endSeen !== undefined && Date.now() - endSeen < END_SHOWN ? turn : null, shown = running ?? ended;
  const status = useHeld(running?.status ?? 'working');
  const timer = useTimer(running?.startedAt ?? null);
  const target = agentTargetInfo(doc, shown);
  const heldId = useHeld(target.jumpId ?? ''); // held like the word, so a burst of calls does not flick through layer names
  useEffect(() => () => setAgentHover([]), []);
  useEffect(() => { setAgentHover([]); }, [!running, !shown]);
  if (!shown) return null;
  const { glyph, word } = footerState({ turn: shown, status, endSeenAt: endSeen, noAgent: false, now: Date.now() });
  const jump = running ? heldId && (() => followAgent(heldId)) : target.jumpId && (() => jumpToNode(target.jumpId!, false));
  return <LivePill label={`${shown.actor.name} activity`} className="live-pill float-pill" state={running?.status ?? glyph} agent={shown.actor.name} word={word}
    target={running && targetLabel(doc, heldId, page)} others={turns.length - 1} onJump={jump || undefined} onHover={over => setAgentHover(over ? target.ids : [])}>
    {running && status !== 'waiting' && <span className="mono live-timer">{timer}</span>}
    {running && <Tooltip label="Stop"><StopButton label={`Stop ${running.actor.name}`} onClick={() => client.stop(file, running.actor.id, running.id)} /></Tooltip>}
  </LivePill>;
}

export function LiveStatus() {
  const { file, doc, page, turn, turns } = useEditor();
  return <LiveStatusView file={file} doc={doc} page={page} turn={turn} turns={turns} />;
}

function Workflows({ selected, close }: { selected: string | null; close: () => void }) {
  const { file, doc, page } = useEditor();
  const boards = doc && page ? boardsOf(doc, page) : [];
  useEffect(() => { if (!boards.length) close(); }, [boards.length, close]);
  if (!doc || !boards.length) return null;
  const board = boards.length === 1 ? boards[0] : boards.find(node => node.id === selected) ?? null;
  const rev = client.documents.get(file)?.rev ?? 0;
  return <div className="right-body">
    {boards.length > 1 && <Section title="Board">
      <SelectTrigger label="Board" value={board?.name ?? 'Whole page'} items={() => [
        { label: 'Whole page', checked: !board, onSelect: () => select([]) },
        ...boards.map(node => ({ label: node.name, checked: node.id === board?.id, onSelect: () => jumpToNode(node.id) })),
      ]} />
    </Section>}
    <AlternativesSection doc={doc} single={board} />
    {board && <>
      <BoardCheck key={board.id} file={file} nodeId={board.id} rev={rev} />
      <Section title="Export"><BoardHtml key={board.id} file={file} board={board} /></Section>
    </>}
  </div>;
}

export function ReviewPanel({ pane, selected, close }: { pane: ReviewPane; selected: string | null; close: () => void }) {
  const label = pane === 'comments' ? 'Comments' : 'Board tools';
  return <aside className="panel panel-right is-over" aria-label={label}>
    <div className="panel-header review-header"><h2 className="ins-title">{label}</h2><IconButton label="Close panel" icon={X} onClick={close} /></div>
    {pane === 'comments' ? <Comments /> : <Workflows selected={selected} close={close} />}
  </aside>;
}
