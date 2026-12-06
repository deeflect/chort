import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Component,
  FileCode2,
  FolderOpen,
  GitFork,
  Layers,
  Palette,
  PanelLeftClose,
  Pencil,
  SquareRoundCorner,
  SwatchBook,
  Timer,
  Type,
} from 'lucide-react';
import type { Board, OutlineNode, SystemElement, Thread } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import { fileName } from '../TabBar.tsx';
import { client } from '../store.ts';
import { Button, Field, IconButton, PlainButton, SearchField, Tabs } from '../ui/controls.tsx';
import { Glyph } from '../ui/glyph/Glyph.tsx';
import { Menu } from '../ui/Menu.tsx';
import { sourceLabel, type Pick } from './model.ts';
import { OutlineTree } from './OutlineTree.tsx';
import { TokenField } from './TokenField.tsx';
import type { ProjectState } from './useProject.ts';

export { RightPanel } from './Inspector.tsx';

export type FoundationKey = 'palette' | 'typography' | 'radius' | 'motion';

const FOUNDATIONS: { id: FoundationKey; label: string; icon: typeof Palette }[] = [
  { id: 'palette', label: 'Palette', icon: Palette },
  { id: 'typography', label: 'Typography', icon: Type },
  { id: 'radius', label: 'Radius', icon: SquareRoundCorner },
  { id: 'motion', label: 'Motion', icon: Timer },
];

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
  selectedElement: string | null;
  onSelectElement: (id: string) => void;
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
  selectedElement,
  onSelectElement,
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

  return (
    <aside className="code-left" aria-label="Code project">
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
      </section>
      <div className="code-system-nav">
        <PlainButton aria-pressed={systemOpen} className="code-row interactive" onClick={openSystem}>
          <SwatchBook size={14} strokeWidth={1.5} />
          <span>System</span>
          {(elements.length > 0 || state.theme.tokens.length > 0) && (
            <small>{elements.length || state.theme.tokens.length}</small>
          )}
        </PlainButton>
      </div>
      {systemOpen ? (
        <div className="code-scroll code-index">
          <div className="code-index-head">Index</div>
          <div className="code-index-group">
            <PlainButton
              className="code-token-head interactive"
              aria-expanded={!closedGroups.has('idx:foundations')}
              onClick={() => toggleGroup('idx:foundations')}
            >
              {closedGroups.has('idx:foundations') ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
              <Layers size={13} strokeWidth={1.5} />
              <span>Foundations</span>
              <small>{FOUNDATIONS.length}</small>
            </PlainButton>
            {!closedGroups.has('idx:foundations') &&
              FOUNDATIONS.map(({ id, label, icon: Icon }) => (
                <PlainButton key={id} className="code-row code-index-item interactive" onClick={() => onJumpFoundation(id)}>
                  <Icon size={13} strokeWidth={1.5} />
                  <span>{label}</span>
                </PlainButton>
              ))}
          </div>
          {elements.length > 0 && (
            <div className="code-index-group">
              <PlainButton
                className="code-token-head interactive"
                aria-expanded={!closedGroups.has('idx:elements')}
                onClick={() => toggleGroup('idx:elements')}
              >
                {closedGroups.has('idx:elements') ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                <Component size={13} strokeWidth={1.5} />
                <span>Elements</span>
                <small>{elements.length}</small>
              </PlainButton>
              {!closedGroups.has('idx:elements') &&
                elements.map((el) => (
                  <PlainButton
                    key={el.id}
                    aria-pressed={selectedElement === el.id}
                    className="code-row code-index-item interactive"
                    onClick={() => onSelectElement(el.id)}
                  >
                    <Component size={13} strokeWidth={1.5} />
                    <span>{el.name}</span>
                  </PlainButton>
                ))}
            </div>
          )}
        </div>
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
              <OutlineTree boards={groups.get(group) ?? []} active={active} outlines={outlines} pick={pick} select={select} />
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
