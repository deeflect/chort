import type { CSSProperties } from 'react';
import type { Turn } from '../../../shared/types.ts';
import { useHeld } from './glyph/hold.ts';
import './WorkingOutline.css';

// Comet layers, back to front: [length in % of the outline, stroke width, opacity]. Dashes of falling length and growing width stack into
// a tail that brightens and thickens towards the head; every dash ends at the same point.
const COMET = Array.from({ length: 16 }, (_, index) => [40 * (1 - index / 16), 1.5 + index * 0.14, 0.14]);

// The mark on a board an agent has: the comet while it draws, the still line while it reads, checks or thinks. The comet is dashes on the outline's own path, so it bends with the corners and never leaves the edge.
export function WorkingOutline({ status = 'waiting', done, radius = 0, style }: { status?: 'working' | Turn['status']; done?: boolean; radius?: number; style?: CSSProperties }) {
  const drawing = useHeld(status) === 'drawing'; // held as the glyph is, so a read between two writes does not drop the comet
  const rect = { width: '100%', height: '100%', rx: radius };
  return <span className={`working-outline${done ? ' is-done' : ''}`} style={style} aria-hidden>
    <svg>
      <rect className="working-base" {...rect} />
      {drawing && <g className="working-comet">
        {COMET.map(([length, width, opacity], index) => <rect key={index} className="working-runner" {...rect} pathLength={100}
          style={{ '--len': length, strokeWidth: width, strokeOpacity: opacity } as CSSProperties} />)}
        <rect className="working-runner working-head" {...rect} pathLength={100} style={{ '--len': 2.5 } as CSSProperties} />
      </g>}
    </svg>
  </span>;
}
