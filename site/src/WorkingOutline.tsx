import { useEffect, useState, type CSSProperties } from 'react';
import { useAgent } from './agent.ts';

// The app's WorkingOutline (src/web/app/ui/controls.tsx), copied so the page does not pull in the app's ui.css. Same layers, same values.
const COMET = Array.from({ length: 16 }, (_, index) => [40 * (1 - index / 16), 1.5 + index * 0.14, 0.14]);

export function WorkingOutline({ done, radius = 0, style }: { done?: boolean; radius?: number; style?: CSSProperties }) {
  const rect = { width: '100%', height: '100%', rx: radius };
  return <span className={`working-outline${done ? ' is-done' : ''}`} style={style} aria-hidden>
    <svg>
      <rect className="working-base" {...rect} />
      {COMET.map(([length, width, opacity], index) => <rect key={index} className="working-runner" {...rect} pathLength={100}
        style={{ '--len': length, strokeWidth: width, strokeOpacity: opacity } as CSSProperties} />)}
      <rect className="working-runner working-head" {...rect} pathLength={100} style={{ '--len': 2.5 } as CSSProperties} />
    </svg>
  </span>;
}

// The comet on one block for as long as the agent's turn works there; it fades out 300 ms after.
export function Comet({ block, radius, style }: { block: string; radius?: number; style?: CSSProperties }) {
  const working = useAgent().block === block;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (working) { setShown(true); return; }
    const fade = setTimeout(() => setShown(false), 300);
    return () => clearTimeout(fade);
  }, [working]);
  return shown ? <WorkingOutline done={!working} radius={radius} style={style} /> : null;
}
