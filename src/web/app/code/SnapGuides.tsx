import type { Line, SpacingGuide } from './model.ts';

const box = (g: Line) => ({
  left: Math.min(g.x1, g.x2),
  top: Math.min(g.y1, g.y2),
  width: Math.max(1, Math.abs(g.x2 - g.x1)),
  height: Math.max(1, Math.abs(g.y2 - g.y1)),
});

export function SnapGuides({ guides, spacings, scale }: { guides: Line[]; spacings: SpacingGuide[]; scale: number }) {
  return <>
    {guides.map((g, i) => <div key={'g' + i} className="code-snap-guide" aria-hidden style={box(g)} />)}
    {spacings.map((g, i) => <div key={'s' + i} aria-hidden>
      <div className="code-snap-guide" style={box(g)} />
      <span className="code-snap-pill" style={{ left: (g.x1 + g.x2) / 2, top: (g.y1 + g.y2) / 2 }}>{Math.round(g.value / scale)}</span>
    </div>)}
  </>;
}
