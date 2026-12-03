import { useState } from 'react';
import { Blend, Image as ImageIcon, SunDim } from 'lucide-react';
import type { Node } from '../../../../../shared/types.ts';
import { mask, removeMask, toggleMask, writeMask, type MaskValue } from '../../../../inspect/mask.ts';
import { IconButton, Swatch } from '../../../ui/controls.tsx';
import { Popover } from '../../../ui/Popover.tsx';
import { FadeSample, Menu, type MenuItem } from '../../../ui/Menu.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { useEditor } from '../../state.ts';
import { apply, type Ctx } from './context.ts';
import { choice, NumberField, Select } from './NumberField.tsx';
import { Section } from './Section.tsx';
import { uploadImage } from './Fill.tsx';
import { byAgent, Eye_, Remove, text } from './rows.tsx';

const DIRECTIONS = [[180, 'Top to bottom'], [0, 'Bottom to top'], [90, 'Left to right'], [270, 'Right to left']] as const;
const MASK_LABEL = { fade: 'Fade', image: 'Image', gradient: 'Gradient' } as const;
const MASK_ICON = { fade: SunDim, gradient: Blend, image: ImageIcon } as const;
type Kind = keyof typeof MASK_LABEL;

// A kind's starting mask; the mode carries over. Image asks for a file first.
function start(kind: Kind, file: string, node: Node, mode: MaskValue['mode'] = 'alpha') {
  if (kind === 'image') return uploadImage(file, src => apply(() => writeMask(node, { source: 'image', src, mode })));
  apply(() => writeMask(node, kind === 'fade' ? { source: 'fade', direction: 180, from: 0, to: 100, mode } : { source: 'gradient', css: 'radial-gradient(#000 40%, transparent 70%)', mode }));
}

export function Mask(ctx: Ctx) {
  const node = ctx.single!;
  const { file } = useEditor();
  const row = mask(node)[0];
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [menu, setMenu] = useState<{ anchor: DOMRect; swap: boolean } | null>(null);
  // Picking Image again replaces the file.
  const items = (current?: Kind): MenuItem[] => (Object.keys(MASK_LABEL) as Kind[]).map(kind =>
    choice(MASK_LABEL[kind], kind === current, () => (kind !== current || kind === 'image') && start(kind, file, node, row?.value.mode), MASK_ICON[kind]));
  const menuEl = menu && <Menu anchor={menu.anchor} align="end" label={menu.swap ? 'Mask type' : 'Add mask'} items={items(menu.swap ? row?.type : undefined)} onClose={() => setMenu(null)} />;
  if (!row) return <><Section title="Mask" empty onAdd={anchor => setMenu({ anchor, swap: false })} />{menuEl}</>;
  const value = row.value;
  const edit = (next: MaskValue) => apply(() => writeMask(node, next));
  const mode = value.mode === 'alpha' ? 'Alpha' : 'Luminance';
  return <Section title="Mask">
    <div className="ins-rows">
      <div className={`ins-row${row.on ? '' : ' is-off'}`}>
        <button type="button" className={`field field-row ins-field ins-row-main${byAgent(ctx, 'mask-') ? ' has-dot' : ''}`} aria-label={`${MASK_LABEL[row.type]} mask, edit`} aria-haspopup="dialog" aria-expanded={!!anchor}
          disabled={!row.on} onClick={event => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())}>
          <Swatch image={row.type === 'image'} className="ins-mask-swatch" />
          <span className="ins-row-name">{MASK_LABEL[row.type]}</span>
          <span className="mono ins-row-value">{mode}</span>
          {byAgent(ctx, 'mask-') && <span className="mark-dot" aria-hidden />}
        </button>
        <Tooltip label="Mask type"><IconButton icon={MASK_ICON[row.type]} label="Mask type" aria-haspopup="menu" aria-expanded={!!menu}
          onClick={event => setMenu(menu ? null : { anchor: event.currentTarget.getBoundingClientRect(), swap: true })} /></Tooltip>
        <Eye_ on={row.on} label="mask" onToggle={() => apply(() => toggleMask(node))} />
        <Remove label="mask" onRemove={() => { setAnchor(null); apply(() => removeMask(node)); }} />
      </div>
    </div>
    {menuEl}
    {anchor && row.on && <Popover anchor={anchor} label="Mask" onClose={() => setAnchor(null)}>
      <div className="ins-pop-head"><h3 className="ins-title">{MASK_LABEL[row.type]}</h3></div>
      {value.source === 'gradient' && <NumberField label="Mask gradient" value={value.css} className="is-wide" {...text} onCommit={css => edit({ ...value, css })} />}
      {value.source === 'image' && <NumberField label="Mask image" lead={ImageIcon} value={value.src} className="is-wide" {...text} onCommit={src => edit({ ...value, src })} />}
      <div className="ins-grid">
        <Select label="Mask mode" value={mode} items={() => (['alpha', 'luminance'] as const).map(next => choice(next === 'alpha' ? 'Alpha' : 'Luminance', next === value.mode, () => edit({ ...value, mode: next })))} />
        {value.source === 'fade' && <>
          <Select label="Fade direction" value={DIRECTIONS.find(([deg]) => deg === value.direction)?.[1] ?? ''}
            items={() => DIRECTIONS.map(([deg, label]) => choice(label, deg === value.direction, () => edit({ ...value, direction: deg }), undefined, { preview: <FadeSample angle={deg} /> }))} />
          <NumberField label="Fade from" lead="F" value={`${value.from}%`} format={css => css} min={0} parse={text => `${parseFloat(text)}%`}
            onCommit={css => edit({ ...value, from: parseFloat(css) })} />
          <NumberField label="Fade to" lead="T" value={`${value.to}%`} format={css => css} parse={text => `${parseFloat(text)}%`}
            onCommit={css => edit({ ...value, to: Math.min(100, parseFloat(css)) })} />
        </>}
      </div>
    </Popover>}
  </Section>;
}
