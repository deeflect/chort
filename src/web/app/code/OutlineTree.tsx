import { boardLabel } from '../logic.ts';
import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Component, Frame, MousePointerClick, Shapes, Square, Type } from 'lucide-react';
import type { ActiveSystemItem } from './SystemUsagePopover.tsx';
import type { Board, OutlineNode } from '../../../shared/code.ts';
import { PlainButton } from '../ui/controls.tsx';
import { LiveGlyph } from '../ui/glyph/Glyph.tsx';
import { sameAnchor, sourceLabel, viewports, type Pick } from './model.ts';
import type { CodeWork } from './presence.ts';

export type OutlineItem = {
  key: string;
  node: OutlineNode;
  label: string;
  isComponent: boolean;
  children: OutlineItem[];
};

const sourceFile = (source: string) => source.split(':')[0] ?? source;
const componentName = (source: string) => (sourceFile(source).split('/').at(-1) ?? source).replace(/\.(?:[jt]sx?|astro)$/, '');
const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'label', 'dt', 'dd', 'time', 'strong', 'em']);
const CONTROL_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea']);

export function buildOutlineTree(nodes: OutlineNode[], systemBySource?: Map<string, ActiveSystemItem>): OutlineItem[] {
  const roots: OutlineItem[] = [];
  const stack: OutlineItem[] = [];
  for (const node of nodes) {
    while (stack.length && stack[stack.length - 1].node.depth >= node.depth) stack.pop();
    const parent = stack[stack.length - 1];
    const file = sourceFile(node.source);
    const parentFile = parent ? sourceFile(parent.node.source) : '';
    const exact = systemBySource?.get(node.source)?.item.name;
    const sysName = exact ?? systemBySource?.get(file)?.item.name;
    const isComponent = !!parent && file !== parentFile && (!/\.board\.[jt]sx?$/.test(file) || !!sysName);
    const rawLabel = node.label && node.label !== node.tag ? node.label : '';
    const instance = node.sample?.kind === 'button' ? node.sample.label || node.sample.variant : '';
    const label = exact ? (instance ? [exact, instance].join(' · ') : exact)
      : isComponent ? sysName ?? componentName(node.source) : rawLabel || node.tag;
    const item: OutlineItem = {
      key: `${node.source}#${node.instanceHint}`,
      node,
      label,
      isComponent,
      children: [],
    };
    if (parent) parent.children.push(item);
    else roots.push(item);
    stack.push(item);
  }
  return roots;
}

function findAncestorKeys(items: OutlineItem[], pick: Pick): string[] | null {
  for (const item of items) {
    if (sameAnchor(pick, item.node)) return [item.key];
    const child = findAncestorKeys(item.children, pick);
    if (child) return [item.key, ...child];
  }
  return null;
}

function nodeIcon(item: OutlineItem) {
  if (item.isComponent) return Component;
  if (item.node.tag === 'svg') return Shapes;
  if (CONTROL_TAGS.has(item.node.tag)) return MousePointerClick;
  if (TEXT_TAGS.has(item.node.tag) || (item.node.tag === 'span' && item.label !== 'span')) return Type;
  return Square;
}

