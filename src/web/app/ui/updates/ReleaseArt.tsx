import { useEffect, useRef } from 'react';
import release from '../../../../shared/release.json' with { type: 'json' };
import type { ShaderLayer } from '../../../../shared/types.ts';
import { ShaderPainter } from '../../../render/shaders.ts';
import { reducedMotion } from '../motion.ts';
import photo from './art/vinyl-toy.jpg';
import depth from './art/vinyl-toy-depth.png';

// The picture on top of What's new, redrawn for each release. Art left from another version is not shown.
const ART: { version: string; panels: ShaderLayer[] } = {
  version: '0.2.2',
  panels: [
    { kind: 'depth-relight', colors: ['#0E1118', '#FFF1DC', '#5CA8FF'], speed: 0.45, scale: 1, params: { ambient: 0.15, light: 1.4, shadow: 0.8, parallax: 0.2 } },
    { kind: 'halftone', colors: ['#F4EEE1', '#17161C', '#F0532D'], speed: 0, scale: 1, params: { dotSize: 5, angle: 30, colored: true } },
    { kind: 'fluted-glass', colors: ['#0E1430', '#C4532D', '#F6D9B4'], speed: 0.25, scale: 1, params: { flutes: 10, refract: 0.6, frost: 0.2 } },
    { kind: 'guilloche', colors: ['#F2EADA', '#12332E', '#7C2C1E'], speed: 0.25, scale: 1 },
  ],
};

export const RELEASE_ART_VERSION = ART.version;

export function ReleaseArt() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!root.current) return;
    const painter = new ShaderPainter(), still = reducedMotion();
    painter.editor = true; // plays live and follows the pointer
    [...root.current.children].forEach((panel, i) => {
      const shader = ART.panels[i];
      painter.sync(shader.kind, panel as HTMLElement, still ? { ...shader, speed: 0 } : shader, panel.querySelector('img'), shader.kind === 'depth-relight' ? depth : null);
    });
    return () => painter.destroy();
  }, []);
  if (ART.version !== release.version) return null;
  return <div ref={root} className="whats-new-art" role="img" aria-label="A vinyl devil drawn by four shaders">
    {ART.panels.map(({ kind }) => <span key={kind} className="whats-new-panel"><img src={photo} alt="" /></span>)}
  </div>;
}
