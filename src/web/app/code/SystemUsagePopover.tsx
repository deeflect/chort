import { useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, Component, Copy, Monitor, PanelTop, Smartphone, Tag } from 'lucide-react';
import type { Board, SystemComponent, SystemElement, SystemItemUsage, SystemUsage } from '../../../shared/code.ts';
import { Chip, Disclosure, IconButton, Row, useCopy } from '../ui/controls.tsx';
import { Menu } from '../ui/Menu.tsx';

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
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const resolved = usedBy
    .map((id) => boards.find((b) => b.id === id))
    .filter((b): b is Board => !!b);

  if (!resolved.length) {
    return <small>0 boards</small>;
  }

  return (
    // The menu is a portal, but its events still bubble here in React: the card under the badge must not take them.
    <div className="code-usage-wrap" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <Chip
        className="code-usage-pill"
        aria-expanded={!!anchor}
        aria-haspopup="menu"
        trailing={<ChevronDown size={12} strokeWidth={1.5} aria-hidden />}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect())}
      >
        {boardCountLabel(resolved.length)}
      </Chip>
      {anchor && (
        <Menu
          anchor={anchor}
          label={`Used on ${boardCountLabel(resolved.length)}`}
          onClose={() => setAnchor(null)}
          items={resolved.map((b) => {
            const width = b.viewports[0]?.width ?? 1280;
            return {
              label: b.name,
              icon: width <= 520 ? Smartphone : Monitor,
              trailing: <small>{width}</small>,
              onSelect: () => onJumpBoard(b.id),
            };
          })}
        />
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
        return (
          <Row key={b.id} size="small" className="code-usage-row" icon={width <= 520 ? Smartphone : Monitor} label={b.name} onClick={() => onJumpBoard(b.id)}
            trailing={<>{width}<ArrowUpRight size={12} strokeWidth={1.5} aria-hidden /></>} />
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
      <span className="code-sys-src" title={systemItem.item.source ?? systemItem.item.module}>
        {systemItem.item.source ?? systemItem.item.module}
      </span>
      <div className="code-sys-meta-row">
        <span className="code-tier-pill">
          {systemItem.kind === 'component' ? 'Component' : 'Element'}
        </span>
        {usedBy.length > 0
          ? <Disclosure chevron="end" open={showUsedList} onToggle={() => setShowUsedList((v) => !v)} label={`Used on ${boardCountLabel(usedBy.length)}`} />
          : <small>Used on 0 boards</small>}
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
                <Chip key={cid} icon={Tag} onClick={() => onOpenSystemItem?.(cid, target.kind)}>{target.name}</Chip>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

export function systemSources(elements: SystemElement[], components: SystemComponent[], usage: SystemUsage | undefined, families: ReadonlyMap<string, { examples: { source: string }[] }>) {
  const map = new Map<string, ActiveSystemItem>();
  for (const item of [...components, ...elements]) {
    const found = families.get(item.id);
    const kind = components.includes(item) ? 'component' : 'element';
    const entry: ActiveSystemItem = { item, kind, usage: usage?.items[item.id] };
    // A field and its containing page can share a file. Only register the field's own anchors.
    if (found) {
      for (const e of found.examples) map.set(e.source, entry);
    } else if (item.source && !map.has(item.source)) map.set(item.source, entry);
  }
  return map;
}

export function systemItem(id: string, elements: SystemElement[], components: SystemComponent[], usage?: SystemUsage): ActiveSystemItem | null {
  const el = elements.find((e) => e.id === id);
  if (el) return { item: el, kind: 'element', usage: usage?.items[id] };
  const cmp = components.find((c) => c.id === id);
  return cmp ? { item: cmp, kind: 'component', usage: usage?.items[id] } : null;
}
