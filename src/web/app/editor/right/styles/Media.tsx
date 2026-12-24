import { useEffect, useRef, useState } from 'react';
import { Layers, Pause, Play, X } from 'lucide-react';
import { api } from '../../../../client/api.ts';
import { shownExtras, write } from '../../../../inspect/model.ts';
import { estimateDepth } from '../../../../render/depth-infer.ts';
import type { Node, VideoFlags } from '../../../../../shared/types.ts';
import { Button, Checkbox, IconButton } from '../../../ui/controls.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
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
  const photo = ctx.nodes.length === 1 && ctx.nodes[0].type === 'image' && ctx.nodes[0].src ? ctx.nodes[0] : null;
  return <Section title={video ? 'Video' : 'Image'}>
    <Select label="Object fit" value={value.mixed ? 'Mixed' : title(value.value || 'fill')} dot={value.byAgent} className="is-wide"
      items={() => FITS.map(fit => choice(title(fit), (value.value || 'fill') === fit, () => apply(() => write('objectFit', fit, ctx.nodes, ctx.facts))))} />
    <Select label="Image rendering" value={rendering.mixed ? 'Mixed' : title(rendering.value || 'auto')} dot={rendering.byAgent} className="is-wide"
      items={() => ['auto', 'smooth', 'high-quality', 'pixelated', 'crisp-edges'].map(mode => choice(title(mode), (rendering.value || 'auto') === mode, () => apply(() => write('imageRendering', mode === 'auto' ? '' : mode, ctx.nodes, ctx.facts))))} />
    {ctx.single && shownExtras(ctx.single, 'image', ctx.facts.parent ?? null).map(extra => <ExtraRow key={extra.id} ctx={ctx} extra={extra} />)}
    {photo && <DepthEnhance key={photo.id} node={photo} />}
    {video && <VideoControls node={video} />}
  </Section>;
}

function DepthEnhance({ node }: { node: Node }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const runToken = useRef(0);
  useEffect(() => {
    const token = ++runToken.current;
    setBusy(null);
    setError(null);
    return () => { if (runToken.current === token) runToken.current++; };
  }, [node.id, node.src]);
  const enhance = async () => {
    const file = client.mirror.file;
    const src = node.src;
    if (!file || !src || busy) return;
    const token = ++runToken.current;
    const stale = () => runToken.current !== token || client.mirror.file !== file;
    setError(null);
    setBusy('Checking model…');
    try {
      const status = await api('depth.status', {});
      if (stale()) return;
      if (!status.ready) {
        setBusy('Downloading model…');
        await api('depth.prepare', {});
        if (stale()) return;
      }
      setBusy('Estimating depth…');
      const assetUrl = src.startsWith('assets/')
        ? `/files/${encodeURIComponent(file)}/assets/${src.slice(7)}`
        : src;
      const result = await estimateDepth(assetUrl);
      if (stale()) return;
      await api('depth.save', { file, nodeId: node.id, dataUrl: result.dataUrl, expectedSrc: src, applyShader: true });
    } catch (err) {
      if (!stale()) setError((err as Error).message || 'Depth estimation failed');
    } finally {
      if (!stale()) setBusy(null);
    }
  };
  const clear = () => void run({ name: 'setDepth', args: { id: node.id, depthSrc: null } });
  return <>
    <div className="ins-row">
      <Button icon={Layers} className="ins-export-button" disabled={!!busy} onClick={() => void enhance()}>
        {busy ?? (node.depthSrc ? 'Regenerate 3D Depth' : '3D Depth & Relight')}
      </Button>
      {node.depthSrc && !busy && (
        <Tooltip label="Clear depth map"><IconButton icon={X} label="Clear depth map" size={14} onClick={clear} /></Tooltip>
      )}
    </div>
    {error && <div className="ins-error" role="alert">{error}</div>}
  </>;
}

const FLAGS = [['loop', 'Loop'], ['muted', 'Muted'], ['autoplay', 'Autoplay']] as const;
// Play / Pause previews the canvas element only (always muted there) and writes nothing; the flags are for exported code.
function VideoControls({ node }: { node: Node }) {
  const el = client.mirror.renderer.element(node.id);
  const video = el instanceof HTMLVideoElement ? el : el?.querySelector<HTMLVideoElement>(':scope > video[data-shader-source]') ?? null;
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
