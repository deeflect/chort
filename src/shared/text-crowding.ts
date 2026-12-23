export type CrowdRef = { src?: string; node?: string; sel: string; text: string };
export type Crowd = { kind: 'overlap' | 'touch'; a: CrowdRef; b: CrowdRef; ox: number; oy: number; gap: number };

// Measured visible-text collisions: glyph boxes from Range rects, so padding and element boxes never count.
// Runs inside page.evaluate (Code boards) and the Draft worker, so it must stay self-contained: no imports, no outer references.
// shortcut: first 600 text runs in DOM order, same-line touches only (no stacked-line gap check); raise the cap or add a column sweep if boards outgrow it.
export function findTextCrowding(rootArg: Element | string, max = 12): { items: Crowd[]; total: number } {
  const root = typeof rootArg === 'string' ? document.querySelector(rootArg) : rootArg;
  if (!root?.childNodes?.length) return { items: [], total: 0 };
  type Run = { el: Element; flow: Element; l: number; r: number; t: number; b: number; fs: number; text: string; wrapped: boolean };
  const styles = new Map<Element, CSSStyleDeclaration>();
  const css = (el: Element) => { let s = styles.get(el); if (!s) { s = getComputedStyle(el); styles.set(el, s); } return s; };
  const clips = new Map<Element, DOMRect | null>();
  const clipOf = (el: Element) => {
    let hit = clips.get(el);
    if (hit === undefined) {
      const s = css(el);
      hit = /hidden|clip|scroll|auto/.test(s.overflowX + s.overflowY) ? el.getBoundingClientRect() : null;
      clips.set(el, hit);
    }
    return hit;
  };
  // Nearest ancestor that is not an inline box: two inline owners sharing one are rich text in one flow (b, em, a, sup).
  const flowOf = (el: Element) => {
    let p: Element = el;
    while (p.parentElement && p !== root && /^(inline|contents)$/.test(css(p).display)) p = p.parentElement;
    return p;
  };
  const solid = (c: string) => /^rgb\(/.test(c) || +(/(?:,|\/)\s*([\d.]+)\)$/.exec(c)?.[1] ?? 0) >= 0.9;
  const layerSel = 'dialog,[popover],[role=dialog],[role=alertdialog],[role=tooltip],[aria-modal=true]';
  const letters = /[\p{L}\p{N}]/u;
  const runs: Run[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let n = walker.nextNode(); n && runs.length < 600; n = walker.nextNode()) {
    const text = (n.textContent ?? '').replace(/\s+/g, ' ').trim();
    const el = n.parentElement;
    if (!text || !el || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|OPTION)$/.test(el.tagName)) continue;
    if (el.closest('[aria-hidden="true"],[inert]') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const s = css(el), fs = parseFloat(s.fontSize);
    // Invisible ink (transparent fill) is not on screen unless it is a background-clip:text gradient.
    if (!(fs > 0) || (/^rgba\(.*,\s*0(?:\.0\d*)?\)$|\/\s*0(?:\.0\d*)?\)$/.test(s.webkitTextFillColor) && !/text/.test(s.backgroundClip))) continue;
    range.selectNodeContents(n);
    const flow = flowOf(el);
    const rects = range.getClientRects();
    for (const q of rects) {
      if (q.width < 2 || q.height < 2 || runs.length >= 600) continue;
      // Content-area boxes overlap between tight lines even when glyphs do not, so compare a 0.7em band around the line centre.
      let l = q.left, r = q.right, t = (q.top + q.bottom) / 2 - fs * 0.35, b = (q.top + q.bottom) / 2 + fs * 0.35;
      for (let p: Element | null = el; p && p !== root.parentElement; p = p.parentElement) {
        const c = clipOf(p);
        if (c) { l = Math.max(l, c.left); r = Math.min(r, c.right); t = Math.max(t, c.top); b = Math.min(b, c.bottom); }
      }
      if (r - l >= 2 && b - t >= 2) runs.push({ el, flow, l, r, t, b, fs, text, wrapped: rects.length > 1 });
    }
  }
  runs.sort((x, y) => x.l - y.l);
  const scope = root.getRootNode() as Document | ShadowRoot;
  const ref = (run: Run): CrowdRef => ({
    src: run.el.closest('[data-chort-src]')?.getAttribute('data-chort-src') ?? undefined,
    node: run.el.closest('[data-node-id]')?.getAttribute('data-node-id') ?? undefined,
    sel: run.el.tagName.toLowerCase() + (run.el.id ? '#' + run.el.id : '') + (run.el.classList[0] ? '.' + run.el.classList[0] : ''),
    text: run.text.length > 24 ? run.text.slice(0, 23) + '…' : run.text,
  });
  const found: Crowd[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < runs.length; i++) {
    const a = runs[i];
    for (let j = i + 1; j < runs.length && runs[j].l <= a.r + 4; j++) {
      const b = runs[j];
      if (a.el === b.el || a.flow === b.flow || a.text === b.text) continue;
      const ox = Math.min(a.r, b.r) - Math.max(a.l, b.l), oy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
      const reach = Math.min(4, Math.max(2, 0.2 * Math.min(a.fs, b.fs)));
      const overlap = ox >= 2 && oy >= 2;
      // Same-line neighbours with no breathing room; symbols and punctuation ($, ·, —) legitimately hug their neighbour.
      const sameLine = oy >= 0.5 * Math.min(a.b - a.t, b.b - b.t);
      // A centered label can sit between the lines of a wrapped flex sibling, touching both at the edge.
      const parent = a.el.parentElement;
      const wrappedRow = (a.wrapped || b.wrapped) && oy > -reach && parent && parent === b.el.parentElement &&
        css(parent).display.endsWith('flex') && css(parent).flexDirection.startsWith('row') && css(parent).flexWrap === 'nowrap';
      const touch = !overlap && ox < 2 && ox > -reach && (sameLine || wrappedRow) && letters.test(a.text) && letters.test(b.text);
      if (!overlap && !touch) continue;
      // Popovers and dialogs sit over text on purpose.
      if (a.el.closest(layerSel) !== b.el.closest(layerSel)) continue;
      if (overlap) {
        // A card over a card or a bar over a heading hides one side: skip when anything opaque sits above the lower text at the overlap centre.
        const x = (Math.max(a.l, b.l) + Math.min(a.r, b.r)) / 2, y = (Math.max(a.t, b.t) + Math.min(a.b, b.b)) / 2;
        const inView = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
        let occluded = false;
        if (inView) {
          const stack = scope.elementsFromPoint?.(x, y) ?? [];
          const at = (r: Run) => stack.findIndex(e => r.el.contains(e));
          const [ia, ib] = [at(a), at(b)], low = ia > ib ? a : b, depth = Math.max(ia, ib);
          occluded = Math.min(ia, ib) >= 0 && stack.slice(0, depth).some(e => !e.contains(low.el) && (css(e).backgroundImage !== 'none' || solid(css(e).backgroundColor)));
        } else {
          // Off-viewport fallback (below-the-fold Code boards or off-viewport 2D Draft artboards): try scrolling into view, then paint-order opaque-ancestor check.
          const sx = window.scrollX, sy = window.scrollY;
          if (typeof window.scrollTo === 'function' && (document.documentElement.scrollHeight > innerHeight || document.documentElement.scrollWidth > innerWidth)) {
            window.scrollTo(Math.max(0, sx + x - innerWidth / 2), Math.max(0, sy + y - innerHeight / 2));
            const nx = x - (window.scrollX - sx), ny = y - (window.scrollY - sy);
            if (nx >= 0 && ny >= 0 && nx < innerWidth && ny < innerHeight) {
              const stack = scope.elementsFromPoint?.(nx, ny) ?? [];
              const at = (r: Run) => stack.findIndex(e => r.el.contains(e));
              const [ia, ib] = [at(a), at(b)], low = ia > ib ? a : b, depth = Math.max(ia, ib);
              occluded = Math.min(ia, ib) >= 0 && stack.slice(0, depth).some(e => !e.contains(low.el) && (css(e).backgroundImage !== 'none' || solid(css(e).backgroundColor)));
            }
            window.scrollTo(sx, sy);
          }
          if (!occluded) {
            const zOf = (el: Element) => {
              let best = 0;
              for (let p: Element | null = el; p && p !== root.parentElement; p = p.parentElement) {
                const s = css(p);
                if (s.position !== 'static' && s.zIndex !== 'auto') { const z = parseInt(s.zIndex, 10); if (Number.isFinite(z)) best = Math.max(best, z); }
              }
              return best;
            };
            const za = zOf(a.el), zb = zOf(b.el);
            const posCmp = a.el.compareDocumentPosition(b.el);
            const high = zb !== za ? (zb > za ? b : a) : (posCmp & Node.DOCUMENT_POSITION_FOLLOWING ? b : a);
            const low = high === a ? b : a;
            for (let p: Element | null = high.el; p && p !== root.parentElement; p = p.parentElement) {
              if (p.contains(low.el)) break;
              const s = css(p);
              if (s.backgroundImage !== 'none' || solid(s.backgroundColor)) {
                const r = p.getBoundingClientRect();
                if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) { occluded = true; break; }
              }
            }
          }
        }
        if (occluded) continue;
      }
      const [ra, rb] = [ref(a), ref(b)], key = ra.sel + ra.text + '|' + rb.sel + rb.text + '|' + (ra.src ?? '') + (rb.src ?? '');
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ kind: overlap ? 'overlap' : 'touch', a: ra, b: rb, ox: Math.round(ox), oy: Math.round(oy), gap: Math.max(0, Math.round(-ox * 10) / 10) });
    }
  }
  // Overlaps first, largest area first, then the tightest touches.
  found.sort((x, y) => (x.kind === y.kind ? (x.kind === 'overlap' ? y.ox * y.oy - x.ox * x.oy : x.gap - y.gap) : x.kind === 'overlap' ? -1 : 1));
  return { items: found.slice(0, max), total: found.length };
}

const who = (r: CrowdRef) => `"${r.text}" ${r.src ?? r.sel}`;
export function describeCrowd(c: Crowd) {
  return c.kind === 'overlap'
    ? `${who(c.a)} overlaps ${who(c.b)} by ${c.ox}x${c.oy}px`
    : `${who(c.a)} touches ${who(c.b)} (${c.gap}px gap on one line)`;
}
