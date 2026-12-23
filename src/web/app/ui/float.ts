// Shared placement for menus and tooltips: below the anchor, flipped above when it would leave the window, kept 8px inside.
const EDGE = 8;

export function place(anchor: DOMRect, float: HTMLElement, gap: number, align: 'start' | 'end' | 'center'): void {
  const { offsetWidth: width, offsetHeight: height } = float; // layout size: an opening scale must not shrink it
  let x = align === 'start' ? anchor.left : align === 'end' ? anchor.right - width : anchor.left + anchor.width / 2 - width / 2;
  let y = anchor.bottom + gap;
  if (y + height > innerHeight - EDGE && anchor.top - gap - height >= EDGE) y = anchor.top - gap - height;
  x = Math.min(Math.max(x, EDGE), innerWidth - EDGE - width);
  y = Math.min(Math.max(y, EDGE), innerHeight - EDGE - height);
  float.style.left = `${Math.round(x)}px`;
  float.style.top = `${Math.round(y)}px`;
  origin(anchor, float, x, y, width, height);
}

// Opening motion starts at the anchor's centre on the float's near edge, so a flipped float opens upwards (ui.css).
function origin(anchor: DOMRect, float: HTMLElement, x: number, y: number, width: number, height: number): void {
  const ox = Math.min(Math.max(anchor.left + anchor.width / 2 - x, 0), width);
  float.style.transformOrigin = `${Math.round(ox)}px ${y < anchor.top ? height : 0}px`;
}

// Submenus: right of the anchor (the parent menu at the row's height), flipped left when it would leave the window.
export function beside(anchor: DOMRect, float: HTMLElement, gap: number): void {
  const { offsetWidth: width, offsetHeight: height } = float; // layout size: an opening scale must not shrink it
  let x = anchor.right + gap;
  if (x + width > innerWidth - EDGE) x = anchor.left - gap - width;
  x = Math.min(Math.max(x, EDGE), innerWidth - EDGE - width);
  const y = Math.min(Math.max(anchor.top, EDGE), innerHeight - EDGE - height);
  float.style.left = `${Math.round(x)}px`;
  float.style.top = `${Math.round(y)}px`;
}

// Detail popovers: anchored in the right panel, left of the panel and top-aligned with the anchor; otherwise under it like a menu.
export function aside(anchor: DOMRect, float: HTMLElement, gap: number, centered = false): void {
  const panel = document.querySelector('.right-body')?.getBoundingClientRect();
  if (!panel || anchor.left < panel.left || anchor.right > panel.right) return place(anchor, float, 4, 'start');
  const { offsetWidth: width, offsetHeight: height } = float; // layout size: an opening scale must not shrink it
  const x = Math.min(Math.max(panel.left - gap - width, EDGE), innerWidth - EDGE - width);
  const top = centered ? anchor.top + (anchor.height - height) / 2 : anchor.top;
  const y = Math.min(Math.max(top, EDGE), innerHeight - EDGE - height);
  float.style.left = `${Math.round(x)}px`;
  float.style.top = `${Math.round(y)}px`;
  float.style.transformOrigin = `100% ${Math.round(Math.min(Math.max(anchor.top + anchor.height / 2 - y, 0), height))}px`; // opens out of the panel
}
