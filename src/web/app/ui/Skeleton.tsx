import type { HTMLAttributes } from 'react';
import './Skeleton.css';

// Calm tokenized loading surface; fill overlays a stage or thumbnail, and SkeletonShell holds a page while it opens.
export function Skeleton({ fill, className = '', ...props }: HTMLAttributes<HTMLDivElement> & { fill?: boolean }) {
  return <div aria-hidden className={`skeleton${fill ? ' skeleton-fill' : ''}${className ? ` ${className}` : ''}`} {...props} />;
}

export function SkeletonShell({ label = 'Loading' }: { label?: string }) {
  return <div className="skeleton-shell" role="status" aria-label={label}>
    <Skeleton className="skeleton-bar" />
    <div className="skeleton-grid">
      <Skeleton className="skeleton-tile" />
      <Skeleton className="skeleton-tile" />
    </div>
  </div>;
}
