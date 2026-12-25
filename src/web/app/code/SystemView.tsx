import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Component, Timer } from 'lucide-react';
import type { Board, CodeMethods, Manifest, SystemComponent, SystemElement, SystemUsage } from '../../../shared/code.ts';
import { sharedElements } from '../../../shared/project-nav.ts';
import { Chip, Disclosure, SearchField, Segmented, Tabs } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { FoundationsBand } from './FoundationsBand.tsx';
import { SampleRow } from './Samples.tsx';
import type { Example } from './astro-elements.ts';
import { SystemComponentCard } from './SystemComponentCard.tsx';
import { STATES, SystemElementCard } from './SystemElementCard.tsx';
import { nextSpeed } from './model.ts';
import type { CodeWork } from './presence.ts';
import { WorkMark } from './WorkMark.tsx';
import { reducedMotion as osReducedMotion } from '../ui/motion.ts';
import { groupSystemItems, type FoundationKey } from './SystemIndex.tsx';
import type { ProjectState } from './useProject.ts';

type Mount = CodeMethods['code/start']['result']['boards'][number];
type FilterTab = 'all' | 'elements' | 'components';

export function isSpecimenMode(
  manifest: Manifest | undefined,
  families: ReadonlyMap<string, unknown>,
  elements: SystemElement[],
  components: SystemComponent[],
  usage?: SystemUsage,
): boolean {
  const hasSpecimens = families.size > 0 || (!!manifest && sharedElements(manifest).length > 0) || (usage?.astroComponents?.length ?? 0) > 0;
  const hasManual = elements.some((e) => !families.has(e.id)) || components.some((c) => !families.has(c.id));
  return hasSpecimens && !hasManual;
}

