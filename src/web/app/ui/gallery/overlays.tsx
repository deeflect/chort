import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Copy, Hand, Square, Type } from 'lucide-react';
import { Button, Field, IconButton, Segmented } from '../controls.tsx';
import { Dialog, DialogBody, DialogFoot, DialogHead } from '../Dialog.tsx';
import { FadeSample, LineSample, Menu, SideSample, TextSample } from '../Menu.tsx';
import { Popover } from '../Popover.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { Cell, Floating, Group, noop, useWhole } from './parts.tsx';

// The menu highlights a row from pointer and keyboard alike, so hover is a synthetic pointer entering the row.
const hover = (row: Element | undefined) => row?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));

function MenuSample({ anchor }: { anchor: DOMRect }) {
  useLayoutEffect(() => {
    const rows = document.querySelectorAll('.gallery-menu > .menu-row');
    hover(rows[1]);
    rows[2]?.setAttribute('data-force', 'pressed');
  }, []);
  return <Menu anchor={anchor} label="Menu" className="gallery-menu" onClose={noop} items={[
    { label: 'Rest', icon: Copy, keycap: '⌘C' },
    { label: 'Hover', icon: Square },
    { label: 'Pressed', icon: Type },
    { label: 'Disabled', disabled: true },
    'separator',
    { label: 'Checked', checked: true },
    { label: 'Unchecked', checked: false },
    { label: 'Submenu', submenu: [{ label: 'Item' }] },
    'separator',
    { label: 'Custom', content: <Segmented size="small" value="b" label="Custom" onChange={noop} options={[{ value: 'a', label: 'One' }, { value: 'b', label: 'Two' }]} /> },
  ]} />;
}

function SubmenuSample({ anchor }: { anchor: DOMRect }) {
  useLayoutEffect(() => { hover(document.querySelector('.gallery-submenu > [aria-haspopup="menu"]') ?? undefined); }, []);
  return <Menu anchor={anchor} label="Menu with a submenu" className="gallery-submenu" onClose={noop} items={[
    { label: 'Rest', icon: Copy },
    { label: 'Submenu', icon: Square, submenu: [{ label: 'Checked', checked: true }, { label: 'Keycap', keycap: '⌘I' }, { label: 'Disabled', disabled: true }] },
    { label: 'Rest', icon: Type },
  ]} />;
}

export const Menus = () => <Group title="Menu"><Floating>{anchor => <MenuSample anchor={anchor} />}</Floating></Group>;

export const Submenus = () => <Group title="Menu, submenu open"><Floating wide>{anchor => <SubmenuSample anchor={anchor} />}</Floating></Group>;

// The preview slot: each sample shows the option's own effect.
export const MenuPreviews = () => <Group title="Menu, previews"><Floating tall>{anchor => <Menu anchor={anchor} label="Menu with previews" onClose={noop} items={[
  ...['solid', 'dashed', 'dotted', 'double'].map(style => ({ label: style[0].toUpperCase() + style.slice(1), preview: <LineSample style={style} /> })),
  'separator',
  { label: 'Wavy', preview: <TextSample style={{ textDecoration: 'underline wavy' }} /> },
  { label: 'Uppercase', preview: <TextSample style={{ textTransform: 'uppercase' }} /> },
  { label: 'Bold', style: { fontWeight: 700 } },
  { label: 'Top to bottom', preview: <FadeSample angle={180} /> },
  'separator',
  ...(['all', 'top', 'right', 'bottom', 'left'] as const).map(sides => ({ label: sides[0].toUpperCase() + sides.slice(1), preview: <SideSample sides={sides} /> })),
]} />}</Floating></Group>;

export const Popovers = () => <Group title="Popover"><Floating>{anchor => <Popover anchor={anchor} label="Popover" onClose={noop}>
  <div className="ins-pop-head"><h3 className="ins-title">Popover</h3><IconButton icon={Copy} label="Copy" /></div>
</Popover>}</Floating></Group>;

export function Dialogs() {
  const whole = useWhole(), [dialog, setDialog] = useState(!whole);
  return <Group title="Dialog">
    <Cell label={whole ? 'open' : 'rest'}><Button onClick={() => setDialog(true)}>Open</Button></Cell>
    {dialog && <Dialog label="Dialog" size="sm" onClose={() => setDialog(false)}>
      <DialogHead title="Dialog" onClose={() => setDialog(false)} />
      <DialogBody><Field aria-label="Name" placeholder="Name" /></DialogBody>
      <DialogFoot meta="One line of meta"><Button variant="ghost" onClick={() => setDialog(false)}>Cancel</Button><Button variant="primary" onClick={() => setDialog(false)}>Save</Button></DialogFoot>
    </Dialog>}
  </Group>;
}

// Alone, the button takes keyboard focus, which shows the tooltip at once.
export function Tooltips() {
  const whole = useWhole(), button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!whole) button.current?.focus({ focusVisible: true } as FocusOptions); }, [whole]);
  return <Group title="Tooltip"><Cell label={whole ? 'hover or focus' : 'rest'}><Tooltip label="Hand" keys="H"><IconButton ref={button} icon={Hand} label="Hand" /></Tooltip></Cell></Group>;
}
