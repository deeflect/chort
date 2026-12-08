import { GitFork } from 'lucide-react';
import { PlainButton } from '../ui/controls.tsx';
import type { FlowEdge, FlowLane } from './model.ts';

function edgePath(e: FlowEdge) {
  if (e.kind === 'tree' && e.x2 > e.x1 + 24) {
    if (Math.abs(e.y2 - e.y1) < 2) return `M ${e.x1} ${e.y1} H ${e.x2}`;
    const bus = e.busX ?? Math.round(e.x1 + (e.x2 - e.x1) * 0.28);
    const dir = e.y2 > e.y1 ? 1 : -1;
    const r = Math.min(12, Math.abs(e.y2 - e.y1) / 2, Math.max(2, (bus - e.x1) / 2), Math.max(2, (e.x2 - bus) / 2));
    return `M ${e.x1} ${e.y1} H ${bus - r} Q ${bus} ${e.y1} ${bus} ${e.y1 + dir * r} V ${e.y2 - dir * r} Q ${bus} ${e.y2} ${bus + r} ${e.y2} H ${e.x2}`;
  }
  if (e.x2 > e.x1 + 8) {
    const dx = Math.max(28, (e.x2 - e.x1) * 0.45);
    return `M ${e.x1} ${e.y1} C ${e.x1 + dx} ${e.y1}, ${e.x2 - dx} ${e.y2}, ${e.x2} ${e.y2}`;
  }
  const bend = Math.max(48, Math.abs(e.x1 - e.x2) * 0.18);
  const lift = Math.min(e.y1, e.y2) - 44;
  return `M ${e.x1} ${e.y1} C ${e.x1 + bend} ${lift}, ${e.x2 - bend} ${lift}, ${e.x2} ${e.y2}`;
}

function labelBox(e: FlowEdge): { x: number; y: number; maxWidth: number } | null {
  if (e.kind === 'tree' && e.x2 > e.x1 + 24) {
    const straight = Math.abs(e.y2 - e.y1) < 2;
    const bus = e.busX ?? Math.round(e.x1 + (e.x2 - e.x1) * 0.28);
    const start = straight ? e.x1 + 10 : bus + 10;
    const end = e.x2 - 12;
    const maxWidth = Math.floor(end - start - 8);
    if (maxWidth < 36) return null;
    return { x: (start + end) / 2, y: e.y2, maxWidth };
  }
  if (e.x2 > e.x1 + 48) {
    return { x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2, maxWidth: Math.max(48, Math.floor(e.x2 - e.x1 - 24)) };
  }
  return { x: (e.x1 + e.x2) / 2, y: Math.min(e.y1, e.y2) - 36, maxWidth: 160 };
}

export function FlowWires({
  edges,
  lanes,
  bounds,
  highlight,
  hoverHighlight,
  overview,
  onSelectLane,
}: {
  edges: FlowEdge[];
  lanes: FlowLane[];
  bounds: { width: number; height: number };
  highlight: string;
  hoverHighlight?: string;
  overview: boolean;
  onSelectLane: (name: string) => void;
}) {
  // Show only the clean architectural tree at rest; cross-links appear only while hovering a connected board.
  const visibleEdges = edges.filter((e) => e.kind === 'tree' || (!!hoverHighlight && (e.from === hoverHighlight || e.to === hoverHighlight)));
  return (
    <>
      {lanes.map((lane) => (
        <div key={lane.name} className="code-lane" style={{ left: lane.x, top: lane.y, width: Math.max(120, lane.width) }}>
          <PlainButton className="code-lane-head interactive" onClick={() => onSelectLane(lane.name)} title={`Open ${lane.name} flow`}>
            <GitFork size={13} strokeWidth={1.5} aria-hidden />
            <span>{lane.name}</span>
            <small className="mono">{lane.count}</small>
          </PlainButton>
          <span className="code-lane-rule" aria-hidden />
        </div>
      ))}
      {visibleEdges.length > 0 && (
        <svg
          className={'code-wires' + (overview ? ' is-overview' : '')}
          width={Math.max(1, Math.ceil(bounds.width + 64))}
          height={Math.max(1, Math.ceil(bounds.height + 64))}
          aria-hidden="true"
        >
          {visibleEdges.map((e) => {
            const active = !!highlight && (e.from === highlight || e.to === highlight);
            const cls = 'code-wire' + (e.kind === 'link' ? ' is-link' : '') + (active ? ' is-active' : '');
            return (
              <g key={e.id} className={cls}>
                <path className="code-wire-path" d={edgePath(e)} />
                <circle className="code-wire-dot" cx={e.x1} cy={e.y1} r={2.5} />
                <path className="code-wire-arrow" d={`M ${e.x2 - 6} ${e.y2 - 4} L ${e.x2 - 1} ${e.y2} L ${e.x2 - 6} ${e.y2 + 4}`} />
              </g>
            );
          })}
        </svg>
      )}
      {visibleEdges.map((e) => {
        if (!e.label) return null;
        const box = labelBox(e);
        if (!box) return null;
        const active = !!highlight && (e.from === highlight || e.to === highlight);
        return (
          <span
            key={e.id + ':label'}
            title={e.label}
            className={'code-wire-label mono' + (e.kind === 'link' ? ' is-link' : '') + (active ? ' is-active' : '')}
            style={{ left: box.x, top: box.y, maxWidth: box.maxWidth }}
          >
            {e.label}
          </span>
        );
      })}
    </>
  );
}
