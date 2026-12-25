// Serialized into the isolated board page. Keep this function self-contained.
export function boardBridge(parentOrigin: string, mountId: string) {
  const host = window as Window & {
    __chortHoldReady?: (work?: Promise<unknown>) => () => void;
    __chortReady?: () => Promise<void>;
    __chortMotion?: (paused: boolean, speed: number) => void;
  };
  const pending = new Set<Promise<unknown>>();
  host.__chortHoldReady = work => {
    let release = () => {};
    const gate = work ?? new Promise<void>(resolve => { release = resolve; });
    pending.add(gate);
    void gate.then(() => pending.delete(gate), () => pending.delete(gate));
    return release;
  };
  host.__chortReady = async () => { while (pending.size) await Promise.all(pending); };
  const embedded = parent !== window;
  let design = embedded, playing = false, stepping = false, stepRun = 0, wheelPolicy: 'auto' | 'forward' = 'auto', cursor: 'default' | 'crosshair' = 'default', paused = false, speed = 1, reducedMotion = false;
  let selected: Element | null = null, target: Element | null = null;
  let forcedList: { el: Element; hadOpen: boolean; hadDisabled: boolean }[] = [];
  const effectiveReducedMotion = () => reducedMotion || (design && !playing);
  const rmProxies = new Set<() => void>();
  const notifyReducedMotion = () => {
    for (const notify of [...rmProxies]) notify();
  };
  // Taking the Comment tool mid-hover keeps what the pointer opened, so it can be commented on.
  let frozen: Element[] = [];
  const freeze = (on: boolean) => {
    if (on && !design) {
      frozen = [...document.querySelectorAll(':hover')].filter(el => !el.hasAttribute('data-chort-state'));
      for (const el of frozen) el.setAttribute('data-chort-state', 'hover');
    }
    if (on) return;
    for (const el of frozen) el.removeAttribute('data-chort-state');
    frozen = [];
  };
  const setMode = (next: boolean) => {
    const prevRm = effectiveReducedMotion();
    const enteringDesign = next && !design;
    design = next;
    if (enteringDesign) {
      playing = false;
      delete document.documentElement.dataset.chortPlaying;
    }
    document.documentElement.dataset.chortMode = design ? 'design' : 'interact';
    if (effectiveReducedMotion() !== prevRm) notifyReducedMotion();
  };
  setMode(embedded);
  if (embedded) {
    const styleEl = document.createElement('style');
    styleEl.dataset.chortBridge = 'true';
    styleEl.textContent =
      'html{overscroll-behavior:contain}' +
      'html[data-chort-mode="design"],html[data-chort-mode="design"] *{cursor:default!important}' +
      'html[data-chort-mode="design"][data-chort-cursor="crosshair"],html[data-chort-mode="design"][data-chort-cursor="crosshair"] *{cursor:crosshair!important}' +
      'html[data-chort-mode="design"]:not([data-chort-playing="true"]) *,html[data-chort-mode="design"]:not([data-chort-playing="true"]) *::before,html[data-chort-mode="design"]:not([data-chort-playing="true"]) *::after{transition-duration:0s!important;transition-delay:0s!important;animation-duration:0s!important;animation-delay:0s!important}';
    (document.head || document.documentElement).append(styleEl);
  }
  if (embedded) {
    // A board that focuses a field when it mounts would take the keyboard from a comment being typed over it.
    for (const proto of [HTMLElement.prototype, SVGElement.prototype]) {
      const focus = proto.focus;
      proto.focus = function (this: HTMLElement & SVGElement, options?: FocusOptions) {
        if (!design || stepping || document.hasFocus()) focus.call(this, options);
      };
    }
  }
  const rawNow = performance.now.bind(performance);
  const rawRaf = window.requestAnimationFrame.bind(window);
  const rawCaf = window.cancelAnimationFrame.bind(window);
  let clockReal = rawNow(), clockVirt = clockReal;
  const virtNow = () => {
    const r = rawNow();
    if (!paused) clockVirt += (r - clockReal) * speed;
    clockReal = r;
    return clockVirt;
  };
  const rafQueue = new Map<number, FrameRequestCallback>();
  const rafNative = new Map<number, number>();
  let rafSeq = 1;
  const scheduleRaf = (id: number, cb: FrameRequestCallback) => {
    const nativeId = rawRaf(() => {
      rafNative.delete(id);
      if (paused) { rafQueue.set(id, cb); return; }
      cb(virtNow());
    });
    rafNative.set(id, nativeId);
  };
  if (embedded) {
    performance.now = virtNow;
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = rafSeq++;
      if (paused) rafQueue.set(id, cb);
      else scheduleRaf(id, cb);
      return id;
    };
    window.cancelAnimationFrame = (id: number) => {
      rafQueue.delete(id);
      const nativeId = rafNative.get(id);
      if (nativeId !== undefined) { rafNative.delete(id); rawCaf(nativeId); }
    };
    const rawMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query: string) => {
      const real = rawMatchMedia(query);
      if (!/prefers-reduced-motion/i.test(query)) return real;
      const noPref = /:\s*no-preference\b/i.test(query);
      const matches = () => {
        const rm = effectiveReducedMotion();
        return noPref ? (!rm && real.matches) : (rm || real.matches);
      };
      const listeners = new Set<(e: MediaQueryListEvent) => void>();
      let onchange: ((this: MediaQueryList, ev: MediaQueryListEvent) => unknown) | null = null;
      const notify = () => {
        const ev = { matches: matches(), media: real.media } as MediaQueryListEvent;
        if (typeof onchange === 'function') try { onchange.call(proxy as unknown as MediaQueryList, ev); } catch { /* ignore listener errors */ }
        for (const fn of listeners) try { fn(ev); } catch { /* ignore listener errors */ }
      };
      const sync = () => {
        if (listeners.size || typeof onchange === 'function') rmProxies.add(notify);
        else rmProxies.delete(notify);
      };
      const proxy = {
        get matches() { return matches(); },
        get media() { return real.media; },
        get onchange() { return onchange; },
        set onchange(fn: ((this: MediaQueryList, ev: MediaQueryListEvent) => unknown) | null) { onchange = fn; sync(); },
        addEventListener(type: string, fn: EventListenerOrEventListenerObject | null) {
          if (type === 'change' && typeof fn === 'function') { listeners.add(fn as (e: MediaQueryListEvent) => void); sync(); }
          if (fn) real.addEventListener(type, fn);
        },
        removeEventListener(type: string, fn: EventListenerOrEventListenerObject | null) {
          if (type === 'change' && typeof fn === 'function') { listeners.delete(fn as (e: MediaQueryListEvent) => void); sync(); }
          if (fn) real.removeEventListener(type, fn);
        },
        addListener(fn: ((this: MediaQueryList, ev: MediaQueryListEvent) => unknown) | null) {
          if (typeof fn === 'function') { listeners.add(fn as (e: MediaQueryListEvent) => void); sync(); }
          real.addListener(fn);
        },
        removeListener(fn: ((this: MediaQueryList, ev: MediaQueryListEvent) => unknown) | null) {
          if (typeof fn === 'function') { listeners.delete(fn as (e: MediaQueryListEvent) => void); sync(); }
          real.removeListener(fn);
        },
        dispatchEvent: (ev: Event) => real.dispatchEvent(ev),
      };
      return proxy as unknown as MediaQueryList;
    };
    addEventListener('chort-reduced-motion', () => {
      for (const notify of [...rmProxies]) notify();
    });
  }
  const send = (type: string, detail: object = {}) => {
    if (embedded) parent.postMessage({ type, mountId, ...detail }, parentOrigin);
  };
  const sourceOf = (node: Element) => node.getAttribute('data-chort-src')!;
  const instances = (source: string) => document.querySelectorAll('[data-chort-src="' + CSS.escape(source) + '"]');
  const box = (node: Element) => {
    const { x,y,width,height } = node.getBoundingClientRect();
    return { x,y,width,height };
  };
  // React keeps the fiber on the node and, in development, the component that authored it. The preview transform
  // tags each project component call, so that owner's props name the call site this element was rendered from.
  type Fiber = { alternate?: Fiber | null; return?: Fiber | null; child?: Fiber | null; sibling?: Fiber | null; stateNode?: { current?: Fiber } | null; memoizedProps?: Record<string, unknown>; _debugOwner?: Fiber };
  // React swaps between two copies of a fiber on every update, and a node may point at the old one. The live copy is the one its live parent lists.
  const live = (fiber: Fiber): Fiber => {
    if (!fiber.alternate) return fiber;
    if (!fiber.return) return fiber.stateNode?.current ?? fiber;
    for (let child = live(fiber.return).child; child; child = child.sibling) if (child === fiber || child === fiber.alternate) return child;
    return fiber;
  };
  const ownerOf = (node: Element) => {
    const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'));
    const made = key ? (node as unknown as Record<string, Fiber | undefined>)[key]?._debugOwner : undefined, owner = made && live(made);
    const mark = owner?.memoizedProps?.['data-chort-call'];
    return owner && typeof mark === 'string' ? { owner, mark } : null;
  };
  const callOf = (node: Element, source: string) => {
    const own = ownerOf(node), parts = own && /^(.+)#([a-f0-9]{64})$/.exec(own.mark);
    if (!own || !parts) return undefined;
    // Count live component instances sharing the call.
    const owners = new Set<unknown>();
    for (const peer of instances(source)) {
      const other = ownerOf(peer);
      if (other?.mark === own.mark) owners.add(other.owner);
    }
    return { source: parts[1], hash: parts[2], count: owners.size };
  };
  const styleRules = () => {
    const rules: CSSStyleRule[] = [];
    const collect = (list: CSSRuleList) => {
      for (const rule of list) {
        if (rule instanceof CSSStyleRule) rules.push(rule);
        if (rule instanceof CSSGroupingRule && (!(rule instanceof CSSMediaRule) || matchMedia(rule.conditionText).matches)) collect(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) {
      try { collect(sheet.cssRules); } catch { /* Cross-origin styles remain readable as computed values. */ }
    }
    return rules;
  };
  const matchingStates = (node: Element, selectors: string[]) => {
    const states = new Set<string>();
    for (const selector of selectors) {
      for (const [,state] of selector.matchAll(/\[data-chort-state=["']?(hover|focus-visible|active|disabled)\b/g)) {
        if (states.has(state)) continue;
        // Test only the chosen state, even when several states share a rule.
        try {
          const match = selector.replace(/\[data-chort-state=["']?([\w-]+)["']?\]/g,
            (_, key) => key === state ? ':scope' : ':not(*)');
          if (node.matches(match)) states.add(state);
        } catch { /* browser-specific selector */ }
      }
    }
    if (!node.matches('button,input,select,textarea,summary,a[href],[tabindex],[contenteditable="true"]')) states.delete('focus-visible');
    return states;
  };
  let cropped: Element | undefined;
  let observer: MutationObserver | undefined;
  const inspect = (node: Element, full = true) => {
    const source = sourceOf(node), style = getComputedStyle(node);
    const styles: Record<string,string> = {}, tokens: Record<string,string> = {};
    const tag = node.localName.slice(0,60);
    const layer = { tag, width: innerWidth, height: innerHeight, states: [] as string[] };
    if (full) {
      const props = ['outline-color','outline-width','outline-style','display','flex-direction','width','height','padding','padding-top','padding-right','padding-bottom','padding-left','gap','background-color','border-radius','box-shadow','opacity','font-family','font-size','line-height','color','transform','transition-duration','transition-timing-function'];
      for (const prop of props) styles[prop] = style.getPropertyValue(prop);
      styles['font-weight'] = style.fontWeight;
      for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
        const bg = getComputedStyle(ancestor).backgroundColor;
        if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') { styles.surface = bg; break; }
      }
      // Check authored bindings in the cascade, including inherited typography. A literal of the same colour stays read-only.
      const rules = styleRules();
      const selectors = rules.map(rule => rule.selectorText).filter(s => s.includes('data-chort-state'));
      layer.states = [...matchingStates(node, selectors)];
      const inherited = new Set(['color','font-family','font-size','line-height']);
      if (observer?.takeRecords().length) schedule(); // the page's own changes; the probe's are dropped below, or each inspect would ask for the next
      const shorthand: Record<string,string> = { 'outline-color':'outline','background-color':'background','transition-duration':'transition','transition-timing-function':'transition','font-size':'font','font-family':'font','line-height':'font' };
      for (let owner: Element | null = node; owner; owner = owner.parentElement) {
        if (!(owner instanceof HTMLElement || owner instanceof SVGElement)) continue;
        const candidates = rules.filter(rule => {
          try { return owner!.matches(rule.selectorText); } catch { return false; }
        }).map(rule => rule.style);
        candidates.push(owner.style);
        for (const prop of props) {
          if (tokens[prop] || (owner !== node && !inherited.has(prop))) continue;
          for (const decl of candidates) {
            const value = decl.getPropertyValue(prop) || (shorthand[prop] && decl.getPropertyValue(shorthand[prop]));
            const token = prop === 'outline-color' ? (decl.getPropertyValue('outline-color') || decl.getPropertyValue('outline')).match(/var\(\s*(--[\w-]+)/)?.[1] : value && /^var\(\s*(--[\w-]+)\s*[,)]/.exec(value)?.[1];
            if (!token) continue;
            const prev = owner.style.getPropertyValue(token), priority = owner.style.getPropertyPriority(token);
            const witness = prop.includes('color') ? 'rgb(1 2 3)' : prop === 'font-family' ? 'monospace' : prop.includes('duration') ? '1.337s' : '137px';
            owner.style.setProperty(token,witness,'important');
            if (style.getPropertyValue(prop) !== styles[prop]) tokens[prop] = token;
            if (prev) owner.style.setProperty(token,prev,priority); else owner.style.removeProperty(token);
            if (tokens[prop]) break;
          }
        }
      }
      observer?.takeRecords();
    }
    const child = node.childNodes.length === 1 && node.firstChild?.nodeType === Node.TEXT_NODE ? node.firstChild : null;
    const rawText = child ? (child.textContent ?? '').slice(0,16000) : '';
    const literalHash = full ? node.getAttribute('data-chort-literal') : null;
    const content = full && child ? {value:rawText,expression:node.getAttribute('data-chort-expression')} : undefined;
    const editable = full ? !!literalHash && !!child && rawText.length <= 16000 : undefined;
    let rect = box(node);
    if (cropped === node && rawText.trim()) {
      // A grid cell may be much wider than its label. Centre the visible text in the preview.
      const range = document.createRange();
      range.selectNodeContents(node);
      const ink = range.getBoundingClientRect();
      if (ink.width && ink.height) rect = { x:ink.x-1, y:ink.y-1, width:ink.width+2, height:ink.height+2 };
    }
    return { source, content, layer, ...(full ? { editable, hash: literalHash ?? node.getAttribute('data-chort-hash') ?? undefined, call: callOf(node, source) } : {}), instanceHint: Array.prototype.indexOf.call(instances(source),node), rect, styles, tokens };
  };
  // Comment framing: a press that travels dragMin frame pixels frames an area instead of picking one element.
  let press: { x: number; y: number } | null = null, framing = false, swallowClick = false, dragMin = 6;
  const span = (x1: number, y1: number, x2: number, y2: number) => {
    const left = Math.max(0, Math.min(x1, x2)), top = Math.max(0, Math.min(y1, y2));
    return { x: left, y: top, width: Math.min(innerWidth, Math.max(x1, x2)) - left, height: Math.min(innerHeight, Math.max(y1, y2)) - top };
  };
  // Anchors to the smallest tagged element holding the whole frame, so the area follows that element; inside names the outermost covered sources.
  const frameArea = (r: { x: number; y: number; width: number; height: number }) => {
    let anchor: Element | null = null, best = Infinity;
    const all = document.querySelectorAll('[data-chort-src]'), inside: Element[] = [];
    for (const node of all) {
      const b = node.getBoundingClientRect(), size = b.width * b.height;
      if (b.left <= r.x + 0.5 && b.top <= r.y + 0.5 && b.right >= r.x + r.width - 0.5 && b.bottom >= r.y + r.height - 0.5 && size <= best) { best = size; anchor = node; }
    }
    for (const node of all) {
      const b = node.getBoundingClientRect();
      if (inside.length < 12 && node !== anchor && b.width * b.height > 0 && b.left >= r.x - 0.5 && b.top >= r.y - 0.5 && b.right <= r.x + r.width + 0.5 && b.bottom <= r.y + r.height + 0.5 &&
        !inside.some(el => el.contains(node))) inside.push(node);
    }
    if (!anchor || r.width < 1 || r.height < 1) return send('area', { phase: 'cancel' });
    const detail = inspect(anchor), a = detail.rect;
    send('area', { phase: 'end', ...detail, offset: { x: r.x + r.width - a.x, y: r.y - a.y }, area: {
      x: r.x - a.x, y: r.y - a.y, width: r.width, height: r.height, page: { x: r.x + scrollX, y: r.y + scrollY },
      inside: inside.map(el => ({ source: sourceOf(el), instanceHint: Array.prototype.indexOf.call(instances(sourceOf(el)), el) })),
    } });
  };
  const endFrame = (x: number, y: number) => {
    if (press && framing) { frameArea(span(press.x, press.y, x, y)); swallowClick = true; }
    press = null; framing = false;
  };
  addEventListener('pointercancel', () => {
    if (framing) send('area', { phase: 'cancel' });
    press = null; framing = false;
  }, true);
  let anchors: {id?:string;source:string;instanceHint:number;hash?:string}[] = [];
  let lastPositions = '', lastInspect = '';
  // A save can put another element on an anchor's line. The anchor stays put until the host sends its new line, or this long.
  const HOLD = 4000;
  const seen = new Map<string, { source: string; node: Element; rect: object; lost: number }>();
  const hashOf = (node: Element) => node.getAttribute('data-chort-literal') ?? node.getAttribute('data-chort-hash');
  const waiting = (lost: number) => { if (rawNow() - lost >= HOLD) return false; setTimeout(schedule, HOLD); return true; };
  const positions = () => {
    const nodes = anchors.flatMap(a => {
      const key = a.id ?? a.source + '#' + a.instanceHint, was = seen.get(key), node = instances(a.source)[a.instanceHint];
      if (was && was.source === a.source && a.hash && node !== was.node && (!node || hashOf(node) !== a.hash)) {
        was.lost ||= rawNow();
        if (waiting(was.lost)) return [{ ...a, rect: was.rect }];
      }
      if (!node) return [];
      const rect = box(node);
      seen.set(key, { source: a.source, node, rect, lost: 0 });
      return [{ ...a, rect }];
    });
    const key = JSON.stringify(nodes);
    if (key !== lastPositions) { lastPositions = key; send('positions', { nodes }); }
  };
  const report = (node: Element, always = true) => {
    const detail = inspect(node), key = JSON.stringify(detail);
    if (always || key !== lastInspect) { lastInspect = key; send('inspect', detail); }
  };
  let selectionAnchor: { source:string; instanceHint:number; hash?:string | null } | null = null, selectionLost = 0;
  let lastOutline = '', lastMetrics = '', painted = !embedded;
  let stage = { frame: 0, height: 0, follows: false };
  const reportMetrics = () => {
    if (!painted) return; // a page still loading has the wrong height
    const doc = document.documentElement, root = document.getElementById('root');
    const body = document.body;
    // The page's margins count at every frame height, or its board changes size when it reports again.
    const margins = body ? Math.max(0, body.getBoundingClientRect().top - doc.getBoundingClientRect().top) + (parseFloat(getComputedStyle(body).marginBottom) || 0) : 0;
    const contentHeight = Math.max(body ? Math.ceil(body.scrollHeight + margins) : 0, root ? Math.ceil(root.scrollHeight) : 0);
    // An element stands centred in a full-height stage: its own box plus the stage padding is what its card has to fit.
    const first = location.pathname.startsWith('/__element/') ? root?.firstElementChild : null;
    let own = 0;
    if (first) {
      const height = root!.lastElementChild!.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
      // An h-screen element grows by exactly what the frame grew: adding the padding again would never end.
      const moved = innerHeight - stage.frame, grew = height - stage.height;
      const follows = !stage.frame ? false : moved ? Math.abs(grew - moved) <= 1 : stage.follows && Math.abs(grew) <= 1;
      stage = { frame: innerHeight, height, follows };
      own = follows ? innerHeight : Math.ceil(height + 2 * parseFloat(getComputedStyle(root!).paddingTop));
    }
    const scrollHeight = own || (doc.scrollHeight > window.innerHeight ? doc.scrollHeight : (contentHeight || doc.scrollHeight));
    const scrollWidth = Math.max(doc.scrollWidth, document.body?.scrollWidth ?? 0, root ? Math.ceil(root.scrollWidth) : 0);
    const key = scrollWidth + 'x' + scrollHeight + '@' + innerHeight;
    if (key !== lastMetrics) { lastMetrics = key; send('metrics', { scrollWidth, scrollHeight, frame: innerHeight }); }
  };
  const hasScrollable = (start: Element | null) => {
    const root = document.scrollingElement || document.documentElement;
    for (let cur: Element | null = start; cur; cur = cur.parentElement) {
      const isDoc = cur === root || cur === document.body || cur === document.documentElement;
      const el = isDoc ? root : cur;
      const st = getComputedStyle(el);
      const yOk = (isDoc ? !/(hidden|clip)/.test(st.overflowY) : /(auto|scroll|overlay)/.test(st.overflowY)) && el.scrollHeight > el.clientHeight + 2;
      const xOk = (isDoc ? !/(hidden|clip)/.test(st.overflowX) : /(auto|scroll|overlay)/.test(st.overflowX)) && el.scrollWidth > el.clientWidth + 2;
      if (yOk || xOk) return true;
      if (isDoc) break;
    }
    return false;
  };
  const controls = 'button, [role="button"], [role="switch"], a[href], input, textarea, summary';
  const pickTarget = (el: Element) => {
    const leaf = el.closest('[data-chort-src]');
    if (cursor === 'crosshair') return leaf;
    const control = el.closest(controls) ?? el.closest('label')?.control;
    return control?.hasAttribute('data-chort-src') ? control : leaf;
  };
  const sampleOf = (node: Element, selectors: string[]) => {
    const source = sourceOf(node);
    const sharedRoot = /^src\/components\/(?:chort\/[\w-]+\.astro|(?!chort\/|screens\/|system\/)(?:[\w-]+\/)*[\w-]+\.astro):/.test(source) &&
      !sourceOf(node.parentElement?.closest('[data-chort-src]') ?? document.documentElement)?.startsWith(source.split(':')[0]+':');
    const badge = '.badge, .status, [data-badge], [role="status"]';
    const field = node.matches('input:not([type=hidden],[type=checkbox],[type=radio]),textarea');
    const composite = sharedRoot && !node.matches(badge) &&
      (node.querySelector(badge) || node.children.length > 3 || !node.matches(controls));
    const kind = composite ? 'component' : field ? 'field' : node.matches(badge) ? 'badge'
      : node.matches('summary') ? 'disclosure' : node.matches('a[href]') ? 'link'
      : node.matches('button,[role="button"],[role="switch"]') ? 'button' : null;
    if (!kind || !node.getClientRects().length) return;
    const style = getComputedStyle(node);
    const text = (node.textContent || '').trim().replace(/\s+/g,' ');
    const label = (node.getAttribute('aria-label') || node.getAttribute('placeholder') || text).slice(0,120);
    if (kind === 'badge' && (!label || !node.getBoundingClientRect().width)) return;
    const variant = kind === 'component' ? node.querySelector(badge)?.textContent?.trim()
      : kind === 'badge' ? label : node.getAttribute('data-variant') ||
        (!text && node.querySelector('svg,img') ? 'Icon' : parseFloat(style.borderTopWidth) > 0 ? 'Outline' :
          style.backgroundColor !== 'rgba(0, 0, 0, 0)' ? 'Primary' : 'Plain');
    const states = matchingStates(node, selectors);
    if (kind === 'disclosure') states.add('open');
    return {kind, label, variant:(variant || '').slice(0,80), states:[...states]};
  };
  // The bridge is ready before the page has rendered: a state sent by then has nothing to land on, so it waits for the first render.
  let held: object | null = null;
  const unrendered = () => document.getElementById('root')?.childElementCount === 0;
  const outline = () => {
    since = 0;
    if (held && !unrendered()) { const data = held; held = null; dispatchEvent(new MessageEvent('message', { data, source: parent, origin: parentOrigin })); }
    const selectors = styleRules().map(r => r.selectorText).filter(s => s.includes('data-chort-state'));
    const nodes = [], counts = new Map<string, number>(), depths = new WeakMap<Element,number>();
    for (const node of document.querySelectorAll('[data-chort-src]')) {
      if (nodes.length >= 400) break;
      const source = sourceOf(node), tag = node.localName.slice(0,60);
      const ancestor = node.parentElement?.closest('[data-chort-src]');
      const depth = ancestor ? Math.min(40,(depths.get(ancestor) ?? 0)+1) : 0;
      const instanceHint = counts.get(source) ?? 0;
      const label = (node.getAttribute('aria-label') || node.firstChild?.nodeType === Node.TEXT_NODE && node.firstChild.textContent?.trim() || tag).slice(0,80);
      nodes.push({ source, tag, label, depth, instanceHint, sample: sampleOf(node, selectors) });
      counts.set(source,instanceHint+1); depths.set(node,depth);
    }
    const key = JSON.stringify(nodes);
    if (key !== lastOutline) { lastOutline = key; send('outline',{nodes}); }
    if (selectionAnchor) {
      const next = instances(selectionAnchor.source)[selectionAnchor.instanceHint] ?? null;
      const moved = !!selectionAnchor.hash && next !== selected && (!next || hashOf(next) !== selectionAnchor.hash);
      if (moved) selectionLost ||= rawNow();
      if (!moved || !waiting(selectionLost)) {
        selected = next; selectionLost = 0;
        if (selected) { selectionAnchor.hash = hashOf(selected); report(selected,false); } else { selectionAnchor = null; send('deselect'); }
      }
    }
    positions();
    reportMetrics();
  };
  let timer = 0, since = 0;
  // Waits for 80 quiet ms, but no longer than 400 on a page that never goes quiet.
  const schedule = () => { since ||= rawNow(); clearTimeout(timer); timer = window.setTimeout(outline,Math.max(0,Math.min(80,since+400-rawNow()))); };
  if (embedded) {
    window.open = () => null;
    const linkOf = (e: Event) => {
      for (const n of e.composedPath?.() ?? [e.target]) {
        if (n instanceof Element && n.matches('a[href], a[xlink\\:href], area[href]')) return n;
      }
      return e.target instanceof Element ? e.target.closest('a[href], a[xlink\\:href], area[href]') : null;
    };
    const linkKind = (link: Element, e: Event): 'hash' | 'same-origin' | 'external' => {
      const raw = link.getAttribute('href') ?? link.getAttribute('xlink:href') ?? '';
      const tgt = (link.getAttribute('target') ?? '').toLowerCase();
      const sameFrame = !tgt || tgt === '_self';
      const plain = e.type === 'click' && (!(e instanceof MouseEvent) || (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey));
      if (!plain || !sameFrame || link.hasAttribute('download')) return 'external';
      if (raw.startsWith('#')) return 'hash';
      try {
        const u = new URL(raw, location.href);
        if (u.origin !== location.origin) return 'external';
        return u.hash && u.pathname === location.pathname && u.search === location.search ? 'hash' : 'same-origin';
      } catch { return 'external'; }
    };
    // Prevent board links/forms from navigating the iframe (which hits CSP or drops the bridge) or opening external windows.
    for (const type of ['click','auxclick'] as const) {
      addEventListener(type, e => {
        if (design) return;
        const link = linkOf(e);
        if (link && linkKind(link, e) === 'external') e.preventDefault();
      }, true);
      addEventListener(type, e => {
        if (design || e.defaultPrevented) return;
        const link = linkOf(e);
        if (link && linkKind(link, e) !== 'hash') e.preventDefault();
      });
    }
    addEventListener('submit', e => {
      const method = (e as SubmitEvent).submitter?.getAttribute('formmethod') ?? (e.target as HTMLFormElement | null)?.getAttribute?.('method');
      if (!design && !e.defaultPrevented && method?.toLowerCase() !== 'dialog') e.preventDefault();
    });
    observer = new MutationObserver(schedule);
    observer.observe(document.body,{ childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:['data-chort-src','data-chort-hash','data-chort-literal','aria-label','class','style','open'] });
    new MutationObserver(schedule).observe(document.head,{subtree:true,childList:true,characterData:true});
    new ResizeObserver(schedule).observe(document.body);
    addEventListener('chort:updated',schedule); // a changed prop can leave every watched attribute as it was
    addEventListener('scroll',schedule,true);
    addEventListener('resize',schedule);
    document.addEventListener('DOMContentLoaded',schedule);
    addEventListener('wheel',event => {
      if (!design && wheelPolicy !== 'forward' && !event.ctrlKey && !event.metaKey && hasScrollable(event.target instanceof Element ? event.target : document.scrollingElement)) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
      send('wheel',{ x:event.clientX,y:event.clientY,dx:event.deltaX*unit,dy:event.deltaY*unit,zoom:event.ctrlKey || event.metaKey });
    },{capture:true,passive:false});
    for (const key of ['keydown','keyup'] as const) addEventListener(key,e => {
      if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true]')) return;
      if (e.code !== 'AltLeft' && e.code !== 'AltRight' && e.code !== 'Space') return;
      if (!design && e.code === 'Space' && key === 'keydown' && e.target instanceof Element && e.target.closest('button,a,[role="button"],[role="switch"],[role="tab"],summary')) return;
      if (!e.repeat) send('hold',{ key:e.code === 'Space' ? 'space' : 'alt', down:key === 'keydown' });
      if (design || (e.code === 'Space' && key === 'keydown')) e.preventDefault();
    },true);
    addEventListener('keydown',e => {
      const comment = e.key.toLowerCase() === 'c' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
      if (design || (e.key !== 'Escape' && !comment) || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true]')) return;
      if (comment) send('shortcut', { key: e.key, meta: false, ctrl: false, shift: false, alt: false });
      else send('escape');
    });
  }
  addEventListener('pointermove', event => {
    if (!design) return;
    event.stopImmediatePropagation();
    if (press && !(event.buttons & 1)) endFrame(event.clientX, event.clientY);
    if (press && !framing && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= dragMin) framing = true;
    if (framing && press) { send('area', { phase: 'move', rect: span(press.x, press.y, event.clientX, event.clientY) }); return; }
    const next = event.target instanceof Element ? pickTarget(event.target) : null;
    if (next === target) return;
    target = next;
    if (target) send('hover', inspect(target,false)); else send('leave');
  }, true);
  for (const event of ['pointerover','pointerenter','pointerout','pointerleave','mouseover','mouseenter','mouseout','mouseleave','focusin','focus','focusout','blur']) {
    addEventListener(event, e => {
      if (!design || stepping) return;
      if (event === 'pointerleave' && (e.target === document || e.target === document.documentElement)) { target = null; send('leave'); }
      e.stopImmediatePropagation();
    }, true);
  }
  document.addEventListener('pointerleave',()=>{ target=null; send('leave'); });
  for (const event of ['pointerdown','pointerup','mousedown','mouseup','click','auxclick','dblclick','keydown','keyup','submit']) {
    addEventListener(event, e => {
      if (!design || stepping) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (event === 'pointerdown' && e instanceof PointerEvent) {
        press = cursor === 'crosshair' && e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
        framing = swallowClick = false;
      }
      if (event === 'pointerup' && e instanceof PointerEvent) endFrame(e.clientX, e.clientY);
      if (event === 'click' && swallowClick) { swallowClick = false; return; }
      if (event === 'keydown' && e instanceof KeyboardEvent && e.key === 'Escape' && framing) {
        press = null; framing = false; swallowClick = true;
        send('area', { phase: 'cancel' });
      }
      if (event === 'keydown' && e instanceof KeyboardEvent && !e.repeat) {
        const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
        if (['v','h','c','i','r','p','z','0','Escape'].includes(k)) {
          send('shortcut', { key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey });
        }
        return;
      }
      if ((event === 'click' || event === 'dblclick') && e.target instanceof Element) {
        target = (event === 'dblclick' ? e.target.closest('[data-chort-src]') : pickTarget(e.target)) ?? (cursor === 'crosshair' ? document.querySelector('[data-chort-src]') : null);
        selected = target;
        if (!target) return;
        const detail = inspect(target);
        const offset = e instanceof MouseEvent ? {x:e.clientX-detail.rect.x, y:e.clientY-detail.rect.y} : undefined;
        const pick = {...detail, offset};
        selectionAnchor = {source:pick.source,instanceHint:pick.instanceHint,hash:hashOf(target)}; selectionLost = 0;
        if (event === 'click') send('selection',pick);
        else {
          const hash = target.getAttribute('data-chort-literal'), text = target.textContent ?? '';
          const editable = !!hash && target.childNodes.length === 1 && target.firstChild?.nodeType === Node.TEXT_NODE && !!text.trim() && text.length <= 16000;
          send('dblclick',{ ...pick, text:text.slice(0,16000), editable });
        }
      }
    }, true);
  }
  const owned = new WeakSet<Animation>();
  const playback = () => {
    for (const anim of document.getAnimations()) {
      if (anim.playbackRate !== speed) anim.playbackRate = speed;
      if (paused && anim.playState === 'running') { anim.pause(); owned.add(anim); }
      if (!paused && owned.delete(anim)) anim.play();
    }
  };
  const flushRaf = () => {
    const queued = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [id, cb] of queued) scheduleRaf(id, cb);
  };
  let frame = 0;
  const tick = () => { playback(); frame = paused || speed !== 1 ? rawRaf(tick) : 0; };
  addEventListener('message', event => {
    if (!embedded || event.source !== parent || event.origin !== parentOrigin) return;
    const m = event.data;
    if (!m || typeof m !== 'object' || m.mountId !== mountId) return;
    if ((m.type === 'state' || m.type === 'steps') && unrendered()) { held = m; return; }
    if (m.type === 'specimen' && typeof m.source === 'string' && Number.isSafeInteger(m.instanceHint)) {
      let done = false;
      const finish = (target: Element | undefined) => {
        if (done) return;
        done = true;
        if (target) {
          selected = target;
          if (m.crop) {
            // Preserve the board's media queries and ancestor styles for ordinary layers.
            cropped = target;
            target.setAttribute('data-chort-specimen', '');
            target.scrollIntoView({block:'center', inline:'center', behavior:'instant'});
            send('specimen-ready');
            report(target);
            return;
          }
          const wrapper = target.matches('input,textarea') ? target.closest('label')
            : target.matches('summary') ? target.closest('details') : null;
          (wrapper ?? target).setAttribute('data-chort-specimen', '');
        }
        const style = document.createElement('style');
        style.textContent =
          'html,body{overflow:hidden!important}body{margin:0!important;box-sizing:border-box!important;padding:8px!important;min-height:100vh!important;display:grid!important;grid-template-columns:minmax(0,1fr)!important;place-items:safe center!important}' +
          'body *:has([data-chort-specimen]){display:contents!important}' +
          'body *:not([data-chort-specimen],[data-chort-specimen] *,:has([data-chort-specimen])){display:none!important}' +
          '[data-chort-specimen]{max-width:100%!important;min-width:0!important;margin:0!important}' +
          'label[data-chort-specimen]{width:100%!important;display:flex!important;gap:8px!important;padding-inline:8px!important}' +
          'label[data-chort-specimen] input{position:static!important;opacity:1!important;min-width:0!important}' +
          'body:not(:has([data-chort-specimen]))::after{content:"No rendered instance";font:13px system-ui}';
        document.head.append(style);
        send('specimen-ready');
        if (target) report(target);
      };
      const show = async () => {
        const find = () => instances(m.source)[m.instanceHint];
        // Wait for any held board setup (e.g. lazy React screens) before deciding an instance is missing.
        if (pending.size) await host.__chortReady?.();
        const first = find();
        if (first) return finish(first);
        const stopAt = rawNow() + 4000;
        const waitMutation = () => new Promise<void>(resolve => {
          const check = () => { if (done || find() || pending.size || rawNow() >= stopAt) { mo.disconnect(); clearTimeout(t); resolve(); } };
          const mo = new MutationObserver(check);
          mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-chort-src', 'data-chort-ready'] });
          const t = setTimeout(check, Math.max(0, stopAt - rawNow()));
          check();
        });
        while (!done && !find() && rawNow() < stopAt) {
          if (pending.size) { await host.__chortReady?.(); if (find()) break; }
          if (!document.getElementById('root') && document.documentElement.dataset.chortReady === 'true' && !pending.size) break;
          await waitMutation();
        }
        finish(find());
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void show(); }, {once:true});
      else void show();
    }
    if (m.type === 'mode' && ['design','interact'].includes(m.mode)) {
      freeze(m.mode === 'design' && m.cursor === 'crosshair');
      setMode(m.mode === 'design');
      wheelPolicy = m.wheel === 'forward' ? 'forward' : 'auto';
      cursor = m.cursor === 'crosshair' ? 'crosshair' : 'default';
      document.documentElement.dataset.chortCursor = cursor;
      if (Number.isFinite(m.drag) && m.drag > 0) dragMin = Math.min(200, m.drag);
      target = null;
    }
    if (m.type === 'area' && m.rect && ['x','y','width','height'].every(k => Number.isFinite(m.rect[k]))) frameArea(span(m.rect.x, m.rect.y, m.rect.x + m.rect.width, m.rect.y + m.rect.height));
    if (m.type === 'select' && typeof m.source === 'string') {
      selected = instances(m.source)[m.instanceHint] ?? null;
      if (selected) { selectionAnchor = {source:m.source,instanceHint:m.instanceHint,hash:hashOf(selected)}; selectionLost = 0; selected.scrollIntoView({block:'nearest',inline:'nearest'}); send('selection',inspect(selected)); }
    }
    if (m.type === 'moved' && selectionAnchor?.source === m.from && typeof m.source === 'string') {
      selectionAnchor = { source: m.source, instanceHint: selectionAnchor!.instanceHint };
      schedule();
    }
    if (m.type === 'anchors' && Array.isArray(m.nodes)) { anchors = m.nodes; lastPositions = ''; positions(); }
    if (m.type === 'replay') {
      const prevRm = effectiveReducedMotion();
      playing = true;
      document.documentElement.dataset.chortPlaying = 'true';
      if (effectiveReducedMotion() !== prevRm) notifyReducedMotion();
      if (paused) { virtNow(); paused = false; flushRaf(); rawCaf(frame); tick(); }
      dispatchEvent(new Event('chort-replay'));
    }
    if (m.type === 'playback' && typeof m.paused === 'boolean' && [1,0.5,0.25,0.1].includes(m.speed)) {
      virtNow();
      const wasPaused = paused;
      paused = m.paused; speed = m.speed;
      if (wasPaused && !paused) flushRaf();
      host.__chortMotion?.(paused, speed);
      dispatchEvent(new CustomEvent('chort-playback', { detail: { paused, speed } }));
      rawCaf(frame); tick();
    }
    if (m.type === 'reducedMotion' && typeof m.value === 'boolean') {
      reducedMotion = m.value;
      if (reducedMotion) document.documentElement.dataset.chortReducedMotion = 'true';
      else delete document.documentElement.dataset.chortReducedMotion;
      dispatchEvent(new Event('chort-reduced-motion'));
    }
    if (m.type === 'state' && ['hover','focus-visible','active','open','disabled','rest'].includes(m.state)) {
      stepRun++;
      for (const item of forcedList) {
        item.el.removeAttribute('data-chort-state');
        if (!item.hadOpen) item.el.removeAttribute('open');
        if (!item.hadDisabled) item.el.removeAttribute('disabled');
      }
      forcedList = [];
      const scopeRoot = document.getElementById('root') || document.body;
      const targets: Element[] = m.scope === 'stage'
        ? [...scopeRoot.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="switch"], [role="tab"]')]
        : ((selected?.isConnected ? selected : target) ? [(selected?.isConnected ? selected : target)!] : []);
      if (m.state !== 'rest') {
        for (const candidate of targets) {
          const el = m.state === 'open' && candidate.matches('summary') ? candidate.closest('details') ?? candidate : candidate;
          const hadOpen = el.hasAttribute('open'), hadDisabled = el.hasAttribute('disabled');
          el.setAttribute('data-chort-state', m.state);
          if (m.state === 'open' && !hadOpen) el.setAttribute('open','');
          if (m.state === 'disabled' && !hadDisabled && /^(button|input|select|textarea|fieldset)$/.test(el.localName)) el.setAttribute('disabled','');
          forcedList.push({ el, hadOpen, hadDisabled });
        }
      }
      const primary = selected?.isConnected ? selected : targets[0];
      if (primary) rawRaf(()=>{ if (primary.isConnected) report(primary); });
    }
    if (m.type === 'steps' && Array.isArray(m.steps)) {
      const run = ++stepRun;
      for (const item of forcedList) {
        item.el.removeAttribute('data-chort-state');
        if (!item.hadOpen) item.el.removeAttribute('open');
        if (!item.hadDisabled) item.el.removeAttribute('disabled');
      }
      forcedList = [];
      dispatchEvent(new Event('chort-replay'));
      const runSteps = async () => {
        const steps = m.steps as Record<string, string | number>[];
        const start = rawNow();
        for (const step of steps) {
          if (run !== stepRun) return;
          if (typeof step.at === 'number') {
            const wait = Math.max(0, step.at - (rawNow() - start));
            if (wait > 0) await new Promise(r => setTimeout(r, wait));
            if (run !== stepRun) return;
            continue;
          }
          if (typeof step.key === 'string') {
            stepping = true;
            try { (document.activeElement || document.body)?.dispatchEvent(new KeyboardEvent('keydown', { key: step.key, bubbles: true })); }
            finally { stepping = false; }
            continue;
          }
          const sel = (step.click ?? step.hover ?? step.focus) as string | undefined;
          if (!sel) continue;
          let el: Element | null = null;
          for (let tries = 0; tries < 6 && !el; tries++) {
            try { el = document.querySelector(sel); } catch { break; }
            if (!el) await new Promise(r => rawRaf(() => r(undefined)));
            if (run !== stepRun) return;
          }
          if (!el) continue;
          if (step.click) {
            stepping = true;
            try { (el as HTMLElement).click?.(); } finally { stepping = false; }
          } else if (step.hover) {
            el.setAttribute('data-chort-state', 'hover');
            forcedList.push({ el, hadOpen: el.hasAttribute('open'), hadDisabled: el.hasAttribute('disabled') });
          } else if (step.focus) {
            stepping = true;
            try { (el as HTMLElement).focus?.(); } finally { stepping = false; }
            el.setAttribute('data-chort-state', 'focus-visible');
            forcedList.push({ el, hadOpen: el.hasAttribute('open'), hadDisabled: el.hasAttribute('disabled') });
          }
        }
        if (run === stepRun) schedule();
      };
      rawRaf(() => { void runSteps(); });
    }
  });
  send('ready');
  if (!embedded) return;
  outline();
  // The editor keeps the board's picture up until the page is drawn: rendered, with its fonts and first images in.
  const wait = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
  const rendered = () => document.documentElement.dataset.chortReady === 'true';
  void (async () => {
    for (let i = 0; i < 200 && !rendered(); i++) await wait(50);
    await Promise.race([wait(3000), (async () => {
      if (document.readyState !== 'complete') await new Promise(done => addEventListener('load', done, { once: true }));
      document.body.getBoundingClientRect(); // layout is what asks for the fonts
      await document.fonts.ready;
      await Promise.all([...document.images].filter(image => !image.complete && image.getBoundingClientRect().top < innerHeight).map(image => image.decode().catch(() => {})));
      await new Promise(done => rawRaf(() => rawRaf(done)));
    })()]);
    painted = true;
    reportMetrics();
    send('painted');
    // Parts that load late (a lazy editor, a 3D view) have arrived once nothing was added or fetched for a while.
    let last = rawNow();
    const start = last, touch = () => { last = rawNow(); };
    const dom = new MutationObserver(touch), net = new PerformanceObserver(touch);
    dom.observe(document.body, { childList: true, subtree: true });
    net.observe({ type: 'resource' });
    while (rawNow() - last < 500 && rawNow() - start < 6000) await wait(100);
    dom.disconnect(); net.disconnect();
    send('settled');
  })();
}
