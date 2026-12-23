import { useState, type ReactNode } from 'react';
import { Archive, ChevronDown, Component, LayoutGrid, Workflow, type LucideIcon } from 'lucide-react';
import { ALL_FLOWS, projectPages, type ProjectPage } from '../../shared/project-nav.ts';
import type { Doc, Turn } from '../../shared/types.ts';
import { workingPages } from './editor/turns.ts';
import { liveTurns } from './logic.ts';
import { openCode, openDraft, pageIcon, type useLinkedProject } from './ProjectNav.tsx';
import { ControlRail, ControlRailDivider, ControlRailValue } from './ui/controls.tsx';
import { Glyph } from './ui/glyph/Glyph.tsx';
import { Menu, type MenuItem } from './ui/Menu.tsx';
import { Tooltip } from './ui/Tooltip.tsx';
import './LocationPill.css';

export type LocationPillProps = {
  surface?: 'Draft' | 'Code'; label: string; icon: LucideIcon; menuLabel: string; items: MenuItem[];
  leading?: ReactNode; className?: string; disabled?: boolean;
};

// Where you are, top left in Draft and Code while the panels are away; it opens every other place in the project.
export function LocationPill({ surface, label, icon: Icon, menuLabel, items, leading, className, disabled }: LocationPillProps) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  return <ControlRail label="Location" className={className}>
    {leading && <>{leading}<ControlRailDivider /></>}
    <Tooltip label={menuLabel}><ControlRailValue className="location-value" aria-label={menuLabel} aria-description={label} aria-haspopup="menu" aria-expanded={!!anchor}
      disabled={disabled} onClick={event => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())}>
      <Icon size={14} strokeWidth={1.5} aria-hidden />
      <span className="location-name">{surface ? `${surface} / ${label}` : label}</span>
      <ChevronDown size={12} strokeWidth={1.5} aria-hidden />
    </ControlRailValue></Tooltip>
    {anchor && <Menu anchor={anchor} label={menuLabel} onClose={() => setAnchor(null)} items={items} />}
  </ControlRail>;
}

export const menuSection = (label: string): MenuItem => ({ label, content: <span className="menu-section">{label}</span> });

// The project's pages, flows and System as one menu, with the icons of the project panel. Without a handler a row opens the other side.
export function projectLocationItems({ project, draftDoc, activeDraftPage, onSelectDraftPage, activeCodeFlow, codeFlows, onSelectCodeFlow, turn, turns = liveTurns(turn) }: {
  project?: ReturnType<typeof useLinkedProject>;
  draftDoc?: Doc | null;
  activeDraftPage?: string | null;
  onSelectDraftPage?: (pageId: string) => void;
  activeCodeFlow?: string | null; // ALL_FLOWS, flow name, or 'system' when in System; undefined when in Draft
  codeFlows?: readonly [string, number][]; // for standalone Code projects too
  onSelectCodeFlow?: (flow?: string) => void; // undefined => System
  turn?: Turn | null;
  turns?: Turn[]; // every agent at work in the draft; turn alone names one
}): MenuItem[] {
  const items: MenuItem[] = [];
  const pages = (draftDoc ? projectPages(draftDoc) : project?.pages ?? []).filter((item): item is Exclude<ProjectPage, { divider: string }> => !('divider' in item));
  if (pages.length) {
    // The pages the agent works on show its glyph in place of the page icon, as in the Pages list.
    const working = draftDoc && workingPages(draftDoc, turns);
    const choose = onSelectDraftPage ?? (project && ((id: string) => openDraft(project.draft, id)));
    items.push(menuSection(project ? 'Draft' : 'Pages'), ...pages.map(page => ({
      label: page.name, checked: page.id === activeDraftPage, onSelect: () => choose?.(page.id),
      ...(working?.has(page.id) ? { preview: <Glyph state={working.get(page.id)!.status} size={16} /> } : { icon: page.archive ? Archive : pageIcon(page.icon) }),
    })));
  }
  const flows = codeFlows ?? project?.flows;
  if (flows) {
    const choose = onSelectCodeFlow ?? (project && ((flow?: string) => openCode(project.code, flow)));
    const code = (label: string, icon: LucideIcon, flow?: string) => ({ label, icon, checked: activeCodeFlow === (flow ?? 'system'), onSelect: () => choose?.(flow) });
    items.push(menuSection('Code'), ...(flows.length > 1 ? [code('All flows', LayoutGrid, ALL_FLOWS)] : []),
      ...flows.map(([name]) => code(name, Workflow, name)), code('System', Component));
  }
  return items;
}