export function OutlineTree({
  work = {},
  note,
  resolutions,
  project,
  boards,
  active,
  outlines,
  pick,
  select,
  systemBySource,
}: {
  work?: CodeWork['on'];
  note: string; // stands in for a board's layers until they are read
  resolutions: Record<string, string>;
  project?: string;
  boards: Board[];
  active: string;
  outlines: Record<string, OutlineNode[]>;
  pick: Pick | null;
  select: (id: string, n?: OutlineNode) => void;
  systemBySource: Map<string, ActiveSystemItem>;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const trees = useMemo(
    () => new Map(boards.map((b) => [b.id, buildOutlineTree(outlines[b.id] ?? [], systemBySource)])),
    [boards, outlines, systemBySource],
  );

  useEffect(() => {
    if (!pick) return;
    const roots = trees.get(pick.boardId);
    if (!roots) return;
    const path = findAncestorKeys(roots, pick);
    if (!path?.length) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      next.delete('closed:' + pick.boardId);
      for (const key of path.slice(0, -1)) next.add(key);
      return next.size === prev.size && [...next].every((k) => prev.has(k)) ? prev : next;
    });
  }, [pick?.boardId, pick?.source, pick?.instanceHint, trees]);

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const toggleBoard = (id: string) => {
    if (id !== active) select(id);
    else toggle('closed:' + id);
  };

  // One row takes Tab: the picked layer while its parents are open, else the active board. Arrows move between the rest.
  const path = pick && pick.boardId === active && !expanded.has('closed:' + active) ? findAncestorKeys(trees.get(active) ?? [], pick) : null;
  const stop = path?.slice(0, -1).every((k) => expanded.has(k)) ? path.at(-1) : undefined;
  const boardStop = boards.some((b) => b.id === active) ? active : boards[0]?.id;

  const onKey = (e: React.KeyboardEvent<HTMLElement>, open: boolean | undefined, toggleRow: () => void) => {
    if (e.target !== e.currentTarget) return;
    const rows = [...e.currentTarget.closest('[role="tree"]')!.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    const at = rows.indexOf(e.currentTarget);
    const level = (row: HTMLElement) => Number(row.getAttribute('aria-level'));
    if (e.key === 'ArrowDown') rows[at + 1]?.focus();
    else if (e.key === 'ArrowUp') rows[at - 1]?.focus();
    else if (e.key === 'Home') rows[0].focus();
    else if (e.key === 'End') rows.at(-1)!.focus();
    else if (e.key === 'ArrowRight') { if (open === false) toggleRow(); else if (open) rows[at + 1]?.focus(); }
    else if (e.key === 'ArrowLeft') { if (open) toggleRow(); else rows.slice(0, at).reverse().find((row) => level(row) < level(rows[at]))?.focus(); }
    else if (e.key === 'Enter' || e.key === ' ') e.currentTarget.click();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const renderItems = (boardId: string, items: OutlineItem[], depth: number): React.ReactNode =>
    items.map((item) => {
      const hasKids = item.children.length > 0;
      // Expand non-component structural wrappers at top depth; keep component internals collapsed until opened.
      const isOpen = hasKids && (expanded.has(item.key) || (!item.isComponent && depth < 1));
      const selected = !!pick && pick.boardId === boardId && sameAnchor(pick, item.node);
      const Icon = nodeIcon(item);
      return (
        <div key={item.key}>
          <div
            className={`code-layer interactive${selected ? ' is-selected' : ''}${item.isComponent ? ' is-component' : ''}`}
            style={{ paddingLeft: `calc(var(--spacing-2) + ${depth} * var(--spacing-4))` }}
            title={sourceLabel(item.node.source)}
            role="treeitem"
            aria-level={depth + 1}
            aria-selected={selected}
            aria-expanded={hasKids ? isOpen : undefined}
            tabIndex={item.key === stop ? 0 : -1}
            onKeyDown={(e) => onKey(e, hasKids ? isOpen : undefined, () => toggle(item.key))}
            onClick={() => select(boardId, item.node)}
          >
            <PlainButton
              className="code-layer-chevron"
              aria-label={hasKids ? (isOpen ? 'Collapse' : 'Expand') : undefined}
              disabled={!hasKids}
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                if (hasKids) toggle(item.key);
              }}
            >
              {hasKids && (isOpen ? <ChevronDown size={12} strokeWidth={2} /> : <ChevronRight size={12} strokeWidth={2} />)}
            </PlainButton>
            <Icon size={14} strokeWidth={1.5} className="code-layer-icon" aria-hidden />
            <span className="code-layer-label">{item.label}</span>
            {item.isComponent && hasKids && <span className="code-layer-count">{item.children.length}</span>}
          </div>
          {isOpen && renderItems(boardId, item.children, depth + 1)}
        </div>
      );
    });

  return (
    <div className="code-tree" role="tree" aria-label="Outline">
      {boards.map((b) => {
        const roots = trees.get(b.id) ?? [];
        const open = b.id === active && !expanded.has('closed:' + b.id);
        const views = viewports(b), widthLabel = (views.find((v) => v.label === resolutions[b.id]) ?? views[0])?.width;
        return (
          <div key={b.id} className="code-tree-board">
            <div
              className={`code-layer is-artboard interactive${b.id === active && !pick ? ' is-selected' : ''}`}
              style={{ paddingLeft: 'var(--spacing-2)' }}
              role="treeitem"
              aria-level={1}
              aria-selected={b.id === active && !pick}
              aria-expanded={roots.length ? open : undefined}
              tabIndex={!stop && b.id === boardStop ? 0 : -1}
              onKeyDown={(e) => onKey(e, roots.length ? open : undefined, () => toggleBoard(b.id))}
              onClick={() => select(b.id)}
            >
              <PlainButton
                className="code-layer-chevron"
                aria-label={open ? 'Collapse board' : 'Expand board'}
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleBoard(b.id);
                }}
              >
                {roots.length > 0 && (open ? <ChevronDown size={12} strokeWidth={2} /> : <ChevronRight size={12} strokeWidth={2} />)}
              </PlainButton>
              <Frame size={14} strokeWidth={1.5} className="code-layer-icon" aria-hidden />
              <span className="code-layer-label" title={b.name}>{boardLabel(b.name, project)}</span>
              <LiveGlyph state={work[b.id]} fallback={widthLabel && <span className="code-layer-count">{widthLabel}</span>} />
            </div>
            {open && roots.length > 0 && renderItems(b.id, roots, 1)}
            {open && !roots.length && (
              <p className="code-muted">{note}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}
