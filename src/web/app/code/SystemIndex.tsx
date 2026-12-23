import { Fragment } from 'react';
import {
  Box,
  Palette,
  PanelTop,
  SquareRoundCorner,
  Timer,
  Type,
  type LucideIcon,
} from 'lucide-react';
import type { SystemComponent, SystemElement } from '../../../shared/code.ts';
import { Disclosure, Row } from '../ui/controls.tsx';

export type FoundationKey = 'palette' | 'typography' | 'radius' | 'motion';

const FOUNDATIONS: { id: FoundationKey; label: string; icon: LucideIcon }[] = [
  { id: 'palette', label: 'Palette', icon: Palette },
  { id: 'typography', label: 'Typography', icon: Type },
  { id: 'radius', label: 'Spacing & Radius', icon: SquareRoundCorner },
  { id: 'motion', label: 'Motion', icon: Timer },
];

export function groupSystemItems<T extends { group?: string }>(items: T[]): [string | null, T[]][] {
  const hasGroups = items.some((i) => !!i.group?.trim());
  if (!hasGroups) return [[null, items]];
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = item.group?.trim() || 'Other';
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  }
  return [...map.entries()];
}

export function SystemIndex({
  elements,
  components,
  selectedId,
  closedGroups,
  toggleGroup,
  onSelectElement,
  onSelectComponent,
  onJumpFoundation,
}: {
  elements: SystemElement[];
  components: SystemComponent[];
  selectedId: string | null;
  closedGroups: Set<string>;
  toggleGroup: (key: string) => void;
  onSelectElement: (id: string) => void;
  onSelectComponent: (id: string) => void;
  onJumpFoundation: (id: FoundationKey) => void;
}) {
  const elementGroups = groupSystemItems(elements);
  const componentGroups = groupSystemItems(components);

  const renderTier = <T extends { id: string; name: string; group?: string }>(
    tierKey: string,
    title: string,
    items: T[],
    grouped: [string | null, T[]][],
    icon: LucideIcon,
    onSelect: (id: string) => void,
  ) => {
    if (!items.length) return null;
    const open = !closedGroups.has(tierKey);
    return (
      <div className="code-index-group">
        <Disclosure className="code-token-head" open={open} onToggle={() => toggleGroup(tierKey)} label={title} count={items.length} />
        {open &&
          grouped.map(([groupName, groupItems]) => {
            const gKey = `${tierKey}:${groupName}`;
            const gOpen = !groupName || !closedGroups.has(gKey);
            return (
              <Fragment key={gKey}>
                {groupName && <Disclosure indent={1} open={gOpen} onToggle={() => toggleGroup(gKey)} label={groupName} count={groupItems.length} />}
                {gOpen && groupItems.map((item) => (
                  <Row key={item.id} size="small" icon={icon} label={item.name} indent={groupName ? 1 : undefined}
                    className={groupName ? '' : 'code-index-item'} aria-pressed={selectedId === item.id} onClick={() => onSelect(item.id)} />
                ))}
              </Fragment>
            );
          })}
      </div>
    );
  };
  const foundations = !closedGroups.has('idx:foundations');

  return (
    <div className="code-scroll code-index">
      <div className="code-index-group">
        <Disclosure className="code-token-head" open={foundations} onToggle={() => toggleGroup('idx:foundations')} label="Foundations" />
        {foundations && FOUNDATIONS.map(({ id, label, icon }) => (
          <Row key={id} size="small" className="code-index-item" icon={icon} label={label} onClick={() => onJumpFoundation(id)} />
        ))}
      </div>
      {renderTier('idx:elements', 'Elements', elements, elementGroups, Box, onSelectElement)}
      {renderTier('idx:components', 'Components', components, componentGroups, PanelTop, onSelectComponent)}
    </div>
  );
}
