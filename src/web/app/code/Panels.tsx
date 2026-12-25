import { ProjectNav, type useLinkedProject } from '../ProjectNav.tsx';
import { boardLabel } from '../logic.ts';
import { Fragment, useRef, useState } from 'react';
import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  Code2,
  Component,
  Frame,
  LayoutGrid,
  Layers2,
  PanelLeftClose,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import type { Board, OutlineNode, SystemComponent, SystemElement, Thread } from '../../../shared/code.ts';
import { sharedElements } from '../../../shared/project-nav.ts';
import { ThreadScope } from './ThreadScope.tsx';
import { api } from '../../client/api.ts';
import { fileName } from '../TabBar.tsx';
import { client, useClient } from '../store.ts';
import { menuItems } from '../home/Home.tsx';
import { Button, Field, IconButton, PlainButton, Row } from '../ui/controls.tsx';
import { LiveGlyph } from '../ui/glyph/Glyph.tsx';
import { Menu } from '../ui/Menu.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { AgentMenu, codePrompt } from '../ui/AgentMenu.tsx';
import { PANEL_BOUNDS, ResizeHandle, setPanelLayout, usePanelLayout } from '../ui/PanelResize.tsx';
import { ALL_FLOWS, sourceLabel, type Pick } from './model.ts';
import type { ActiveSystemItem } from './SystemUsagePopover.tsx';
import { OutlineTree } from './OutlineTree.tsx';
import { ProjectMode } from './ProjectMode.tsx';
import { SystemIndex, type FoundationKey } from './SystemIndex.tsx';
import type { CodeWork } from './presence.ts';
import type { ProjectState } from './useProject.ts';

import { systemIssueCount } from './Inspector.tsx';

export { RightPanel } from './Inspector.tsx';
export type { FoundationKey } from './SystemIndex.tsx';

type LeftProps = {
  project?: ReturnType<typeof useLinkedProject>;
  file: string;
  state: ProjectState;
  groups: Map<string, Board[]>;
  group: string;
  systemOpen: boolean;
  openSystem: () => void;
  work: CodeWork['on'];
  focus: (name: string) => void;
  active: string;
  outlines: Record<string, OutlineNode[]>;
  resolutions: Record<string, string>;
  systemBySource: Map<string, ActiveSystemItem>;
  pick: Pick | null;
  select: (id: string, n?: OutlineNode) => void;
  elements: SystemElement[];
  components: SystemComponent[];
  selectedElement: string | null;
  onSelectElement: (id: string) => void;
  onSelectComponent: (id: string) => void;
  onJumpFoundation: (id: FoundationKey) => void;
  collapse: () => void;
  status: string;
  retry: () => void;
};

