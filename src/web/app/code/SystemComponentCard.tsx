import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Columns2, Maximize2, Minimize2, Monitor, PanelTop, RotateCcw, Smartphone } from 'lucide-react';
import type { Board, CodeMethods, SystemComponent } from '../../../shared/code.ts';
import { IconButton, PlainButton } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { OriginPill } from './OriginPill.tsx';
import { UsageBadge } from './SystemUsagePopover.tsx';
import type { ProjectState } from './useProject.ts';

type Mount = CodeMethods['code/start']['result']['boards'][number];
const BASE_STATES = [
  { value: 'rest', label: 'Default' },
  { value: 'hover', label: 'Hover' },
  { value: 'focus-visible', label: 'Focus' },
  { value: 'disabled', label: 'Disabled' },
] as const;

function humanState(key: string) {
  return key.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

function ScaledPane({
  width,
  height,
  title,
  src,
  interact,
  register,
  label,
}: {
  width: number;
  height: number;
  title: string;
  src?: string;
  interact: boolean;
  register: (el: HTMLIFrameElement | null) => void;
  label?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(width);

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) setAvail(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scale = Math.min(1, avail / width);
  const scaledW = Math.round(width * scale);
  const scaledH = Math.round(height * scale);
  const isMobile = width <= 520;

  return (
    <div className={`code-cmp-pane${isMobile ? ' is-mobile' : ''}`} ref={hostRef}>
      {label && (
        <div className="code-cmp-pane-head mono">
          {isMobile ? <Smartphone size={11} strokeWidth={1.5} aria-hidden /> : <Monitor size={11} strokeWidth={1.5} aria-hidden />}
          <span>{label}</span>
        </div>
      )}
      <div
        className={`code-cmp-viewport${interact ? ' is-interactive' : ''}`}
        style={{ width: scaledW, height: scaledH }}
      >
        {src ? (
          <iframe
            ref={register}
            title={title}
            src={src}
            style={{ width, height, transform: scale < 1 ? `scale(${scale})` : undefined }}
          />
        ) : (
          <div className="code-frozen">
            <span>Start preview to inspect</span>
          </div>
        )}
      </div>
    </div>
  );
}

export function SystemComponentCard({
  file,
  state,
  component,
  mount,
  boards,
  usedBy,
  selected,
  solo,
  running,
  interact,
  globalState,
  onSelect,
  onJumpBoard,
  onToggleSolo,
  register,
  send,
}: {
  file: string;
  state: ProjectState;
  component: SystemComponent;
  mount?: Mount;
  boards: Board[];
  usedBy: string[];
  selected: boolean;
  solo: boolean;
  running: boolean;
  interact: boolean;
  globalState: string;
  onSelect: () => void;
  onJumpBoard: (boardId: string) => void;
  onToggleSolo: () => void;
  register: (id: string, mountId: string, el: HTMLIFrameElement | null) => void;
  send: (id: string, type: string, detail?: object) => void;
}) {
  const widths = component.widths?.length ? component.widths : [1280, 390];
  const canSplit = widths.length >= 2;
  const [viewMode, setViewMode] = useState<number | 'split'>(widths[0]);
  const [activeState, setActiveState] = useState<string>('default');
  useEffect(() => {
    setActiveState('default');
  }, [globalState]);

  const customStates = Object.entries(component.states ?? {});
  const hasCustomStates = customStates.length > 0;
  const stageHeight = solo ? Math.max(420, component.height ?? 360) : (component.height ?? 200);

  const selectState = (key: string) => {
    onSelect();
    if (hasCustomStates) {
      setActiveState(key);
      if (key === 'default') send(component.id, 'replay');
      else {
        const steps = component.states?.[key];
        if (steps) send(component.id, 'steps', { steps });
      }
    } else {
      setActiveState(key);
      send(component.id, 'state', { state: key, scope: 'stage' });
    }
  };

  const splitMountId = mount ? `${mount.mountId}-split` : '';
  const splitFrame = mount
    ? '/code-frame?' + new URLSearchParams({ file, url: mount.url, mountId: splitMountId })
    : undefined;

  const effectiveBaseState = activeState === 'default' ? globalState : activeState;

  return (
    <article
      id={`sys-cmp-${component.id}`}
      className={`code-component-card${selected ? ' is-selected' : ''}`}
      onPointerDown={onSelect}
    >
      <header className="code-element-head">
        <div className="code-element-title">
          <PanelTop size={13} strokeWidth={1.5} className="ins-icon" aria-hidden />
          <span>{component.name}</span>
          {component.origin && <OriginPill file={file} item={component} kind="component" state={state} />}
          <UsageBadge usedBy={usedBy} boards={boards} onJumpBoard={onJumpBoard} />
        </div>
        <div className="code-element-controls is-component-controls">
          <div className="code-state-strip" role="group" aria-label={`${component.name} width`}>
            {widths.map((w) => {
              const Icon = w <= 520 ? Smartphone : Monitor;
              const active = viewMode === w;
              return (
                <PlainButton
                  key={w}
                  className={`code-state-btn code-width-btn mono interactive${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect();
                    setViewMode(w);
                  }}
                >
                  <Icon size={11} strokeWidth={1.5} aria-hidden />
                  <span>{w}</span>
                </PlainButton>
              );
            })}
            {canSplit && (
              <PlainButton
                className={`code-state-btn code-width-btn interactive${viewMode === 'split' ? ' is-active' : ''}`}
                aria-pressed={viewMode === 'split'}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect();
                  setViewMode('split');
                }}
              >
                <Columns2 size={11} strokeWidth={1.5} aria-hidden />
                <span>Split</span>
              </PlainButton>
            )}
          </div>
          <div className="code-state-strip" role="group" aria-label={`${component.name} state`}>
            {hasCustomStates ? (
              <>
                <PlainButton
                  className={`code-state-btn interactive${activeState === 'default' ? ' is-active' : ''}`}
                  aria-pressed={activeState === 'default'}
                  onClick={(e) => {
                    e.stopPropagation();
                    selectState('default');
                  }}
                >
                  Default
                </PlainButton>
                {customStates.map(([key]) => (
                  <PlainButton
                    key={key}
                    className={`code-state-btn interactive${activeState === key ? ' is-active' : ''}`}
                    aria-pressed={activeState === key}
                    onClick={(e) => {
                      e.stopPropagation();
                      selectState(key);
                    }}
                  >
                    {humanState(key)}
                  </PlainButton>
                ))}
              </>
            ) : (
              BASE_STATES.map((s) => (
                <PlainButton
                  key={s.value}
                  className={`code-state-btn interactive${effectiveBaseState === s.value ? ' is-active' : ''}`}
                  aria-pressed={effectiveBaseState === s.value}
                  onClick={(e) => {
                    e.stopPropagation();
                    selectState(s.value);
                  }}
                >
                  {s.label}
                </PlainButton>
              ))
            )}
          </div>
          <Tooltip label="Replay">
            <IconButton
              icon={RotateCcw}
              size={12}
              label={`Replay ${component.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelect();
                setActiveState('default');
                send(component.id, 'replay');
              }}
            />
          </Tooltip>
          <Tooltip label={solo ? 'Exit solo' : 'Solo preview'}>
            <IconButton
              icon={solo ? Minimize2 : Maximize2}
              size={12}
              label={solo ? `Exit solo ${component.name}` : `Solo ${component.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelect();
                onToggleSolo();
              }}
            />
          </Tooltip>
        </div>
      </header>
      <div className={`code-component-stage${viewMode === 'split' ? ' is-split' : ''}`}>
        {mount ? (
          viewMode === 'split' ? (
            <>
              <ScaledPane
                width={widths[0]}
                height={stageHeight}
                title={`${component.name} (${widths[0]}px)`}
                src={mount.frame}
                interact={interact}
                register={(el) => register(component.id, mount.mountId, el)}
                label={String(widths[0])}
              />
              <ScaledPane
                width={widths[1]}
                height={stageHeight}
                title={`${component.name} (${widths[1]}px)`}
                src={splitFrame}
                interact={interact}
                register={(el) => register(component.id, splitMountId, el)}
                label={String(widths[1])}
              />
            </>
          ) : (
            <ScaledPane
              width={viewMode}
              height={stageHeight}
              title={`${component.name} (${viewMode}px)`}
              src={mount.frame}
              interact={interact}
              register={(el) => register(component.id, mount.mountId, el)}
            />
          )
        ) : (
          <div className="code-frozen" style={{ minHeight: stageHeight }}>
            <span>{running ? 'Loading…' : 'Start preview to inspect'}</span>
          </div>
        )}
      </div>
    </article>
  );
}
