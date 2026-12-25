// A keyboard action that removes the focused control (a closed tab, a rename field, a dialog opened from a menu) would drop
// focus to the body, so the next Tab starts over. This puts it on the nearest control that is still there.
const CONTROL = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';
type Place = { el: HTMLElement; parents: HTMLElement[] };

export function nearest(place: Place): HTMLElement | null {
  if (place.el.isConnected) return place.el.matches(CONTROL) && usable(place.el) ? place.el : null;
  for (const parent of place.parents) {
    if (!parent.isConnected) continue;
    if (parent === document.body) return null;
    if (parent.matches(CONTROL) && usable(parent)) return parent;
    const inside = [...parent.querySelectorAll<HTMLElement>(CONTROL)].find(usable);
    if (inside) return inside;
  }
  return null;
}
const usable = (el: HTMLElement) => el.getClientRects().length > 0 && !el.closest('[inert], [aria-hidden="true"]');

export function keepFocus(): void {
  let places: Place[] = [], keyboard = false, frame = 0;
  document.addEventListener('keydown', () => { keyboard = true; }, true);
  document.addEventListener('pointerdown', () => { keyboard = false; places = []; }, true);
  document.addEventListener('focusin', event => {
    const el = event.target as HTMLElement, parents: HTMLElement[] = [];
    // The canvas reads the body as its own focus; a layer or text field that goes there leaves it so.
    if (el.closest('.viewport')) { places = []; return; }
    for (let at = el.parentElement; at; at = at.parentElement) parents.push(at);
    places = [...places.filter(place => place.el !== el).slice(-5), { el, parents }];
  }, true);
  new MutationObserver(() => {
    if (!keyboard || frame || document.activeElement !== document.body || !places.length || places.at(-1)!.el.isConnected) return;
    // A frame later: the control that opens next may take focus itself.
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (document.activeElement !== document.body) return;
      const lost = places;
      places = [];
      for (const place of lost.reverse()) {
        const next = nearest(place);
        if (next) { next.focus(); return; }
      }
    });
  }).observe(document.body, { childList: true, subtree: true });
}
