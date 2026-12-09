import { useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Code2,
  FileCode2,
  FolderOpen,
  GitFork,
  LayoutGrid,
  PanelLeftClose,
  Pencil,
  SwatchBook,
} from 'lucide-react';
import type { Board, OutlineNode, SystemComponent, SystemElement, Thread } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import { fileName } from '../TabBar.tsx';
import { client } from '../store.ts';
import { Button, Field, IconButton, PlainButton, SearchField, Tabs } from '../ui/controls.tsx';
import { Glyph } from '../ui/glyph/Glyph.tsx';
import { Menu } from '../ui/Menu.tsx';
import { PANEL_BOUNDS, ResizeHandle, setPanelLayout, usePanelLayout } from '../ui/PanelResize.tsx';
import { ALL_FLOWS, sourceLabel, type Pick } from './model.ts';
import { OutlineTree } from './OutlineTree.tsx';
import { SystemIndex, type FoundationKey } from './SystemIndex.tsx';
import { TokenField } from './TokenField.tsx';
import type { ProjectState } from './useProject.ts';

export { RightPanel } from './Inspector.tsx';
export type { FoundationKey } from './SystemIndex.tsx';

type LeftProps = {
  file: string;
  state: ProjectState;
  groups: Map<string, Board[]>;
  group: string;
  systemOpen: boolean;
  openSystem: () => void;
  focus: (name: string) => void;
  active: string;
  outlines: Record<string, OutlineNode[]>;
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
  file,
  state,
  groups,
  group,
  systemOpen,
  openSystem,
  focus,
  active,
  outlines,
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
  const [tab, setTab] = useState<'theme' | 'outline'>('outline');
  const [tokenQuery, setTokenQuery] = useState('');
  const [closedGroups, setClosedGroups] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState(false);
  const { leftWidth, flowsHeight } = usePanelLayout();
  const asideRef = useRef<HTMLElement>(null);
  const flowsRef = useRef<HTMLDivElement>(null);
  const name = fileName(file);
  const q = tokenQuery.trim().toLowerCase();
  const tokenGroups = (['Colors', 'Radius', 'Type', 'Spacing', 'Motion', 'Other'] as const)
    .map(
      (label) =>
        [
          label,
          state.theme.tokens.filter(
            (t) => t.group === label && (!q || t.name.toLowerCase().includes(q) || t.value.toLowerCase().includes(q)),
          ),
        ] as const,
    )
    .filter(([, tokens]) => tokens.length);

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
    <aside ref={asideRef} className="code-left" style={{ width: leftWidth }} aria-label="Code project">
      <header className="code-file">
        <span className="code-file-tile" aria-hidden>
          <Code2 size={14} strokeWidth={1.5} />
        </span>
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
            <ChevronDown size={13} strokeWidth={1.5} />
          </PlainButton>
        )}
        <IconButton icon={PanelLeftClose} label="Close project panel" onClick={collapse} />
        {menu && (
          <Menu
            anchor={menu}
            label="Project"
            onClose={() => setMenu(null)}
            items={[
              { label: 'Rename', icon: Pencil, onSelect: () => setRenaming(true) },
              {
                label: 'Show in Finder',
                icon: FolderOpen,
                onSelect: () => {
                  void api('files.reveal', { file }).catch(state.fail);
                },
              },
            ]}
          />
        )}
      </header>
      <section className="code-flows">
        <div className="code-flows-head">
          <h3>Flows</h3>
        </div>
        <div ref={flowsRef} className="code-flows-list" style={flowsHeight !== null ? { maxHeight: flowsHeight } : undefined}>
          {groups.size > 1 && (
            <PlainButton
              aria-pressed={!systemOpen && group === ALL_FLOWS}
              className="code-row interactive"
              onClick={() => focus(ALL_FLOWS)}
            >
              <LayoutGrid size={14} strokeWidth={1.5} />
              <span>All flows</span>
              <small>{[...groups.values()].reduce((n, bs) => n + bs.length, 0)}</small>
            </PlainButton>
          )}
          {[...groups].map(([g, boards]) => (
            <PlainButton
              key={g}
              aria-pressed={!systemOpen && group === g}
              className="code-row interactive"
              onClick={() => focus(g)}
            >
              <GitFork size={14} strokeWidth={1.5} />
              <span>{g}</span>
              <small>{boards.length}</small>
            </PlainButton>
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
        <PlainButton aria-pressed={systemOpen} className="code-row interactive" onClick={openSystem}>
          <SwatchBook size={14} strokeWidth={1.5} />
          <span>System</span>
          {(() => {
            const u = state.project?.systemUsage;
            const issues = (u?.unregisteredRepeats.length ?? 0) + (u?.unusedItems.length ?? 0) + (u?.layerViolations?.length ?? 0) + (u?.orphanModules?.length ?? 0) + (state.report && !state.report.ok ? state.report.lint.length : 0);
            if (issues > 0) return <span className="code-system-issue-dot" title={`${issues} system/lint issues`} aria-label={`${issues} system issues`} />;
            return (elements.length + components.length > 0 || state.theme.tokens.length > 0) ? (
              <small>{elements.length + components.length || state.theme.tokens.length}</small>
            ) : null;
          })()}
        </PlainButton>
      </div>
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
      ) : (
        <>
          <div className="code-switch">
            <Tabs
              fill
              label="Project details"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'theme', label: 'Theme' },
                { value: 'outline', label: 'Outline' },
              ]}
            />
          </div>
          <div className="code-scroll">
            {tab === 'theme' ? (
              <div className="code-theme">
                <SearchField
                  className="field-flat code-theme-search"
                  placeholder="Search tokens"
                  aria-label="Search tokens"
                  value={tokenQuery}
                  onChange={setTokenQuery}
                />
                {tokenGroups.map(([label, tokens]) => {
                  const open = !closedGroups.has(label) || !!q;
                  return (
                    <section className="code-token-group" key={label}>
                      <PlainButton
                        className="code-token-head interactive"
                        aria-expanded={open}
                        onClick={() => toggleGroup(label)}
                      >
                        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <span>{label}</span>
                        <small>{tokens.length}</small>
                      </PlainButton>
                      {open && tokens.map((t, i) => <TokenField key={t.name + i} token={t} state={state} />)}
                    </section>
                  );
                })}
                {!state.theme.tokens.length && (
                  <p className="code-muted">{state.project?.trusted ? 'No theme tokens' : 'Trust to view tokens'}</p>
                )}
              </div>
            ) : (
              <OutlineTree
                boards={group === ALL_FLOWS ? [...groups.values()].flat() : (groups.get(group) ?? [])}
                active={active}
                outlines={outlines}
                pick={pick}
                select={select}
                elements={elements}
                components={components}
              />
            )}
          </div>
        </>
      )}
      <footer className="code-footer">
        <Glyph state={status === 'Updating' ? 'working' : status === 'Error' ? 'error' : 'idle'} size={18} />
        <span role="status">{status}</span>
        {(status === 'Stopped' || status === 'Trust required' || (status === 'Error' && !state.status.running)) && (
          <Button onClick={retry}>{status === 'Trust required' ? 'Review trust' : 'Start'}</Button>
        )}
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

export function ThreadCard({ thread, state, locate }: { thread: Thread; state: ProjectState; locate?: () => void }) {
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  async function action(a: 'reply' | 'resolve' | 'delete') {
    setBusy(true);
    try {
      await state.threadAction(thread, a, reply);
      if (a === 'reply') setReply('');
    } catch (e) {
      state.fail(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="code-thread">
      <PlainButton disabled={!locate} title={thread.source} className="code-source mono" onClick={locate}>
        <FileCode2 size={13} />
        {sourceLabel(thread.source)}
      </PlainButton>
      {thread.messages.map((m, i) => (
        <p key={i}>{m.text}</p>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (reply.trim() && !busy) void action('reply');
        }}
      >
        <Field aria-label="Reply" placeholder="Reply…" maxLength={16000} value={reply} onChange={(e) => setReply(e.target.value)} />
        <Button type="submit" disabled={busy || !reply.trim()}>
          Reply
        </Button>
      </form>
      <div className="code-thread-actions">
        <Button disabled={busy} onClick={() => void action('resolve')}>
          {thread.status === 'open' ? 'Resolve' : 'Reopen'}
        </Button>
        <Button disabled={busy} onClick={() => void action('delete')}>
          Delete
        </Button>
      </div>
    </article>
  );
}
