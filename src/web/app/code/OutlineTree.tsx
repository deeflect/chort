import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Component, Frame, MousePointerClick, Shapes, Square, Type } from 'lucide-react';
import type { Board, OutlineNode, SystemComponent, SystemElement } from '../../../shared/code.ts';
import { PlainButton } from '../ui/controls.tsx';
import { sameAnchor, sourceLabel, type Pick } from './model.ts';

export type OutlineItem = {
  key: string;
  node: OutlineNode;
  label: string;
  isComponent: boolean;
  children: OutlineItem[];
};

const sourceFile = (source: string) => source.split(':')[0] ?? source;
const componentName = (source: string) => (sourceFile(source).split('/').at(-1) ?? source).replace(/\.[jt]sx?$/, '');
const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'label', 'dt', 'dd', 'time', 'strong', 'em']);
const CONTROL_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea']);

export function buildOutlineTree(nodes: OutlineNode[], systemByFile?: Map<string, string>): OutlineItem[] {
  const roots: OutlineItem[] = [];
  const stack: OutlineItem[] = [];
  for (const node of nodes) {
    while (stack.length && stack[stack.length - 1].node.depth >= node.depth) stack.pop();
    const parent = stack[stack.length - 1];
    const file = sourceFile(node.source);
    const parentFile = parent ? sourceFile(parent.node.source) : '';
    const sysName = systemByFile?.get(file);
    const isComponent = !!parent && file !== parentFile && (!/\.board\.[jt]sx?$/.test(file) || !!sysName);
    const rawLabel = node.label && node.label !== node.tag ? node.label : '';
    const label = isComponent
      ? (sysName ?? componentName(node.source))
      : rawLabel || (TEXT_TAGS.has(node.tag) ? node.tag : node.tag);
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
  boards,
  active,
  outlines,
  pick,
  select,
  elements = [],
  components = [],
}: {
  boards: Board[];
  active: string;
  outlines: Record<string, OutlineNode[]>;
  pick: Pick | null;
  select: (id: string, n?: OutlineNode) => void;
  elements?: SystemElement[];
  components?: SystemComponent[];
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const systemByFile = useMemo(() => {
    const map = new Map<string, string>();
    for (const el of elements) if (el.source) map.set(el.source, el.name);
    for (const cmp of components) if (cmp.source) map.set(cmp.source, cmp.name);
    return map;
  }, [elements, components]);
  const trees = useMemo(
    () => new Map(boards.map((b) => [b.id, buildOutlineTree(outlines[b.id] ?? [], systemByFile)])),
    [boards, outlines, systemByFile],
  );

  useEffect(() => {
    if (!pick) return;
    const roots = trees.get(pick.boardId);
    if (!roots) return;
    const path = findAncestorKeys(roots, pick);
    if (!path?.length) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      next.add('board:' + pick.boardId);
      for (const key of path.slice(0, -1)) next.add(key);
      return next.size === prev.size ? prev : next;
    });
  }, [pick?.boardId, pick?.source, pick?.instanceHint, trees]);

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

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
            style={{ paddingLeft: 8 + depth * 14 }}
            title={sourceLabel(item.node.source)}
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
            {item.isComponent && hasKids && <span className="code-layer-count mono">{item.children.length}</span>}
          </div>
          {isOpen && renderItems(boardId, item.children, depth + 1)}
        </div>
      );
    });

  return (
    <div className="code-tree" role="tree" aria-label="Outline">
      {boards.map((b) => {
        const roots = trees.get(b.id) ?? [];
        const boardKey = 'board:' + b.id;
        const open = b.id === active && !expanded.has('closed:' + b.id);
        const widthLabel = b.viewports[0]?.width;
        return (
          <div key={b.id} className="code-tree-board">
            <div
              className={`code-layer is-artboard interactive${b.id === active && !pick ? ' is-selected' : ''}`}
              style={{ paddingLeft: 8 }}
              onClick={() => select(b.id)}
            >
              <PlainButton
                className="code-layer-chevron"
                aria-label={open ? 'Collapse board' : 'Expand board'}
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  if (b.id !== active) select(b.id);
                  else toggle('closed:' + b.id);
                }}
              >
                {roots.length > 0 && (open ? <ChevronDown size={12} strokeWidth={2} /> : <ChevronRight size={12} strokeWidth={2} />)}
              </PlainButton>
              <Frame size={14} strokeWidth={1.5} className="code-layer-icon" aria-hidden />
              <span className="code-layer-label">{b.name}</span>
              {widthLabel && <span className="code-layer-count mono">{widthLabel}</span>}
            </div>
            {open && roots.length > 0 && renderItems(b.id, roots, 1)}
            {open && !roots.length && b.id === active && boardKey && (
              <p className="code-muted">Inspecting board…</p>
            )}
          </div>
        );
      })}
    </div>
  );
}
