import {
  ChevronDown,
  ChevronRight,
  Component,
  Layers,
  Palette,
  PanelTop,
  SquareRoundCorner,
  Timer,
  Type,
} from 'lucide-react';
import type { SystemComponent, SystemElement } from '../../../shared/code.ts';
import { PlainButton } from '../ui/controls.tsx';

export type FoundationKey = 'palette' | 'typography' | 'radius' | 'motion';

const FOUNDATIONS: { id: FoundationKey; label: string; icon: typeof Palette }[] = [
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
    Icon: typeof Component,
    onSelect: (id: string) => void,
  ) => {
    if (!items.length) return null;
    const tierClosed = closedGroups.has(tierKey);
    return (
      <div className="code-index-group">
        <PlainButton
          className="code-token-head interactive"
          aria-expanded={!tierClosed}
          onClick={() => toggleGroup(tierKey)}
        >
          {tierClosed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          <Icon size={13} strokeWidth={1.5} />
          <span>{title}</span>
          <small>{items.length}</small>
        </PlainButton>
        {!tierClosed &&
          grouped.map(([groupName, groupItems]) => {
            if (!groupName) {
              return groupItems.map((item) => (
                <PlainButton
                  key={item.id}
                  aria-pressed={selectedId === item.id}
                  className="code-row code-index-item interactive"
                  onClick={() => onSelect(item.id)}
                >
                  <Icon size={13} strokeWidth={1.5} />
                  <span>{item.name}</span>
                </PlainButton>
              ));
            }
            const gKey = `${tierKey}:${groupName}`;
            const gClosed = closedGroups.has(gKey);
            return (
              <div key={gKey} className="code-index-sub">
                <PlainButton
                  className="code-token-head code-index-subhead interactive"
                  aria-expanded={!gClosed}
                  onClick={() => toggleGroup(gKey)}
                >
                  {gClosed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                  <span>{groupName}</span>
                  <small>{groupItems.length}</small>
                </PlainButton>
                {!gClosed &&
                  groupItems.map((item) => (
                    <PlainButton
                      key={item.id}
                      aria-pressed={selectedId === item.id}
                      className="code-row code-index-leaf interactive"
                      onClick={() => onSelect(item.id)}
                    >
                      <Icon size={13} strokeWidth={1.5} />
                      <span>{item.name}</span>
                    </PlainButton>
                  ))}
              </div>
            );
          })}
      </div>
    );
  };

  return (
    <div className="code-scroll code-index">
      <div className="code-index-head">Index</div>
      <div className="code-index-group">
        <PlainButton
          className="code-token-head interactive"
          aria-expanded={!closedGroups.has('idx:foundations')}
          onClick={() => toggleGroup('idx:foundations')}
        >
          {closedGroups.has('idx:foundations') ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          <Layers size={13} strokeWidth={1.5} />
          <span>Foundations</span>
          <small>{FOUNDATIONS.length}</small>
        </PlainButton>
        {!closedGroups.has('idx:foundations') &&
          FOUNDATIONS.map(({ id, label, icon: Icon }) => (
            <PlainButton key={id} className="code-row code-index-item interactive" onClick={() => onJumpFoundation(id)}>
              <Icon size={13} strokeWidth={1.5} />
              <span>{label}</span>
            </PlainButton>
          ))}
      </div>
      {renderTier('idx:elements', 'Elements', elements, elementGroups, Component, onSelectElement)}
      {renderTier('idx:components', 'Components', components, componentGroups, PanelTop, onSelectComponent)}
    </div>
  );
}