export function LeftPanel({
  project,
  file,
  state,
  groups,
  group,
  systemOpen,
  openSystem,
  work,
  focus,
  active,
  outlines,
  resolutions,
  systemBySource,
  pick,
  select,
  elements,
  components,
  selectedElement,
  onSelectElement,
  onSelectComponent,
  onJumpFoundation,
  collapse,
  status,
  retry,
}: LeftProps) {
  const [closedGroups, setClosedGroups] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [agentMenu, setAgentMenu] = useState<DOMRect | null>(null);
  const { leftWidth, flowsHeight } = usePanelLayout();
  const asideRef = useRef<HTMLElement>(null);
  const flowsRef = useRef<HTMLDivElement>(null);
  const name = fileName(file);
  const stopped = status === 'Stopped' || (status === 'Error' && !state.status.running);
  const info = useClient().files.find((row) => row.file === file), draft = project && client.files.find((row) => row.file === project.draft);
  const issues = systemIssueCount(state.project?.systemUsage, state.report);
  // Counted as the Draft project list counts it (files.ts): elements, components and any unmounted Astro components System will show.
  const shownSources = new Set([...elements, ...components].map((e) => e.source ?? e.module));
  const pendingShared = (state.project?.manifest ? sharedElements(state.project.manifest) : []).map((s) => s.path);
  const pendingDiscovered = (state.project?.systemUsage?.astroComponents ?? []).map((c) => c.source);
  const pendingExtra = new Set([...pendingShared, ...pendingDiscovered].filter((p) => !shownSources.has(p)));
  const systemCount = elements.length + components.length + pendingExtra.size;
  const boards = group === ALL_FLOWS ? [...groups.values()].flat() : (groups.get(group) ?? []);
  // An agent's glyph takes the place of a row's count.
  const flowWork = (flow: string) => (flow === ALL_FLOWS ? [...groups.values()].flat() : groups.get(flow) ?? []).map((b) => work[b.id]).find(Boolean);
  const systemWork = [...elements, ...components].map((item) => work[item.id]).find(Boolean);
  const toggleGroup = (key: string) =>
    setClosedGroups((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const maxFlowsHeight = () => {
    const h = asideRef.current?.clientHeight;
    return h ? Math.min(PANEL_BOUNDS.flows.max, Math.max(PANEL_BOUNDS.flows.default, h - 260)) : PANEL_BOUNDS.flows.max;
  };

  return (
    <aside ref={asideRef} className="code-left" data-linked={project ? true : undefined} style={{ width: leftWidth }} aria-label="Code project">
      <header className="code-file">
        {project ? <Layers2 className="project-icon" size={14} strokeWidth={1.5} aria-hidden /> : <span className="code-file-tile" aria-hidden>
          <Code2 size={14} strokeWidth={1.5} />
        </span>}
        {renaming ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const value = String(new FormData(e.currentTarget).get('name')).trim();
              if (!value || value === name) {
                setRenaming(false);
                return;
              }
              try {
                await api('files.rename', { file, name: value });
                await client.refreshFiles();
                setRenaming(false);
              } catch (err) {
                state.fail(err);
              }
            }}
          >
            <Field
              aria-label="File name"
              className="field-inline"
              name="name"
              defaultValue={name}
              autoFocus
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setRenaming(false);
              }}
            />
          </form>
        ) : (
          <PlainButton className="code-file-btn interactive" aria-haspopup="menu" onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}>
            <span>{name}</span>
            <ChevronDown size={14} strokeWidth={1.5} />
          </PlainButton>
        )}
        <IconButton icon={PanelLeftClose} label="Close project panel" onClick={collapse} />
        {menu && info && (
          <Menu
            anchor={menu}
            label="Project"
            onClose={() => setMenu(null)}
            items={menuItems({ ...info, draft }, () => setRenaming(true))}
          />
        )}
      </header>
      {project ? <ProjectNav project={project} code={{
        flows: state.project ? [...groups].map(([name, list]) => [name, list.length]) : project.flows,
        system: state.project ? systemCount : project.system,
        selected: systemOpen ? null : group,
        choose: name => name ? focus(name) : openSystem(),
        issues, editable: state.manualEditing, flowWork, systemWork,
      }} /> : <>
      <section className="code-flows">
        <div className="code-flows-head">
          <h3>Flows</h3>
        </div>
        <div ref={flowsRef} className="code-flows-list" style={flowsHeight !== null ? { maxHeight: flowsHeight } : undefined}>
          {groups.size > 1 && (
            <Row size="small" icon={LayoutGrid} label="All flows" trailing={<LiveGlyph state={flowWork(ALL_FLOWS)} fallback={[...groups.values()].reduce((n, bs) => n + bs.length, 0)} />}
              aria-pressed={!systemOpen && group === ALL_FLOWS} onClick={() => focus(ALL_FLOWS)} />
          )}
          {[...groups].map(([g, boards]) => (
            <Row key={g} size="small" icon={Workflow} label={g} trailing={<LiveGlyph state={flowWork(g)} fallback={boards.length} />} aria-pressed={!systemOpen && group === g} onClick={() => focus(g)} />
          ))}
        </div>
        <ResizeHandle
          axis="y"
          side="bottom"
          label="Resize flows list"
          value={flowsHeight ?? PANEL_BOUNDS.flows.default}
          min={PANEL_BOUNDS.flows.min}
          max={maxFlowsHeight}
          onStart={() => flowsRef.current?.getBoundingClientRect().height ?? PANEL_BOUNDS.flows.default}
          onChange={(next, commit) => setPanelLayout({ flowsHeight: next }, commit)}
          onReset={() => setPanelLayout({ flowsHeight: null })}
        />
      </section>
      <div className="code-system-nav">
        <Row size="small" icon={Component} label="System" aria-pressed={systemOpen} onClick={openSystem}
          trailing={<LiveGlyph state={systemWork} fallback={issues > 0
            ? <span className="code-system-issue-dot" title={`${issues} system/lint issues`} role="img" aria-label={`${issues} system issues`} />
            : systemCount || state.theme.tokens.length || undefined} />} />
      </div>
      </>}
      {systemOpen ? (
        <SystemIndex
          elements={elements}
          components={components}
          selectedId={selectedElement}
          closedGroups={closedGroups}
          toggleGroup={toggleGroup}
          onSelectElement={onSelectElement}
          onSelectComponent={onSelectComponent}
          onJumpFoundation={onJumpFoundation}
        />
      ) : !state.manualEditing ? (
        <div className="code-scroll">
          {(group === ALL_FLOWS ? [...groups] : [[group, boards] as const]).map(([flow, list]) => (
            <Fragment key={flow}>
              <div className="project-heading project-outline">{flow}</div>
              <div className="code-tree">
                {list.map((board) => (
                  <Row key={board.id} size="small" icon={Frame} label={boardLabel(board.name, project?.name)} title={board.name} trailing={<LiveGlyph state={work[board.id]} fallback={board.variant} />}
                    aria-pressed={active === board.id} onClick={() => select(board.id)} />
                ))}
              </div>
            </Fragment>
          ))}
        </div>
      ) : (
        <div className="code-scroll">
          {project && <div className="project-heading project-outline">Outline</div>}
          <OutlineTree work={work} resolutions={resolutions} note={status === 'Preview only' ? status : stopped ? 'Preview not running' : 'Inspecting board…'} project={project?.name} boards={boards} active={active} outlines={outlines} pick={pick} select={select} systemBySource={systemBySource} />
        </div>
      )}
      <footer className="code-footer">
        <div className="agent-footer" title={status === 'Preview only' ? 'Preview only: not trusted to run' : `Preview: ${status}`}>
          <span className={`status-word${status === 'Error' ? ' is-error' : ''}`} role="status">{status === 'Preview only' ? status : `Preview: ${status}`}</span>
        </div>
        <ProjectMode state={state} />
        {(stopped || status === 'Preview only') && (
          <Button onClick={retry}>{stopped ? 'Start' : 'Trust…'}</Button>
        )}
        <Tooltip label="Agent"><IconButton icon={Bot} label="Agent" pressed={!!agentMenu} aria-pressed={undefined} aria-haspopup="menu" aria-expanded={!!agentMenu}
          onClick={e => setAgentMenu(agentMenu ? null : e.currentTarget.getBoundingClientRect())} /></Tooltip>
        {agentMenu && <AgentMenu anchor={agentMenu} file={file} prompt={() => codePrompt(file, boards.find((b) => b.id === active))} onClose={() => setAgentMenu(null)} />}
      </footer>
      <ResizeHandle
        axis="x"
        side="end"
        label="Resize project panel"
        value={leftWidth}
        min={PANEL_BOUNDS.left.min}
        max={PANEL_BOUNDS.left.max}
        onChange={(next, commit) => setPanelLayout({ leftWidth: next }, commit)}
        onReset={() => setPanelLayout({ leftWidth: PANEL_BOUNDS.left.default })}
      />
    </aside>
  );
}

