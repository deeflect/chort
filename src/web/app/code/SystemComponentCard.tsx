import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Columns2, Maximize2, Minimize2, Monitor, PanelTop, RotateCcw, Smartphone } from 'lucide-react';
import type { Board, CodeMethods, SystemComponent } from '../../../shared/code.ts';
import { IconButton, Segmented, Skeleton } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { useFrameSlot } from './frameQueue.ts';
import { OriginPill } from './OriginPill.tsx';
import { STATES } from './SystemElementCard.tsx';
import { UsageBadge } from './SystemUsagePopover.tsx';
import { idleHint, type ProjectState } from './useProject.ts';

type Mount = CodeMethods['code/start']['result']['boards'][number];

function humanState(key: string) {
  return key.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

function ScaledPane({
  width,
  height,
  title,
  src,
  ready,
  register,
  label,
  idle,
}: {
  width: number;
  height: number;
  title: string;
  src?: string;
  ready: boolean;
  register: (el: HTMLIFrameElement | null) => void;
  label?: string;
  idle: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(width);
  const shouldMount = useFrameSlot(hostRef, !!src, ready);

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
        <div className="code-cmp-pane-head">
          {isMobile ? <Smartphone size={12} strokeWidth={1.5} aria-hidden /> : <Monitor size={12} strokeWidth={1.5} aria-hidden />}
          <span>{label}</span>
        </div>
      )}
      <div
        className="code-cmp-viewport"
        style={{ width: scaledW, height: scaledH }}
      >
        {src ? (
          <>
            {!ready && <Skeleton fill />}
            {shouldMount && (
              <iframe
                key={src}
                className={ready ? 'skeleton-frame is-ready' : 'skeleton-frame'}
                ref={register}
                title={title}
                src={src}
                style={{ width, height, transform: scale < 1 ? `scale(${scale})` : undefined }}
              />
            )}
          </>
        ) : (
          <div className="code-frozen">
            <span>{idle}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export const SystemComponentCard = memo(function SystemComponentCard({
  file,
  state,
  component,
  mount,
  boards,
  usedBy,
  selected,
  solo,
  running,
  starting = false,
  readyMounts,
  globalState,
  onSelect,
  onJumpBoard,
  onToggleSolo,
  register,
  send,
  mark,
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
  starting?: boolean;
  readyMounts?: ReadonlySet<string>;
  globalState: string;
  onSelect: (id: string) => void;
  onJumpBoard: (boardId: string) => void;
  onToggleSolo: (id: string) => void;
  register: (id: string, mountId: string, el: HTMLIFrameElement | null) => void;
  send: (id: string, type: string, detail?: object) => void;
  mark?: ReactNode; // an agent's outline
}) {
  const widths = component.widths?.length ? component.widths : [1280, 390];
  const canSplit = widths.length >= 2;
  const [viewMode, setViewMode] = useState<number | 'split'>(widths[0]);
  const [activeState, setActiveState] = useState<string>('default');
  useEffect(() => {
    setActiveState('default');
  }, [globalState]);

  const customStates = Object.keys(component.states ?? {}).filter((key) => key !== 'default');
  const hasCustomStates = Object.keys(component.states ?? {}).length > 0;
  const stageHeight = solo ? Math.max(420, component.height ?? 360) : (component.height ?? 200);

  const selectState = (key: string) => {
    onSelect(component.id);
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

  const mountId = mount?.mountId ?? '';
  const splitMountId = mount ? `${mount.mountId}-split` : '';
  const splitFrame = mount
    ? '/code-frame?' + new URLSearchParams({ file, url: mount.url, mountId: splitMountId })
    : undefined;
  const primaryRef = useCallback(
    (el: HTMLIFrameElement | null) => { if (mountId) register(component.id, mountId, el); },
    [register, component.id, mountId],
  );
  const splitRef = useCallback(
    (el: HTMLIFrameElement | null) => { if (splitMountId) register(component.id, splitMountId, el); },
    [register, component.id, splitMountId],
  );
  const primaryReady = !!mount && !!readyMounts?.has(mount.mountId);
  const splitReady = !!splitMountId && !!readyMounts?.has(splitMountId);
  const loading = running || starting;

  const effectiveBaseState = activeState === 'default' ? globalState : activeState;

  return (
    <article
      id={`sys-cmp-${component.id}`}
      className={`code-component-card${selected ? ' is-selected' : ''}`}
      onPointerDown={() => onSelect(component.id)}
    >
      <header className="code-element-head">
        <div className="code-element-title">
          <PanelTop size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />
          <span>{component.name}</span>
          {component.origin && <OriginPill file={file} item={component} state={state} />}
          <UsageBadge usedBy={usedBy} boards={boards} onJumpBoard={onJumpBoard} />
        </div>
        <div className="code-element-controls is-component-controls">
          <Segmented
            size="small"
            iconLabels
            label={`${component.name} width`}
            value={String(viewMode)}
            onChange={(next) => {
              onSelect(component.id);
              setViewMode(next === 'split' ? next : Number(next));
            }}
            options={[
              ...widths.map((w) => ({ value: String(w), label: String(w), icon: w <= 520 ? Smartphone : Monitor })),
              ...(canSplit ? [{ value: 'split', label: 'Split', icon: Columns2 }] : []),
            ]}
          />
          <Segmented
            size="small"
            label={`${component.name} state`}
            value={hasCustomStates ? activeState : effectiveBaseState}
            onChange={selectState}
            options={hasCustomStates ? [{ value: 'default', label: 'Default' }, ...customStates.map((key) => ({ value: key, label: humanState(key) }))] : STATES}
          />
          <Tooltip label="Replay">
            <IconButton
              icon={RotateCcw}
              size={12}
              label={`Replay ${component.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(component.id);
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
                onSelect(component.id);
                onToggleSolo(component.id);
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
                idle={idleHint(state)}
                width={widths[0]}
                height={stageHeight}
                title={`${component.name} (${widths[0]}px)`}
                src={mount.frame}
                ready={primaryReady}
                register={primaryRef}
                label={String(widths[0])}
              />
              <ScaledPane
                idle={idleHint(state)}
                width={widths[1]}
                height={stageHeight}
                title={`${component.name} (${widths[1]}px)`}
                src={splitFrame}
                ready={splitReady}
                register={splitRef}
                label={String(widths[1])}
              />
            </>
          ) : (
            <ScaledPane
              idle={idleHint(state)}
              width={viewMode}
              height={stageHeight}
              title={`${component.name} (${viewMode}px)`}
              src={mount.frame}
              ready={primaryReady}
              register={primaryRef}
            />
          )
        ) : loading ? (
          <Skeleton className="skeleton-tile" style={{ minHeight: stageHeight, width: '100%' }} />
        ) : (
          <div className="code-frozen" style={{ minHeight: stageHeight }}>
            <span>{idleHint(state)}</span>
          </div>
        )}
      </div>
      {mark}
    </article>
  );
});
