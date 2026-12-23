import { useState } from 'react';
import type { FrameRect } from '../../../shared/code.ts';
import { resizeArea, startBoardDrag, type Edge } from './model.ts';

const EDGES: Edge[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

// A framed comment area in board pixels. With onAdjust its handles resize it; the frame re-anchors on release.
export function AreaFrame({ rect, scale, onAdjust }: { rect: FrameRect; scale: number; onAdjust?: (rect: FrameRect) => void }) {
  const [live, setLive] = useState<FrameRect | null>(null);
  const shown = live ?? rect;
  return (
    <div
      className={'code-area' + (onAdjust ? ' is-editable' : '')}
      style={{ left: shown.x * scale, top: shown.y * scale, width: shown.width * scale, height: shown.height * scale }}
      aria-hidden
    >
      {onAdjust &&
        EDGES.map((edge) => (
          <span
            key={edge}
            className={'code-area-handle is-' + edge}
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              let next = rect;
              startBoardDrag(
                e,
                (dx, dy) => setLive((next = resizeArea(rect, edge, dx / scale, dy / scale))),
                undefined,
                () => {
                  onAdjust(next);
                  setLive(null);
                },
              );
            }}
          />
        ))}
    </div>
  );
}
