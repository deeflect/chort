import { useState, type ComponentProps, type ReactNode } from 'react';
import { ControlRailValue, IconButton } from '../ui/controls.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';

// A value in a rail that opens a menu: the zoom.
export function RailMenu({ label, name, align, items, children }: {
  label: string; name: string; align?: 'start' | 'end'; items: MenuItem[]; children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  return (
    <>
      <Tooltip label={label}>
        <ControlRailValue aria-label={name} aria-haspopup="menu" aria-expanded={!!anchor}
          onClick={(e) => setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect())}>
          {children}
        </ControlRailValue>
      </Tooltip>
      {anchor && <Menu anchor={anchor} align={align} label={label} onClose={() => setAnchor(null)} items={items} />}
    </>
  );
}

export function Action({ keys, ...p }: ComponentProps<typeof IconButton> & { keys?: string }) {
  return (
    <Tooltip label={p.label} keys={keys}>
      <IconButton {...p} />
    </Tooltip>
  );
}
