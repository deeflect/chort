import { memo, useCallback, useRef, type ReactNode } from 'react';
import { ArrowUpRight, Component, Maximize2, Minimize2, RotateCcw } from 'lucide-react';
import type { Board, CodeMethods, SystemElement } from '../../../shared/code.ts';
import { Chip, IconButton, Segmented, Skeleton } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { useFrameSlot } from './frameQueue.ts';
import { OriginPill } from './OriginPill.tsx';
import { UsageBadge } from './SystemUsagePopover.tsx';
import { idleHint, type ProjectState } from './useProject.ts';

type Mount = CodeMethods['code/start']['result']['boards'][number];
export const STATES: { value: string; label: string }[] = [
  { value: 'rest', label: 'Default' },
  { value: 'hover', label: 'Hover' },
  { value: 'focus-visible', label: 'Focus' },
  { value: 'disabled', label: 'Disabled' },
];

export const SystemElementCard = memo(function SystemElementCard({
  file,
  state,
  element,
  mount,
  boards,
  usedBy,
  sharedSource,
  contentHeight = 0,
  selected,
  solo,
  running,
  starting = false,
  ready = false,
  activeState,
  onSelect,
  onJumpBoard,
  onCardState,
  onToggleSolo,
  register,
  send,
  mark,
}: {
  file: string;
  state: ProjectState;
  element: SystemElement;
  mount?: Mount;
  boards: Board[];
  usedBy: string[];
  sharedSource?: boolean;
  contentHeight?: number;
  selected: boolean;
  solo: boolean;
  running: boolean;
  starting?: boolean;
  ready?: boolean;
  activeState: string;
  onSelect: (id: string) => void;
  onJumpBoard: (boardId: string) => void;
  onCardState: (id: string, state: string) => void;
  onToggleSolo: (id: string) => void;
  register: (id: string, mountId: string, el: HTMLIFrameElement | null) => void;
  send: (id: string, type: string, detail?: object) => void;
  mark?: ReactNode; // an agent's outline
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const shouldMount = useFrameSlot(stageRef, !!mount, ready);
  const mountId = mount?.mountId ?? '';
  const iframeRef = useCallback(
    (node: HTMLIFrameElement | null) => {
      if (mountId) register(element.id, mountId, node);
    },
    [register, element.id, mountId],
  );
  const preview = element.module.endsWith('.astro') && boards.find(b => b.id === usedBy[0]);
  // The declared height is a floor: a narrow card wraps its element, so the stage grows to what the frame reports.
  const stageHeight = solo ? Math.max(360, element.height ?? 360) : Math.max(element.height ?? 192, Math.min(1200, contentHeight));
  const loading = !!mount || running || starting;
  return (
    <article
      id={`sys-el-${element.id}`}
      className={`code-element-card${selected ? ' is-selected' : ''}`}
      onPointerDown={() => onSelect(element.id)}
    >
      <header className="code-element-head">
        <div className="code-element-title">
          <Component size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />
          <span>{element.name}</span>
          {element.origin && <OriginPill file={file} item={element} state={state} />}
          {!sharedSource && (!preview || usedBy.length > 1) && <UsageBadge usedBy={usedBy} boards={boards} onJumpBoard={onJumpBoard} />}
        </div>
        {preview ? <Chip title={preview.name} trailing={<ArrowUpRight size={12} strokeWidth={1.5} aria-hidden />} onClick={() => onJumpBoard(preview.id)}>
          {preview.group || preview.name}
        </Chip> : <div className="code-element-controls">
          <Segmented size="small" label={`${element.name} state`} value={activeState} options={STATES} onChange={(next) => {
            onSelect(element.id);
            onCardState(element.id, next);
          }} />
          <Tooltip label="Replay">
            <IconButton
              icon={RotateCcw}
              size={12}
              label={`Replay ${element.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(element.id);
                send(element.id, 'replay');
              }}
            />
          </Tooltip>
          <Tooltip label={solo ? 'Exit solo' : 'Solo preview'}>
            <IconButton
              icon={solo ? Minimize2 : Maximize2}
              size={12}
              label={solo ? `Exit solo ${element.name}` : `Solo ${element.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(element.id);
                onToggleSolo(element.id);
              }}
            />
          </Tooltip>
        </div>}
      </header>
      <div ref={stageRef} className="code-element-stage" style={{ minHeight: stageHeight }}>
        {!ready && loading && <Skeleton fill />}
        {mount ? (
          shouldMount && (
            <iframe
              key={mount.mountId}
              className={ready ? 'skeleton-frame is-ready' : 'skeleton-frame'}
              ref={iframeRef}
              title={`${element.name} preview`}
              src={mount.frame}
            />
          )
        ) : !loading ? (
          <div className="code-frozen">
            <span>{idleHint(state)}</span>
          </div>
        ) : null}
      </div>
      {mark}
    </article>
  );
});