// Typed but unsent replies, so one survives its card closing, moving between canvas and panel, or losing its pin.
const replies = new Map<string, string>();
export function ThreadCard({ thread, state, locate, onJumpBoard, onResolved, close }: { thread: Thread; onJumpBoard?: (id: string) => void; state: ProjectState; locate?: () => void; onResolved?: () => void; close?: () => void }) {
  const [reply, setText] = useState(() => replies.get(thread.id) ?? '');
  const setReply = (text: string) => { if (text) replies.set(thread.id, text); else replies.delete(thread.id); setText(text); };
  const [scope, setScope] = useState(false);
  const [busy, setBusy] = useState(false);
  const { boards = [], system } = state.project?.manifest ?? {};
  const removed = !!state.project && ![...boards, ...(system?.elements ?? []), ...(system?.components ?? [])].some((b) => b.id === thread.boardId);
  async function action(a: 'reply' | 'resolve' | 'delete') {
    setBusy(true);
    try {
      await state.threadAction(thread, a, reply);
      if (a === 'reply') setReply('');
      if (a === 'resolve' && thread.status === 'open') onResolved?.();
    } catch (e) {
      state.fail(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="code-thread">
      <div className="code-thread-head">
        <PlainButton disabled={!locate || removed} title={thread.area ? `${thread.source} · framed at ${thread.area.viewport.width} × ${thread.area.viewport.height}` : thread.source} className="code-thread-target" onClick={locate}>
          <span>{thread.area ? `Area · ${Math.round(thread.area.width)} × ${Math.round(thread.area.height)}` : sourceLabel(thread.source)}</span>
        </PlainButton>
        <IconButton icon={Check} size={14} label={thread.status === 'open' ? 'Resolve' : 'Reopen'} pressed={thread.status === 'resolved'} disabled={busy} onClick={() => void action('resolve')} />
        <IconButton icon={Trash2} size={14} label="Delete comment" disabled={busy} onClick={() => void action('delete')} />
        {close && <IconButton icon={X} size={14} label="Close thread" onClick={close} />}
      </div>
      {removed && <small>Board removed from this project</small>}
      {thread.call && onJumpBoard && state.project && <>
        <Button aria-expanded={scope} onClick={() => setScope(!scope)}>{scope ? 'Hide component usage' : 'Show component usage'}</Button>
        {scope && <ThreadScope key={state.status.revision} file={state.project.file} thread={thread} boards={state.project.manifest.boards} jump={onJumpBoard} />}
      </>}
      {thread.messages.map((m, i) => (
        <p key={i}>{m.text}</p>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (reply.trim() && !busy) void action('reply');
        }}
      >
        <Field
          className="code-reply"
          aria-label="Reply"
          placeholder="Reply…"
          maxLength={16000}
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          trailing={<IconButton icon={ArrowUp} size={14} className="code-comment-send" label="Send reply" type="submit" disabled={busy || !reply.trim()} />}
        />
      </form>
    </article>
  );
}
