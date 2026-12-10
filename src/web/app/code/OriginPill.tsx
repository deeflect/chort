import { useState } from 'react';
import { Check, ClipboardCopy, ExternalLink, Eye, EyeOff, RefreshCw, Sparkles, Unlink } from 'lucide-react';
import type { Board } from '../../../shared/code.ts';
import { stripDocumentSuffix } from '../../../shared/document-path.ts';
import { openTab } from '../store.ts';
import { PlainButton, useCopy } from '../ui/controls.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import type { ProjectState } from './useProject.ts';

type Item = Pick<Board, 'id' | 'name' | 'module' | 'origin'>;
type Kind = 'board' | 'element' | 'component';
type Props = {
  file: string;
  item: Item;
  kind?: Kind;
  state: ProjectState;
  refUrl?: string;
  overlay?: boolean;
  onToggleOverlay?: () => void;
};

const REFACTOR: Record<Kind, string> = {
  board: 'Refactor into clean 3-tier Code Mode (ui/ elements, components/, semantic tokens.css classes, responsive desktop+mobile, hover/focus/active/disabled states, motion.ts)',
  element: 'Refactor into a clean ui/ primitive (semantic tokens.css classes, hover/focus-visible/active/disabled states, no layout shell)',
  component: 'Refactor into a clean components/ assembly built from ui/ elements (semantic tokens.css classes, responsive desktop+mobile widths)',
};

export function agentPortPrompt(file: string, item: Item, kind: Kind = 'board'): string {
  const origin = item.origin!;
  const portPath = origin.portId ? `.chort-port/${origin.portId}/PORT.md` : 'chort.json';
  return [
    `Port ${kind} "${item.name}" (${item.module}) in ${file} from its Canvas seed (${origin.file}, rev ${origin.rev}).`,
    `Read ${portPath} and compare visually against ${origin.portId ? `.chort-port/${origin.portId}/screenshot.png` : 'the source canvas'}.`,
    `${REFACTOR[kind]}, remove "seeded": true from origin in chort.json, then run \`chort code check\` and \`chort code capture\`.`,
  ].join('\n');
}

export function OriginPill({ file, item, kind = 'board', state, refUrl, overlay = false, onToggleOverlay }: Props) {
  const origin = item.origin;
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, copy] = useCopy();
  if (!origin) return null;

  const sourceName = stripDocumentSuffix(origin.file.split('/').pop() ?? origin.file);
  const runAction = async (action: 'refresh' | 'clear-seeded' | 'unlink') => {
    if (busy) return;
    setBusy(true);
    try { await state.originAction(item.id, action); }
    finally { setBusy(false); }
  };

  const items: MenuItem[] = [
    ...(refUrl && onToggleOverlay ? [{
      label: overlay ? 'Hide reference overlay' : 'Show reference overlay',
      icon: overlay ? EyeOff : Eye,
      onSelect: onToggleOverlay,
    }] : []),
    {
      label: copied ? 'Copied port prompt' : 'Copy agent port prompt',
      icon: copied ? Check : ClipboardCopy,
      onSelect: () => copy(agentPortPrompt(file, item, kind)),
    },
    'separator',
    {
      label: `Open ${sourceName}`,
      icon: ExternalLink,
      onSelect: () => openTab(origin.file),
    },
    {
      label: 'Refresh reference from Canvas',
      icon: RefreshCw,
      disabled: busy,
      onSelect: () => void runAction('refresh'),
    },
    ...(origin.seeded ? [{
      label: 'Mark as ported',
      icon: Check,
      disabled: busy,
      onSelect: () => void runAction('clear-seeded'),
    }] : []),
    'separator',
    {
      label: 'Unlink Canvas origin',
      icon: Unlink,
      disabled: busy,
      onSelect: () => void runAction('unlink'),
    },
  ];

  return (
    <>
      <PlainButton
        className={'code-origin-pill mono' + (origin.seeded ? ' is-seeded' : '') + (overlay ? ' is-overlay' : '')}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        title={origin.seeded ? `Seeded from ${origin.file} (rev ${origin.rev})` : `Origin: ${origin.file} (rev ${origin.rev})`}
        onClick={(e) => {
          e.stopPropagation();
          setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect());
        }}
      >
        <Sparkles size={11} strokeWidth={1.75} aria-hidden />
        <span>{origin.seeded ? 'Seed' : sourceName}</span>
      </PlainButton>
      {anchor && <Menu anchor={anchor} label="Canvas origin" onClose={() => setAnchor(null)} items={items} />}
    </>
  );
}
