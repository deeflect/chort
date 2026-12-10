import { Component, Maximize2, Minimize2, RotateCcw } from 'lucide-react';
import type { Board, CodeMethods, SystemElement } from '../../../shared/code.ts';
import { IconButton, PlainButton } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { OriginPill } from './OriginPill.tsx';
import { UsageBadge } from './SystemUsagePopover.tsx';
import type { ProjectState } from './useProject.ts';

type Mount = CodeMethods['code/start']['result']['boards'][number];
const STATES = [
  { value: 'rest', label: 'Default' },
  { value: 'hover', label: 'Hover' },
  { value: 'focus-visible', label: 'Focus' },
  { value: 'disabled', label: 'Disabled' },
] as const;

export function SystemElementCard({
  file,
  state,
  element,
  mount,
  boards,
  usedBy,
  selected,
  solo,
  running,
  interact,
  activeState,
  onSelect,
  onJumpBoard,
  onCardState,
  onToggleSolo,
  register,
  send,
}: {
  file: string;
  state: ProjectState;
  element: SystemElement;
  mount?: Mount;
  boards: Board[];
  usedBy: string[];
  selected: boolean;
  solo: boolean;
  running: boolean;
  interact: boolean;
  activeState: string;
  onSelect: () => void;
  onJumpBoard: (boardId: string) => void;
  onCardState: (state: string) => void;
  onToggleSolo: () => void;
  register: (id: string, mountId: string, el: HTMLIFrameElement | null) => void;
  send: (id: string, type: string, detail?: object) => void;
}) {
  const stageHeight = solo ? Math.max(360, element.height ?? 360) : (element.height ?? 192);
  return (
    <article
      id={`sys-el-${element.id}`}
      className={`code-element-card${selected ? ' is-selected' : ''}`}
      onPointerDown={onSelect}
    >
      <header className="code-element-head">
        <div className="code-element-title">
          <Component size={13} strokeWidth={1.5} className="ins-icon" aria-hidden />
          <span>{element.name}</span>
          {element.origin && <OriginPill file={file} item={element} kind="element" state={state} />}
          <UsageBadge usedBy={usedBy} boards={boards} onJumpBoard={onJumpBoard} />
        </div>
        <div className="code-element-controls">
          <div className="code-state-strip" role="group" aria-label={`${element.name} state`}>
            {STATES.map((s) => (
              <PlainButton
                key={s.value}
                className={`code-state-btn interactive${activeState === s.value ? ' is-active' : ''}`}
                aria-pressed={activeState === s.value}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect();
                  onCardState(s.value);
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
              label={`Replay ${element.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelect();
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
                onSelect();
                onToggleSolo();
              }}
            />
          </Tooltip>
        </div>
      </header>
      <div className={`code-element-stage${interact ? ' is-interactive' : ''}`} style={{ minHeight: stageHeight }}>
        {mount ? (
          <iframe ref={(node) => register(element.id, mount.mountId, node)} title={`${element.name} preview`} src={mount.frame} />
        ) : (
          <div className="code-frozen">
            <span>{running ? 'Loading…' : 'Start preview to inspect'}</span>
          </div>
        )}
      </div>
    </article>
  );
}
