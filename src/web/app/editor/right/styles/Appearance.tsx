import { useEffect, useState } from 'react';
import { Blend, Droplet, SquareRoundCorner } from 'lucide-react';
import { readSidesCss, writeSides } from '../../../../inspect/box.ts';
import { shownExtras, write } from '../../../../inspect/model.ts';
import { Slider } from '../../../ui/controls.tsx';
import { Section } from './Section.tsx';
import { choice, livePreview, Select } from './NumberField.tsx';
import { apply, field, title, type Ctx } from './context.ts';
import { formatPercent, parsePercent } from './logic.ts';
import { useSides } from './Sides.tsx';
import { ExtraRow, Num } from './Size.tsx';

const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'];

// The 'appearance' section id: Blending (opacity, blend mode and the section's extras) and Radius.
export function Appearance(ctx: Ctx) {
  return <>
    <Blending {...ctx} />
    {ctx.nodes.every(node => node.type !== 'text') && <Radius {...ctx} />}
  </>;
}

function Blending(ctx: Ctx) {
  const blend = field(ctx, 'blend');
  return <Section title="Blending">
    <div className="ins-grid">
      <Num ctx={ctx} id="opacity" lead={Droplet} property="opacity" label="Opacity" format={css => formatPercent(css === '' ? 1 : Number(css))}
        parse={text => { const alpha = parsePercent(text); return alpha === null ? null : String(alpha); }}
        stepBy={(css, delta) => String(Math.min(100, Math.max(0, Math.round((css === '' ? 1 : Number(css)) * 100) + delta)) / 100)} />
      <Select label="Blend mode" lead={Blend} value={blend.mixed ? 'Mixed' : title(blend.value)} dot={blend.byAgent}
        items={() => BLENDS.map(mode => choice(title(mode), !blend.mixed && blend.value === mode, () => apply(() => write('blend', mode, ctx.nodes, ctx.facts))))} />
      {ctx.single && shownExtras(ctx.single, 'appearance', ctx.facts.parent ?? null).map(extra => <ExtraRow key={extra.id} ctx={ctx} extra={extra} />)}
    </div>
  </Section>;
}

function Radius(ctx: Ctx) {
  // The field follows the drag and keeps the released value until the commit comes back.
  const [live, setLive] = useState<string | null>(null);
  const radius = useSides(ctx, 'radius', SquareRoundCorner, 'Corner radius', live);
  // The slider drives one px radius on all four corners; per-corner or non-px values leave it at rest.
  const one = ctx.nodes.flatMap(node => readSidesCss(node, 'radius') ?? (node.styles.some(([name]) => name.endsWith('radius')) ? ['?'] : ['0']));
  const px = one.every(value => value === one[0]) && /^(?:\d*\.?\d+px|0)$/.test(one[0]) ? Number.parseFloat(one[0]) : null;
  const preview = livePreview(ctx.ids, ['border-radius']);
  useEffect(() => setLive(null), [px, ctx.ids.join()]);
  return <Section title="Radius">
    <div className="ins-slider-row">
      <Slider label="Corner radius" value={px ?? 0} min={0} max={100} disabled={px === null} onPreview={n => { preview(n === null ? null : `${n}px`); if (n !== null) setLive(`${n}px`); }}
        onCommit={n => apply(() => writeSides(ctx.nodes, 'radius', [`${n}px`, `${n}px`, `${n}px`, `${n}px`]))} />
      {radius.main}
    </div>
    {radius.fields && <div className="ins-quad">{radius.fields}</div>}
  </Section>;
}
