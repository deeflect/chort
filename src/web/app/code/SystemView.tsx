import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, SwatchBook, Timer } from 'lucide-react';
import type { Board, CodeMethods, SystemComponent, SystemElement, SystemUsage } from '../../../shared/code.ts';
import { PlainButton, SearchField, Segmented } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { FoundationsBand } from './FoundationsBand.tsx';
import { SystemComponentCard } from './SystemComponentCard.tsx';
import { SystemElementCard } from './SystemElementCard.tsx';
import { groupSystemItems, type FoundationKey } from './SystemIndex.tsx';
import type { ProjectState } from './useProject.ts';

type Mount = CodeMethods['code/start']['result']['boards'][number];
type FilterTab = 'all' | 'foundations' | 'elements' | 'components';

const STATES = [
  { value: 'rest', label: 'Default' },
  { value: 'hover', label: 'Hover' },
  { value: 'focus-visible', label: 'Focus' },
  { value: 'disabled', label: 'Disabled' },
] as const;

const SPEEDS = [1, 0.5, 0.25, 0.1] as const;

export function SystemView({
  file,
  state,
  boards,
  elements,
  components,
  elementMounts,
  componentMounts,
  usage,
  selectedId,
  onSelect,
  onJumpBoard,
  register,
  send,
  interact,
  onToggleInteract,
  speed,
  reducedMotion,
  onSpeed,
  focusFoundation,
  onClearFoundation,
  focusTarget,
  onClearFocusTarget,
  scrollRef,
  onSoloChange,
}: {
  file: string;
  state: ProjectState;
  boards: Board[];
  elements: SystemElement[];
  components: SystemComponent[];
  elementMounts: Mount[];
  componentMounts: Mount[];
  usage?: SystemUsage;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onJumpBoard: (boardId: string) => void;
  register: (id: string, mountId: string, el: HTMLIFrameElement | null) => void;
  send: (id: string, type: string, detail?: object) => void;
  interact: boolean;
  onToggleInteract: () => void;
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
  const [filter, setFilter] = useState<FilterTab>('all');
  const [query, setQuery] = useState('');
  const [globalState, setGlobalState] = useState('rest');
  const [cardStates, setCardStates] = useState<Record<string, string>>({});
  const [soloId, setSoloId] = useState<string | null>(null);
  const [openFoundations, setOpenFoundations] = useState(true);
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
    setFilter((f) => (f === 'elements' || f === 'components' ? 'all' : f));
    setOpenFoundations(true);
    requestAnimationFrame(() => {
      bodyRef.current?.querySelector(`#sys-${focusFoundation}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    onClearFoundation();
  }, [focusFoundation, onClearFoundation]);

  useEffect(() => {
    if (!focusTarget) return;
    setSoloId(null);
    if (focusTarget.kind === 'element') {
      setFilter((f) => (f === 'foundations' || f === 'components' ? 'all' : f));
      setOpenElements(true);
    } else {
      setFilter((f) => (f === 'foundations' || f === 'elements' ? 'all' : f));
      setOpenComponents(true);
    }
    requestAnimationFrame(() => {
      const domId = focusTarget.kind === 'element' ? `sys-el-${focusTarget.id}` : `sys-cmp-${focusTarget.id}`;
      bodyRef.current?.querySelector(`#${domId}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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

  const applyCardState = (id: string, next: string) => {
    setCardStates((prev) => ({ ...prev, [id]: next }));
    send(id, 'state', { state: next, scope: 'stage' });
  };

  const showFoundations = (filter === 'all' || filter === 'foundations') && !soloId;
  const showElements = (filter === 'all' || filter === 'elements') && !soloIsComponent;
  const showComponents = (filter === 'components' || (filter === 'all' && components.length > 0)) && !soloIsElement;

  return (
    <main className="code-system" aria-label="Design system">
      <header className="code-system-bar">
        <div className="code-system-left">
          <SwatchBook size={15} strokeWidth={1.5} className="ins-icon" aria-hidden />
          <h2>System</h2>
          <Segmented
            small
            label="System section filter"
            value={filter}
            onChange={(v) => {
              setSoloId(null);
              setFilter(v);
            }}
            options={[
              { value: 'all', label: 'All' },
              { value: 'foundations', label: 'Foundations' },
              { value: 'elements', label: 'Elements' },
              { value: 'components', label: 'Components' },
            ]}
          />
        </div>
        <SearchField className="code-system-search" placeholder="Filter…" aria-label="Filter system" value={query} onChange={setQuery} />
        <div className="code-system-right">
          <div className="code-state-strip" role="group" aria-label="Preview state">
            {STATES.map((s) => (
              <PlainButton
                key={s.value}
                className={`code-state-btn interactive${globalState === s.value ? ' is-active' : ''}`}
                aria-pressed={globalState === s.value}
                onClick={() => applyGlobalState(s.value)}
              >
                {s.label}
              </PlainButton>
            ))}
          </div>
          <Tooltip label={interact ? 'Switch to Design inspect mode (I)' : 'Interact with live elements (I or hold Option)'}>
            <PlainButton
              className={`code-system-mode interactive${interact ? ' is-active' : ''}`}
              aria-pressed={interact}
              onClick={onToggleInteract}
            >
              {interact ? 'Interact' : 'Design'}
            </PlainButton>
          </Tooltip>
          <Tooltip label="Cycle playback speed">
            <PlainButton
              className="code-system-speed mono interactive"
              onClick={() => onSpeed(SPEEDS[(SPEEDS.indexOf(speed as (typeof SPEEDS)[number]) + 1) % SPEEDS.length])}
            >
              <Timer size={13} strokeWidth={1.5} aria-hidden />
              <span>{speed}×</span>
            </PlainButton>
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
            onToggle={() => setOpenFoundations((v) => !v)}
            speed={speed}
            reducedMotion={reducedMotion}
          />
        )}

        {showElements && (
          <section className="code-sys-section" aria-label="Elements">
            <div className="code-sys-heading-row">
              <PlainButton className="code-sys-heading interactive" aria-expanded={openElements} onClick={() => setOpenElements((v) => !v)}>
                {openElements ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span>Elements</span>
                <small className="mono">{elements.length}</small>
              </PlainButton>
              {soloIsElement && (
                <PlainButton className="code-sys-back interactive" onClick={() => setSoloId(null)}>
                  All elements
                </PlainButton>
              )}
            </div>
            {openElements &&
              (visibleElements.length ? (
                elementGroups.map(([groupName, items]) => (
                  <div key={groupName ?? '_all'} className="code-sys-group">
                    {groupName && (
                      <div className="code-sys-subhead">
                        <span>{groupName}</span>
                        <small className="mono">{items.length}</small>
                      </div>
                    )}
                    <div className={`code-elements-grid${soloId ? ' is-solo' : ''}`}>
                      {items.map((el) => (
                        <SystemElementCard
                          key={el.id}
                          file={file}
                          state={state}
                          element={el}
                          mount={elementMounts.find((m) => m.id === el.id)}
                          boards={boards}
                          usedBy={usage?.items[el.id]?.usedBy ?? []}
                          selected={selectedId === el.id}
                          solo={soloId === el.id}
                          running={state.status.running}
                          interact={interact}
                          activeState={cardStates[el.id] ?? globalState}
                          onSelect={() => onSelect(el.id)}
                          onJumpBoard={onJumpBoard}
                          onCardState={(next) => applyCardState(el.id, next)}
                          onToggleSolo={() => setSoloId((prev) => (prev === el.id ? null : el.id))}
                          register={register}
                          send={send}
                        />
                      ))}
                    </div>
                  </div>
                ))
              ) : (
                <p className="code-muted">
                  {elements.length ? 'No matching elements' : 'Add system.elements in chort.json to preview atomic primitives.'}
                </p>
              ))}
          </section>
        )}

        {showComponents && (
          <section className="code-sys-section" aria-label="Components">
            <div className="code-sys-heading-row">
              <PlainButton className="code-sys-heading interactive" aria-expanded={openComponents} onClick={() => setOpenComponents((v) => !v)}>
                {openComponents ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span>Components</span>
                <small className="mono">{components.length}</small>
              </PlainButton>
              {soloIsComponent && (
                <PlainButton className="code-sys-back interactive" onClick={() => setSoloId(null)}>
                  All components
                </PlainButton>
              )}
            </div>
            {openComponents &&
              (visibleComponents.length ? (
                componentGroups.map(([groupName, items]) => (
                  <div key={groupName ?? '_all'} className="code-sys-group">
                    {groupName && (
                      <div className="code-sys-subhead">
                        <span>{groupName}</span>
                        <small className="mono">{items.length}</small>
                      </div>
                    )}
                    <div className="code-components-stack">
                      {items.map((cmp) => (
                        <SystemComponentCard
                          key={cmp.id}
                          file={file}
                          state={state}
                          component={cmp}
                          mount={componentMounts.find((m) => m.id === cmp.id)}
                          boards={boards}
                          usedBy={usage?.items[cmp.id]?.usedBy ?? []}
                          selected={selectedId === cmp.id}
                          solo={soloId === cmp.id}
                          running={state.status.running}
                          interact={interact}
                          globalState={globalState}
                          onSelect={() => onSelect(cmp.id)}
                          onJumpBoard={onJumpBoard}
                          onToggleSolo={() => setSoloId((prev) => (prev === cmp.id ? null : cmp.id))}
                          register={register}
                          send={send}
                        />
                      ))}
                    </div>
                  </div>
                ))
              ) : (
                <p className="code-muted">
                  {components.length ? 'No matching components' : 'Add system.components in chort.json for repeating chrome and responsive assemblies.'}
                </p>
              ))}
          </section>
        )}
      </div>
    </main>
  );
}
