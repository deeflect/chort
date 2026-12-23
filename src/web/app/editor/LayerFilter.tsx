import { forwardRef, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { Field, IconButton } from '../ui/controls.tsx';
import './LayerFilter.css';

// Filter for the layers tree. Escape clears, Enter reveals a match, Arrow Down moves into the results. count is the number of matching layers.
export const LayerFilter = forwardRef<HTMLInputElement, {
  value: string; count: number; onChange: (value: string) => void; onReveal: () => void; onFocusResults?: () => void;
  token?: { name: string; short: string; lead: ReactNode; onClear: () => void }; // a token's uses, shown in place of the field
}>(function LayerFilter({ value, count, onChange, onReveal, onFocusResults, token }, ref) {
  const active = !!value.trim();
  if (token) return <div className="layer-filter-row">
    <div className="field layer-filter layer-filter-token" role="group" aria-label={`Layers using ${token.name}`} title={token.name}>
      {token.lead}<span className="layer-filter-name">{token.short}</span>
      <span className="mono layer-filter-count">{count}</span>
      <IconButton icon={X} size={12} label="Clear token filter" className="layer-filter-clear" onClick={token.onClear} />
    </div>
    <span className="sr-only" role="status">{`${count} ${count === 1 ? 'layer uses' : 'layers use'} ${token.name}`}</span>
  </div>;
  return <div className="layer-filter-row">
    <Field ref={ref} icon={Search} type="search" className={`layer-filter${active && !count ? ' is-zero' : ''}`} aria-label="Filter layers" placeholder="Filter" value={value}
      autoComplete="off" spellCheck={false}
      onChange={event => onChange(event.currentTarget.value)}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape') { if (value) onChange(''); else event.currentTarget.blur(); }
        else if (event.key === 'Enter' && count) onReveal();
        else if (event.key === 'ArrowDown' && count && onFocusResults) { event.preventDefault(); onFocusResults(); }
      }}
      trailing={active && <>
        <span className="mono layer-filter-count" aria-hidden>{count}</span>
        <IconButton icon={X} size={12} label="Clear filter" className="layer-filter-clear"
          onClick={event => { onChange(''); event.currentTarget.closest('label')?.querySelector('input')?.focus(); }} />
      </>} />
    <span className="sr-only" role="status">{active ? `${count} ${count === 1 ? 'layer matches' : 'layers match'}` : ''}</span>
  </div>;
});

// In place of the tree when nothing matches.
export function LayerFilterEmpty({ query }: { query: string }) {
  return <p className="layer-filter-empty">No layers match “{query.trim()}”</p>;
}
