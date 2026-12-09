import { useState } from 'react';
import { Check, ClipboardCopy, ExternalLink, Eye, EyeOff, RefreshCw, Sparkles, Unlink } from 'lucide-react';
import type { Board } from '../../../shared/code.ts';
import { stripDocumentSuffix } from '../../../shared/document-path.ts';
import { openTab } from '../store.ts';
import { PlainButton, useCopy } from '../ui/controls.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import type { ProjectState } from './useProject.ts';

type Props = {
  file: string;
  board: Board;
  state: ProjectState;
  refUrl?: string;
  overlay: boolean;
  onToggleOverlay: () => void;
};

function agentPortPrompt(file: string, board: Board): string {
  const origin = board.origin!;
  const portPath = origin.portId ? `.chort-port/${origin.portId}/PORT.md` : 'chort.json';
  return [
    `Port board "${board.name}" (${board.module}) in ${file} from its Canvas seed (${origin.file}, rev ${origin.rev}).`,
    `Read ${portPath} and compare visually against ${origin.portId ? `.chort-port/${origin.portId}/screenshot.png` : 'the source canvas'}.`,
    'Refactor into clean 3-tier Code Mode (ui/ elements, components/, semantic tokens.css classes, responsive desktop+mobile, hover/focus/active/disabled states, motion.ts), remove "seeded": true from origin in chort.json, then run `chort code check` and `chort code capture`.',
  ].join('\n');
}

export function OriginPill({ file, board, state, refUrl, overlay, onToggleOverlay }: Props) {
  const origin = board.origin;
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, copy] = useCopy();
  if (!origin) return null;

  const sourceName = stripDocumentSuffix(origin.file.split('/').pop() ?? origin.file);
  const runAction = async (action: 'refresh' | 'clear-seeded' | 'unlink') => {
    if (busy) return;
    setBusy(true);
    try { await state.originAction(board.id, action); }
    finally { setBusy(false); }
  };

  const items: MenuItem[] = [
    ...(refUrl ? [{
      label: overlay ? 'Hide reference overlay' : 'Show reference overlay',
      icon: overlay ? EyeOff : Eye,
      onSelect: onToggleOverlay,
    }] : []),
    {
      label: copied ? 'Copied port prompt' : 'Copy agent port prompt',
      icon: copied ? Check : ClipboardCopy,
      onSelect: () => copy(agentPortPrompt(file, board)),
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
