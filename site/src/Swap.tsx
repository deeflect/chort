import { SWAPS, type SwapId } from './mischief.ts';

// A spot the agent may edit while you read. Both versions share one grid cell, so the box always fits the longer one and nothing reflows;
// the page's own text stays in the DOM (screen readers, the prerender) and is only faded out while swapped.
// The inner inline span carries the strike, so it is drawn line by line on wrapped text.
// A mirror (the preview's layer row) follows the spot's swap in the same frame and is never picked for an edit itself.
export const Swap = ({ id, mirror }: { id: SwapId; mirror?: boolean }) =>
  <span className={`swap${mirror && typeof document !== 'undefined' && document.querySelector(`[data-swap="${id}"].is-swapped`) ? ' is-swapped' : ''}`} data-swap={mirror ? undefined : id} data-swap-mirror={mirror ? id : undefined}><span><span>{SWAPS[id].from}</span></span><span className="swap-alt" aria-hidden><span>{SWAPS[id].to}</span></span></span>;
