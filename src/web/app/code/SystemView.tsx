import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Component, Maximize2, Minimize2, RotateCcw, SwatchBook, Timer } from 'lucide-react';
import type { CodeMethods, SystemElement } from '../../../shared/code.ts';
import { IconButton, PlainButton, SearchField, Segmented } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { FoundationsBand } from './FoundationsBand.tsx';
import type { FoundationKey } from './Panels.tsx';
import type { ProjectState } from './useProject.ts';

type Mount = CodeMethods['code/start']['result']['boards'][number];
type FilterTab = 'all' | 'foundations' | 'elements';

const STATES = [
  { value: 'rest', label: 'Default' },
  { value: 'hover', label: 'Hover' },
  { value: 'focus-visible', label: 'Focus' },
  { value: 'disabled', label: 'Disabled' },
] as const;

const SPEEDS = [1, 0.5, 0.25, 0.1] as const;

export function SystemView({
  state,
  elements,
  mounts,
  selectedId,
  onSelect,
  register,
  send,
  interact,
  onToggleInteract,
  speed,
  reducedMotion,
  onSpeed,
  focusFoundation,
  onClearFoundation,
  scrollRef,
  onSoloChange,
}: {
  state: ProjectState;
  elements: SystemElement[];
  mounts: Mount[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  register: (id: string, el: HTMLIFrameElement | null) => void;
  send: (id: string, type: string, detail?: object) => void;
  interact: boolean;
  onToggleInteract: () => void;
  speed: number;
  reducedMotion: boolean;
  onSpeed: (next: number) => void;
  focusFoundation: FoundationKey | null;
  onClearFoundation: () => void;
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
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    onSoloChange?.(soloId);
  }, [soloId, onSoloChange]);

  const q = query.trim().toLowerCase();
  const visibleElements = useMemo(() => {
    const base = soloId ? elements.filter((e) => e.id === soloId) : elements;
    if (!q) return base;
    return base.filter((e) => e.name.toLowerCase().includes(q) || (e.source ?? e.module).toLowerCase().includes(q));
  }, [elements, soloId, q]);

  useEffect(() => {
    if (!focusFoundation) return;
    setFilter((f) => (f === 'elements' ? 'all' : f));
    setOpenFoundations(true);
    requestAnimationFrame(() => {
      bodyRef.current?.querySelector(`#sys-${focusFoundation}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    onClearFoundation();
  }, [focusFoundation, onClearFoundation]);

  const applyGlobalState = (next: string) => {
    setGlobalState(next);
    setCardStates({});
    for (const el of elements) send(el.id, 'state', { state: next, scope: 'stage' });
  };

  const applyCardState = (id: string, next: string) => {
    setCardStates((prev) => ({ ...prev, [id]: next }));
    send(id, 'state', { state: next, scope: 'stage' });
  };

  const showFoundations = (filter === 'all' || filter === 'foundations') && !soloId;
  const showElements = filter === 'all' || filter === 'elements';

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
              {soloId && (
                <PlainButton className="code-sys-back interactive" onClick={() => setSoloId(null)}>
                  All elements
                </PlainButton>
              )}
            </div>
            {openElements && (
              <div className={`code-elements-grid${soloId ? ' is-solo' : ''}`}>
                {visibleElements.map((el) => {
                  const mount = mounts.find((m) => m.id === el.id);
                  const selected = selectedId === el.id;
                  const activeState = cardStates[el.id] ?? globalState;
                  const stageHeight = soloId === el.id ? Math.max(360, el.height ?? 360) : (el.height ?? 192);
                  return (
                    <article
                      key={el.id}
                      id={`sys-el-${el.id}`}
                      className={`code-element-card${selected ? ' is-selected' : ''}`}
                      onPointerDown={() => onSelect(el.id)}
                    >
                      <header className="code-element-head">
                        <div className="code-element-title">
                          <Component size={13} strokeWidth={1.5} className="ins-icon" aria-hidden />
                          <span>{el.name}</span>
                        </div>
                        <div className="code-element-controls">
                          <div className="code-state-strip" role="group" aria-label={`${el.name} state`}>
                            {STATES.map((s) => (
                              <PlainButton
                                key={s.value}
                                className={`code-state-btn interactive${activeState === s.value ? ' is-active' : ''}`}
                                aria-pressed={activeState === s.value}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelect(el.id);
                                  applyCardState(el.id, s.value);
                                }}
                              >
                                {s.label}
                              </PlainButton>
                            ))}
                          </div>
                          <Tooltip label="Replay">
                            <IconButton
                              icon={RotateCcw}
                              size={12}
                              label={`Replay ${el.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelect(el.id);
                                send(el.id, 'replay');
                              }}
                            />
                          </Tooltip>
                          <Tooltip label={soloId === el.id ? 'Exit solo' : 'Solo preview'}>
                            <IconButton
                              icon={soloId === el.id ? Minimize2 : Maximize2}
                              size={12}
                              label={soloId === el.id ? `Exit solo ${el.name}` : `Solo ${el.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelect(el.id);
                                setSoloId((prev) => (prev === el.id ? null : el.id));
                              }}
                            />
                          </Tooltip>
                        </div>
                      </header>
                      <div className={`code-element-stage${interact ? ' is-interactive' : ''}`} style={{ height: stageHeight }}>
                        {mount ? (
                          <iframe ref={(node) => register(el.id, node)} title={`${el.name} preview`} src={mount.frame} />
                        ) : (
                          <div className="code-frozen">
                            <span>{state.status.running ? 'Loading…' : 'Start preview to inspect'}</span>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
                {!visibleElements.length && (
                  <p className="code-muted">
                    {elements.length ? 'No matching elements' : 'Add system.elements in chort.json to preview components separately.'}
                  </p>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
