import type { CSSProperties } from 'react';

// The app's WorkingOutline (src/web/app/ui/WorkingOutline.tsx), copied so the page does not pull in the app's tokens. Same layers, same values.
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