export function SystemView({
  location,
  file,
  state,
  work,
  boards,
  elements,
  components,
  elementMounts,
  componentMounts,
  usage,
  metrics,
  readyMounts,
  example, onExample, forced, selectedId,
  onSelect,
  onJumpBoard,
  register,
  send,
  speed,
  reducedMotion,
  onSpeed,
  focusFoundation,
  onClearFoundation,
  focusTarget,
  onClearFocusTarget,
  scrollRef,
  onSoloChange,
  comments,
}: {
  comments?: () => ReactNode; // drawn over the cards; called on every render, since a filter moves them
  location?: ReactNode; // the open-panel pill, in place of the title while the panel is closed
  file: string;
  state: ProjectState;
  work: CodeWork;
  boards: Board[];
  elements: SystemElement[];
  components: SystemComponent[];
  elementMounts: Mount[];
  componentMounts: Mount[];
  usage?: SystemUsage;
  metrics: Record<string, { scrollHeight: number }>;
  readyMounts: ReadonlySet<string>;
  example?: Example; onExample: (id: string, e: Example, tile?: HTMLElement) => void; forced: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onJumpBoard: (boardId: string) => void;
  register: (id: string, mountId: string, el: HTMLIFrameElement | null) => void;
  send: (id: string, type: string, detail?: object) => void;
  speed: number;
  reducedMotion: boolean;
  onSpeed: (next: number) => void;
  focusFoundation: FoundationKey | null;
  onClearFoundation: () => void;
  focusTarget?: { id: string; kind: 'element' | 'component' } | null;
  onClearFocusTarget?: () => void;
  scrollRef?: (el: HTMLDivElement | null) => void;
  onSoloChange?: (id: string | null) => void;
}) {
  const specimens = isSpecimenMode(state.project?.manifest, state.families, elements, components, usage);
  // Usage is read per source file: elements that share one would each claim every board that imports it.
  const sharedSources = useMemo(
    () => new Set(elements.map((e) => e.source).filter((s, i, all) => s && all.indexOf(s) !== i)),
    [elements],
  );
  const elementMountMap = useMemo(() => new Map(elementMounts.map((m) => [m.id, m])), [elementMounts]);
  const componentMountMap = useMemo(() => new Map(componentMounts.map((m) => [m.id, m])), [componentMounts]);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [query, setQuery] = useState('');
  const [globalState, setGlobalState] = useState('rest');
  const [cardStates, setCardStates] = useState<Record<string, string>>({});
  const [soloId, setSoloId] = useState<string | null>(null);
  const [openFoundations, setOpenFoundations] = useState(!specimens);
  const foundationsTouched = useRef(false);
  useEffect(() => {
    if (!foundationsTouched.current) setOpenFoundations(!specimens);
  }, [specimens]);
  const [openElements, setOpenElements] = useState(true);
  const [openComponents, setOpenComponents] = useState(true);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    onSoloChange?.(soloId);
  }, [soloId, onSoloChange]);

  const q = query.trim().toLowerCase();
  const visibleElements = useMemo(() => {
    const base = soloId ? elements.filter((e) => e.id === soloId) : elements;
    if (!q) return base;
    return base.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        (e.group ?? '').toLowerCase().includes(q) ||
        (e.source ?? e.module).toLowerCase().includes(q),
    );
  }, [elements, soloId, q]);

  const visibleComponents = useMemo(() => {
    const base = soloId ? components.filter((c) => c.id === soloId) : components;
    if (!q) return base;
    return base.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.group ?? '').toLowerCase().includes(q) ||
        (c.source ?? c.module).toLowerCase().includes(q),
    );
  }, [components, soloId, q]);

  const elementGroups = useMemo(() => groupSystemItems(visibleElements), [visibleElements]);
  const componentGroups = useMemo(() => groupSystemItems(visibleComponents), [visibleComponents]);
  const soloIsComponent = !!soloId && components.some((c) => c.id === soloId);
  const soloIsElement = !!soloId && elements.some((e) => e.id === soloId);

  useEffect(() => {
    if (!focusFoundation) return;
    setSoloId(null);
    setQuery('');
    setFilter((f) => (f === 'elements' || f === 'components' ? 'all' : f));
    setOpenFoundations(true);
    requestAnimationFrame(() => {
      bodyRef.current?.querySelector(`#sys-${focusFoundation}`)?.scrollIntoView({ behavior: osReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
    });
    onClearFoundation();
  }, [focusFoundation, onClearFoundation]);

  useEffect(() => {
    if (!focusTarget) return;
    setSoloId(null);
    setQuery(''); // a filter could hide the item
    if (focusTarget.kind === 'element') {
      setFilter((f) => (f === 'components' ? 'all' : f));
      setOpenElements(true);
    } else {
      setFilter((f) => (f === 'elements' ? 'all' : f));
      setOpenComponents(true);
    }
    requestAnimationFrame(() => {
      const domId = focusTarget.kind === 'element' ? `sys-el-${focusTarget.id}` : `sys-cmp-${focusTarget.id}`;
      bodyRef.current?.querySelector(`#${domId}`)?.scrollIntoView({ behavior: osReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
    });
    onClearFocusTarget?.();
  }, [focusTarget, onClearFocusTarget]);

  const applyGlobalState = (next: string) => {
    setGlobalState(next);
    setCardStates({});
    for (const el of elements) send(el.id, 'state', { state: next, scope: 'stage' });
    for (const cmp of components) {
      if (!cmp.states || !Object.keys(cmp.states).length) send(cmp.id, 'state', { state: next, scope: 'stage' });
    }
  };

  const applyCardState = useCallback((id: string, next: string) => {
    setCardStates((prev) => ({ ...prev, [id]: next }));
    send(id, 'state', { state: next, scope: 'stage' });
  }, [send]);

  const toggleSolo = useCallback((id: string) => {
    setSoloId((prev) => (prev === id ? null : id));
  }, []);

  const showFoundations = filter === 'all' && !soloId;
  const showElements = (filter === 'all' || filter === 'elements') && !soloIsComponent;
  const showComponents = (filter === 'components' || (filter === 'all' && components.length > 0)) && !soloIsElement;

  return (
    <main className="code-system" aria-label="Design system"
      onKeyDown={(event) => { if (event.key === 'Escape' && soloId && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); setSoloId(null); } }}>
      <header className="code-system-bar">
        {location || <div className="code-system-left">
          <Component size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />
          <h2>System</h2>
        </div>}
        {!specimens && <Tabs
          plain
          label="System section filter"
          value={filter}
          onChange={(v) => {
            setSoloId(null);
            setFilter(v);
          }}
          options={[
            { value: 'all', label: 'All' },
            { value: 'elements', label: 'Elements' },
            { value: 'components', label: 'Components' },
          ]}
        />}
        {(!specimens || elements.length > 8) && <SearchField className="code-system-search" placeholder="Filter…" aria-label="Filter system" value={query} onChange={setQuery} />}
        <div className="code-system-right">
          <Segmented size="small" label="Preview state" value={globalState} options={STATES} onChange={applyGlobalState} />
          <Tooltip label="Cycle playback speed">
            <Chip icon={Timer} aria-label={`Playback speed ${speed}×`} onClick={() => onSpeed(nextSpeed(speed))}>{speed}×</Chip>
          </Tooltip>
        </div>
      </header>

      <div
        className="code-system-body"
        ref={(el) => {
          bodyRef.current = el;
          scrollRef?.(el);
        }}
      >
        {showFoundations && (
          <FoundationsBand
            state={state}
            open={openFoundations}
            onToggle={() => {
              foundationsTouched.current = true;
              setOpenFoundations((v) => !v);
            }}
            speed={speed}
            reducedMotion={reducedMotion}
          />
        )}

        {showElements && (
          <section className="code-sys-section" aria-label="Elements">
            <div className="code-sys-heading-row">
              <Disclosure open={openElements} onToggle={() => setOpenElements((v) => !v)} label="Elements" count={elements.length} />
              {soloIsElement && <Chip onClick={() => setSoloId(null)}>All elements</Chip>}
            </div>
            {openElements &&
              (visibleElements.length ? (
                elementGroups.map(([groupName, items]) => (
                  <div key={groupName ?? '_all'} className="code-sys-group">
                    {groupName && (
                      <div className="code-sys-subhead">
                        <span>{groupName}</span>
                        <small>{items.length}</small>
                      </div>
                    )}
                    <div className={`code-elements-grid${soloId ? ' is-solo' : ''}`}>
                      {items.map((el) => state.families.has(el.id) ? (
                        <SampleRow key={el.id} family={state.families.get(el.id)!} forced={forced} globalState={globalState}
                          selected={selectedId === el.id ? example : undefined} choose={(e, tile) => onExample(el.id, e, tile)} mark={<WorkMark work={work} id={el.id} />} />
                      ) : (
                        <SystemElementCard
                          key={el.id}
                          file={file}
                          state={state}
                          element={el}
                          mark={<WorkMark work={work} id={el.id} radius={12} />}
                          mount={elementMountMap.get(el.id)}
                          boards={boards}
                          usedBy={usage?.items[el.id]?.usedBy ?? []}
                          sharedSource={sharedSources.has(el.source)}
                          contentHeight={metrics[el.id]?.scrollHeight ?? 0}
                          selected={selectedId === el.id}
                          solo={soloId === el.id}
                          running={state.status.running}
                          starting={state.starting}
                          ready={!!elementMountMap.get(el.id) && readyMounts.has(elementMountMap.get(el.id)!.mountId)}
                          activeState={cardStates[el.id] ?? globalState}
                          onSelect={onSelect}
                          onJumpBoard={onJumpBoard}
                          onCardState={applyCardState}
                          onToggleSolo={toggleSolo}
                          register={register}
                          send={send}
                        />
                      ))}
                    </div>
                  </div>
                ))
              ) : (
                <p className="code-muted">
                  {elements.length ? 'No matching elements' : 'No shared elements'}
                </p>
              ))}
          </section>
        )}

        {showComponents && (
          <section className="code-sys-section" aria-label="Components">
            <div className="code-sys-heading-row">
              <Disclosure open={openComponents} onToggle={() => setOpenComponents((v) => !v)} label="Components" count={components.length} />
              {soloIsComponent && <Chip onClick={() => setSoloId(null)}>All components</Chip>}
            </div>
            {openComponents &&
              (visibleComponents.length ? (
                componentGroups.map(([groupName, items]) => (
                  <div key={groupName ?? '_all'} className="code-sys-group">
                    {groupName && (
                      <div className="code-sys-subhead">
                        <span>{groupName}</span>
                        <small>{items.length}</small>
                      </div>
                    )}
                    <div className="code-components-stack">
                      {items.map((cmp) => state.families.has(cmp.id) ? (
                        <SampleRow key={cmp.id} family={state.families.get(cmp.id)!} forced={forced} globalState={globalState}
                          selected={selectedId === cmp.id ? example : undefined} choose={(e, tile) => onExample(cmp.id, e, tile)} mark={<WorkMark work={work} id={cmp.id} />} />
                      ) : (
                        <SystemComponentCard
                          key={cmp.id}
                          file={file}
                          state={state}
                          component={cmp}
                          mark={<WorkMark work={work} id={cmp.id} radius={12} />}
                          mount={componentMountMap.get(cmp.id)}
                          boards={boards}
                          usedBy={usage?.items[cmp.id]?.usedBy ?? []}
                          selected={selectedId === cmp.id}
                          solo={soloId === cmp.id}
                          running={state.status.running}
                          starting={state.starting}
                          readyMounts={readyMounts}
                          globalState={globalState}
                          onSelect={onSelect}
                          onJumpBoard={onJumpBoard}
                          onToggleSolo={toggleSolo}
                          register={register}
                          send={send}
                        />
                      ))}
                    </div>
                  </div>
                ))
              ) : (
                <p className="code-muted">
                  {components.length ? 'No matching components' : 'No shared components'}
                </p>
              ))}
          </section>
        )}
        {comments?.()}
      </div>
    </main>
  );
}
