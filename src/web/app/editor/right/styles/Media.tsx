import { useEffect, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { shownExtras, write } from '../../../../inspect/model.ts';
import type { Node, VideoFlags } from '../../../../../shared/types.ts';
import { Button, Checkbox } from '../../../ui/controls.tsx';
import { client } from '../../../store.ts';
import { Section } from './Section.tsx';
import { choice, Select } from './NumberField.tsx';
import { apply, field, title, type Ctx } from './context.ts';
import { run } from '../../state.ts';
import { ExtraRow } from './Size.tsx';

const FITS = ['fill', 'contain', 'cover', 'none', 'scale-down'];
export function Image(ctx: Ctx) {
  const value = field(ctx, 'objectFit'), rendering = field(ctx, 'imageRendering');
  const video = ctx.nodes.length === 1 && ctx.nodes[0].type === 'video' ? ctx.nodes[0] : null;
  return <Section title={video ? 'Video' : 'Image'}>
    <Select label="Object fit" value={value.mixed ? 'Mixed' : title(value.value || 'fill')} dot={value.byAgent} className="is-wide"
      items={() => FITS.map(fit => choice(title(fit), (value.value || 'fill') === fit, () => apply(() => write('objectFit', fit, ctx.nodes, ctx.facts))))} />
    <Select label="Image rendering" value={rendering.mixed ? 'Mixed' : title(rendering.value || 'auto')} dot={rendering.byAgent} className="is-wide"
      items={() => ['auto', 'smooth', 'high-quality', 'pixelated', 'crisp-edges'].map(mode => choice(title(mode), (rendering.value || 'auto') === mode, () => apply(() => write('imageRendering', mode === 'auto' ? '' : mode, ctx.nodes, ctx.facts))))} />
    {ctx.single && shownExtras(ctx.single, 'image', ctx.facts.parent ?? null).map(extra => <ExtraRow key={extra.id} ctx={ctx} extra={extra} />)}
    {video && <VideoControls node={video} />}
  </Section>;
}

const FLAGS = [['loop', 'Loop'], ['muted', 'Muted'], ['autoplay', 'Autoplay']] as const;
// Play / Pause previews the canvas element only (always muted there) and writes nothing; the flags are for exported code.
function VideoControls({ node }: { node: Node }) {
  const el = client.mirror.renderer.element(node.id), video = el instanceof HTMLVideoElement ? el : null;
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!video) return;
    const sync = () => setPlaying(!video.paused);
    sync(); video.addEventListener('play', sync); video.addEventListener('pause', sync);
    return () => { video.removeEventListener('play', sync); video.removeEventListener('pause', sync); };
  }, [video]);
  const toggle = (key: keyof VideoFlags, on: boolean) => void run({ name: 'setVideo', args: { ids: [node.id], video: { [key]: on } } });
  return <>
    <div className="ins-grid">{FLAGS.map(([key, label]) => <Checkbox key={key} label={label} checked={node.video?.[key] === true} onChange={on => toggle(key, on)} />)}</div>
    <Button icon={playing ? Pause : Play} className="ins-export-button" disabled={!video}
      onClick={() => { if (!video) return; video.muted = true; if (video.paused) void video.play().catch(() => {}); else video.pause(); }}>{playing ? 'Pause' : 'Play'}</Button>
  </>;
}
