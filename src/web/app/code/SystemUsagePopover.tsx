import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, Component, Copy, Monitor, PanelTop, Smartphone, Tag } from 'lucide-react';
import type { Board, SystemComponent, SystemElement, SystemItemUsage } from '../../../shared/code.ts';
import { IconButton, PlainButton, useCopy } from '../ui/controls.tsx';

export type ActiveSystemItem = {
  item: SystemElement | SystemComponent;
  kind: 'element' | 'component';
  usage?: SystemItemUsage;
};

export function boardCountLabel(n: number) {
  return n === 1 ? '1 board' : `${n} boards`;
}

export function UsageBadge({
  usedBy,
  boards,
  onJumpBoard,
}: {
  usedBy: string[];
  boards: Board[];
  onJumpBoard: (boardId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const resolved = usedBy
    .map((id) => boards.find((b) => b.id === id))
    .filter((b): b is Board => !!b);

  if (!resolved.length) {
    return <span className="code-usage-pill is-zero mono">0 boards</span>;
  }

  return (
    <div className="code-usage-wrap" ref={wrapRef} onPointerDown={(e) => e.stopPropagation()}>
      <PlainButton
        className={`code-usage-pill interactive mono${open ? ' is-open' : ''}`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <span>{boardCountLabel(resolved.length)}</span>
        <ChevronDown size={11} strokeWidth={1.75} aria-hidden />
      </PlainButton>
      {open && (
        <div className="code-usage-pop" role="menu" aria-label={`Used on ${boardCountLabel(resolved.length)}`}>
          <div className="code-usage-pop-head">Used on {boardCountLabel(resolved.length)}</div>
          {resolved.map((b) => {
            const width = b.viewports[0]?.width ?? 1280;
            const Icon = width <= 520 ? Smartphone : Monitor;
            return (
              <PlainButton
                key={b.id}
                role="menuitem"
                className="code-usage-row interactive"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                  onJumpBoard(b.id);
                }}
              >
                <Icon size={13} strokeWidth={1.5} className="ins-icon" aria-hidden />
                <span className="code-usage-name">{b.name}</span>
                <span className="code-usage-width mono">{width}</span>
                <ArrowUpRight size={12} strokeWidth={1.5} className="code-usage-arrow" aria-hidden />
              </PlainButton>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function UsageList({
  usedBy,
  boards,
  onJumpBoard,
}: {
  usedBy: string[];
  boards: Board[];
  onJumpBoard: (boardId: string) => void;
}) {
  const resolved = usedBy
    .map((id) => boards.find((b) => b.id === id))
    .filter((b): b is Board => !!b);

  if (!resolved.length) return null;

  return (
    <div className="code-usage-list">
      {resolved.map((b) => {
        const width = b.viewports[0]?.width ?? 1280;
        const Icon = width <= 520 ? Smartphone : Monitor;
        return (
          <PlainButton key={b.id} className="code-usage-row interactive" onClick={() => onJumpBoard(b.id)}>
            <Icon size={13} strokeWidth={1.5} className="ins-icon" aria-hidden />
            <span className="code-usage-name">{b.name}</span>
            <span className="code-usage-width mono">{width}</span>
            <ArrowUpRight size={12} strokeWidth={1.5} className="code-usage-arrow" aria-hidden />
          </PlainButton>
        );
      })}
    </div>
  );
}

export function SystemIdentitySection({
  systemItem,
  boards,
  elements,
  components,
  onJumpBoard,
  onOpenSystemItem,
}: {
  systemItem: ActiveSystemItem;
  boards: Board[];
  elements: SystemElement[];
  components: SystemComponent[];
  onJumpBoard?: (boardId: string) => void;
  onOpenSystemItem?: (id: string, kind: 'element' | 'component') => void;
}) {
  const [showUsedList, setShowUsedList] = useState(true);
  const [copied, copy] = useCopy();
  const usedBy = systemItem.usage?.usedBy ?? [];
  const composes = systemItem.usage?.composes ?? [];
  const resolveName = (id: string) => {
    const el = elements.find((e) => e.id === id);
    if (el) return { name: el.name, kind: 'element' as const };
    const cmp = components.find((c) => c.id === id);
    if (cmp) return { name: cmp.name, kind: 'component' as const };
    return null;
  };
  return (
    <section className="code-id-head code-sys-identity">
      <div className="code-id-title">
        {systemItem.kind === 'component'
          ? <PanelTop size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />
          : <Component size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />}
        <h2>{systemItem.item.name}</h2>
        <IconButton
          icon={copied ? Check : Copy}
          size={12}
          label="Copy source path"
          onClick={() => copy(systemItem.item.source ?? systemItem.item.module)}
        />
      </div>
      <span className="code-sys-src mono" title={systemItem.item.source ?? systemItem.item.module}>
        {systemItem.item.source ?? systemItem.item.module}
      </span>
      <div className="code-sys-meta-row">
        <span className="code-tier-pill">
          {systemItem.kind === 'component' ? 'Component' : 'Element'}
        </span>
        <PlainButton
          className="code-used-toggle interactive"
          aria-expanded={showUsedList}
          onClick={() => setShowUsedList((v) => !v)}
        >
          <span>Used on {boardCountLabel(usedBy.length)}</span>
          {usedBy.length > 0 && <ChevronDown size={11} strokeWidth={1.75} aria-hidden />}
        </PlainButton>
      </div>
      {showUsedList && onJumpBoard && usedBy.length > 0 && (
        <UsageList usedBy={usedBy} boards={boards} onJumpBoard={onJumpBoard} />
      )}
      {composes.length > 0 && (
        <div className="code-built-from">
          <span className="code-meta-key">Built from</span>
          <div className="code-built-chips">
            {composes.map((cid) => {
              const target = resolveName(cid);
              if (!target) return null;
              return (
                <PlainButton
                  key={cid}
                  className="code-built-chip interactive"
                  onClick={() => onOpenSystemItem?.(cid, target.kind)}
                >
                  <Tag size={11} strokeWidth={1.5} aria-hidden />
                  <span>{target.name}</span>
                </PlainButton>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

export function SystemOriginCard({
  pickedSystem,
  onOpenSystemItem,
}: {
  pickedSystem: ActiveSystemItem;
  onOpenSystemItem?: (id: string, kind: 'element' | 'component') => void;
}) {
  return (
    <div className="code-origin-card">
      <div className="code-origin-top">
        <PanelTop size={13} strokeWidth={1.5} className="ins-icon" aria-hidden />
        <div>
          <strong>{pickedSystem.kind === 'component' ? 'System component' : 'System element'}</strong>
          <span>Shared across {boardCountLabel(pickedSystem.usage?.usedBy.length ?? 0)}</span>
        </div>
      </div>
      {onOpenSystemItem && (
        <PlainButton
          className="code-origin-btn interactive"
          onClick={() => onOpenSystemItem(pickedSystem.item.id, pickedSystem.kind)}
        >
          <span>Open in System</span>
          <ArrowUpRight size={12} strokeWidth={1.75} aria-hidden />
        </PlainButton>
      )}
    </div>
  );
}
