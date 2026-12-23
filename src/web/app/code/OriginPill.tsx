import { useState, type ReactNode } from 'react';
import { Check, ExternalLink, Eye, EyeOff, GitCompare, Sparkles, Unlink } from 'lucide-react';
import type { Board } from '../../../shared/code.ts';
import { stripDocumentSuffix } from '../../../shared/document-path.ts';
import { openTab } from '../store.ts';
import { Chip } from '../ui/controls.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { OriginReview } from './OriginReview.tsx';
import type { ProjectState } from './useProject.ts';

type Item = Pick<Board, 'id' | 'name' | 'module' | 'origin'>;
type Props = {
  file: string;
  item: Item;
  state: ProjectState;
  refUrl?: string;
  overlay?: boolean;
  onToggleOverlay?: () => void;
};

// What a Draft origin offers: overlay, open, review, unlink. The board header lists it in its own menu, a System card behind OriginPill.
export function useOriginMenu({ file, item, state, refUrl, overlay = false, onToggleOverlay }: Props): { items: MenuItem[]; dialog: ReactNode } {
  const origin = item.origin;
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  if (!origin) return { items: [], dialog: null };

  const sourceName = stripDocumentSuffix(origin.file.split('/').pop() ?? origin.file);
  const runAction = async (action: 'clear-seeded' | 'unlink') => {
    if (busy) return;
    setBusy(true);
    try { await state.originAction(item.id, action); }
    finally { setBusy(false); }
  };

  const items: MenuItem[] = [
    ...(refUrl && onToggleOverlay ? [{
      label: overlay ? 'Hide draft reference' : 'Compare with draft reference',
      icon: overlay ? EyeOff : Eye,
      onSelect: onToggleOverlay,
    }, 'separator' as const] : []),
    {
      label: `Open ${sourceName}`,
      icon: ExternalLink,
      onSelect: () => openTab(origin.file),
    },
    {
      label: 'Review draft changes…',
      icon: GitCompare,
      disabled: busy,
      onSelect: () => setReviewing(true),
    },
    ...(state.manualEditing && origin.seeded ? [{
      label: 'Mark as ported',
      icon: Check,
      disabled: busy,
      onSelect: () => void runAction('clear-seeded'),
    }] : []),
    ...(state.manualEditing ? ['separator' as const, {
      label: 'Unlink Canvas origin',
      icon: Unlink,
      disabled: busy,
      onSelect: () => void runAction('unlink'),
    }] : []),
  ];

  return { items, dialog: reviewing && <OriginReview file={file} id={item.id} state={state} onClose={() => setReviewing(false)} /> };
}

export function OriginPill(props: Pick<Props, 'file' | 'item' | 'state'>) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const { items, dialog } = useOriginMenu(props);
  const origin = props.item.origin;
  if (!origin) return null;
  return (
    <>
      <Chip
        icon={Sparkles}
        className={'code-origin-pill' + (origin.seeded ? ' is-seeded' : '')}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        title={origin.seeded ? `Starter code from ${origin.file} (rev ${origin.rev})` : `Origin: ${origin.file} (rev ${origin.rev})`}
        onClick={(e) => {
          e.stopPropagation();
          setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect());
        }}
      >
        {origin.seeded ? 'Starter code' : stripDocumentSuffix(origin.file.split('/').pop() ?? origin.file)}
      </Chip>
      {anchor && <Menu anchor={anchor} label="Canvas origin" onClose={() => setAnchor(null)} items={items} />}
      {dialog}
    </>
  );
}
