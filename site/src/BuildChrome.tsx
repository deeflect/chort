import type { CSSProperties } from 'react';
import { GlyphMark } from './GlyphMark.tsx';
import { useBuild } from './firstLoad.ts';
import { WorkingOutline } from './WorkingOutline.tsx';

// The first-load build's chrome on the camera that firstLoad.ts writes to the root (--cx, --cy, --cs): the dotted canvas, the board label,
// edge and comet, and the call outlines. Boxes are in page px and placed in screen px, so lines stay 1px and the label keeps its size, as on the app's canvas.
const at = (r: { x: number; y: number; w: number; h: number }) => ({ '--x': r.x, '--y': r.y, '--w': r.w, '--h': r.h }) as CSSProperties;

export function BuildChrome() {
  const build = useBuild();
  if (!build.on) return null;
  const board = at({ x: 0, y: 0, w: build.width, h: Math.max(1, build.height) });
  return <div className={`build${build.phase === 'zoom' ? ' is-zoom' : ''}`} style={{ '--fit': build.fit } as CSSProperties} aria-hidden>
    <div className="build-dots" />
    <div className="build-label">
      <GlyphMark size={16} state={build.phase === 'build' ? 'working' : 'done'} tone={build.phase === 'build' ? 'mark' : undefined} />
      <span>chort</span><span className="mono">{build.width} × {Math.round(build.height)}</span>
    </div>
    <div className="build-box build-edge" style={board} />
    <WorkingOutline done={build.phase !== 'build'} style={board} />
    {build.outlines.map(o => <div key={o.id} className={`build-box build-call${o.gone ? ' is-gone' : ''}`} style={at(o.rect)} />)}
  </div>;
}
