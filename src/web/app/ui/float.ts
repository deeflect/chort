// Shared placement for menus and tooltips: below the anchor, flipped above when it would leave the window, kept 8px inside.
const EDGE = 8;

export function place(anchor: DOMRect, float: HTMLElement, gap: number, align: 'start' | 'end' | 'center'): void {
  const { width, height } = float.getBoundingClientRect();
  let x = align === 'start' ? anchor.left : align === 'end' ? anchor.right - width : anchor.left + anchor.width / 2 - width / 2;
  let y = anchor.bottom + gap;
  if (y + height > innerHeight - EDGE && anchor.top - gap - height >= EDGE) y = anchor.top - gap - height;
  x = Math.min(Math.max(x, EDGE), innerWidth - EDGE - width);
  y = Math.min(Math.max(y, EDGE), innerHeight - EDGE - height);
  float.style.left = `${Math.round(x)}px`;
  float.style.top = `${Math.round(y)}px`;
}

// Submenus: right of the anchor (the parent menu at the row's height), flipped left when it would leave the window.
export function beside(anchor: DOMRect, float: HTMLElement, gap: number): void {
  const { width, height } = float.getBoundingClientRect();
  let x = anchor.right + gap;
  if (x + width > innerWidth - EDGE) x = anchor.left - gap - width;
  x = Math.min(Math.max(x, EDGE), innerWidth - EDGE - width);
  const y = Math.min(Math.max(anchor.top, EDGE), innerHeight - EDGE - height);
  float.style.left = `${Math.round(x)}px`;
  float.style.top = `${Math.round(y)}px`;
}

// Detail popovers: anchored in the right panel, left of the panel and top-aligned with the anchor; otherwise under it like a menu.
export function aside(anchor: DOMRect, float: HTMLElement, gap: number): void {
  const panel = document.querySelector('.right-body')?.getBoundingClientRect();
  if (!panel || anchor.left < panel.left || anchor.right > panel.right) return place(anchor, float, 4, 'start');
  const { width, height } = float.getBoundingClientRect();
  const x = Math.min(Math.max(panel.left - gap - width, EDGE), innerWidth - EDGE - width);
  const y = Math.min(Math.max(anchor.top, EDGE), innerHeight - EDGE - height);
  float.style.left = `${Math.round(x)}px`;
  float.style.top = `${Math.round(y)}px`;
}
