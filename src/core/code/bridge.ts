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
  const inspect = (node: Element, full = true) => {
    const source = sourceOf(node), style = getComputedStyle(node);
    const styles: Record<string,string> = {}, tokens: Record<string,string> = {};
    if (full) {
      const props = ['display','flex-direction','width','height','padding','padding-top','padding-right','padding-bottom','padding-left','gap','background-color','border-radius','box-shadow','opacity','font-family','font-size','line-height','color','transform','transition-duration','transition-timing-function'];
      for (const prop of props) styles[prop] = style.getPropertyValue(prop);
      styles['font-weight'] = style.fontWeight;
      for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
        const bg = getComputedStyle(ancestor).backgroundColor;
        if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') { styles.surface = bg; break; }
      }
      // Check authored bindings in the cascade, including inherited typography. A literal of the same colour stays read-only.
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
      const inherited = new Set(['color','font-family','font-size','line-height']);
      const shorthand: Record<string,string> = { 'background-color':'background','transition-duration':'transition','transition-timing-function':'transition','font-size':'font','font-family':'font','line-height':'font' };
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
            const token = value && /^var\(\s*(--[\w-]+)\s*[,)]/.exec(value)?.[1];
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
    }
    const child = node.childNodes.length === 1 && node.firstChild?.nodeType === Node.TEXT_NODE ? node.firstChild : null;
    const rawText = child ? (child.textContent ?? '').slice(0,16000) : '';
    const literalHash = full ? node.getAttribute('data-chort-literal') : null;
    const content = full && child ? {value:rawText,expression:node.getAttribute('data-chort-expression')} : undefined;
    const editable = full ? !!literalHash && !!child && rawText.length <= 16000 : undefined;
    return { source, content, ...(full ? { editable, hash: literalHash ?? undefined } : {}), instanceHint: Array.prototype.indexOf.call(instances(source),node), rect: box(node), styles, tokens };
  };
  let anchors: {source:string;instanceHint:number}[] = [];
  const positions = () => send('positions', { nodes: anchors.flatMap(a => {
    const node = instances(a.source)[a.instanceHint];
    return node ? [{ ...a, rect: box(node) }] : [];
  }) });
  let selectionAnchor: { source:string; instanceHint:number } | null = null;
  let lastOutline = '', lastMetrics = '';
  const reportMetrics = () => {
    const doc = document.documentElement, root = document.getElementById('root');
    const contentHeight = Math.max(document.body?.scrollHeight ?? 0, root ? Math.ceil(root.scrollHeight) : 0);
    const scrollHeight = doc.scrollHeight > window.innerHeight ? doc.scrollHeight : (contentHeight || doc.scrollHeight);
    const scrollWidth = Math.max(doc.scrollWidth, document.body?.scrollWidth ?? 0, root ? Math.ceil(root.scrollWidth) : 0);
    const key = scrollWidth + 'x' + scrollHeight;
    if (key !== lastMetrics) { lastMetrics = key; send('metrics', { scrollWidth, scrollHeight }); }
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
  const outline = () => {
    const nodes = [], counts = new Map<string, number>(), depths = new WeakMap<Element,number>();
    for (const node of document.querySelectorAll('[data-chort-src]')) {
      if (nodes.length >= 400) break;
      const source = sourceOf(node), tag = node.localName.slice(0,60);
      const ancestor = node.parentElement?.closest('[data-chort-src]');
      const depth = ancestor ? Math.min(40,(depths.get(ancestor) ?? 0)+1) : 0;
      const instanceHint = counts.get(source) ?? 0;
      const label = (node.getAttribute('aria-label') || node.firstChild?.nodeType === Node.TEXT_NODE && node.firstChild.textContent?.trim() || tag).slice(0,80);
      nodes.push({ source, tag, label, depth, instanceHint });
      counts.set(source,instanceHint+1); depths.set(node,depth);
    }
    const key = JSON.stringify(nodes);
    if (key !== lastOutline) { lastOutline = key; send('outline',{nodes}); }
    if (selectionAnchor) {
      selected = instances(selectionAnchor.source)[selectionAnchor.instanceHint] ?? null;
      if (selected) send('inspect',inspect(selected)); else { selectionAnchor = null; send('deselect'); }
    }
    positions();
    reportMetrics();
  };
  let timer = 0;
  const schedule = () => { clearTimeout(timer); timer = window.setTimeout(outline,80); };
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
    new MutationObserver(schedule).observe(document.body,{ childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:['data-chort-src','aria-label','class','style','open'] });
    new MutationObserver(schedule).observe(document.head,{subtree:true,childList:true,characterData:true});
    new ResizeObserver(schedule).observe(document.body);
    addEventListener('scroll',schedule,true);
    addEventListener('resize',schedule);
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
      if (design || e.key !== 'Escape' || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true]')) return;
      send('escape');
    });
  }
  addEventListener('pointermove', event => {
    if (!design) return;
    event.stopImmediatePropagation();
    const next = event.target instanceof Element ? event.target.closest('[data-chort-src]') : null;
    if (next === target) return;
    target = next;
    if (target) send('hover', inspect(target,false)); else send('leave');
  }, true);
  for (const event of ['pointerover','pointerenter','pointerout','pointerleave','mouseover','mouseenter','mouseout','mouseleave','focusin','focus']) {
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
      if (event === 'keydown' && e instanceof KeyboardEvent && !e.repeat) {
        const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
        if (['v','h','c','i','r','p','z','0','Escape'].includes(k)) {
          send('shortcut', { key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey });
        }
        return;
      }
      if ((event === 'click' || event === 'dblclick') && e.target instanceof Element) {
        target = e.target.closest('[data-chort-src]') ?? (cursor === 'crosshair' ? document.querySelector('[data-chort-src]') : null);
        selected = target;
        if (!target) return;
        const detail = inspect(target);
        const offset = e instanceof MouseEvent ? {x:e.clientX-detail.rect.x, y:e.clientY-detail.rect.y} : undefined;
        const pick = {...detail, offset};
        selectionAnchor = {source:pick.source,instanceHint:pick.instanceHint};
        if (event === 'click') send('selection',pick);
        else {
          const hash = target.getAttribute('data-chort-literal'), text = target.textContent ?? '';
          const editable = !!hash && target.childNodes.length === 1 && target.firstChild?.nodeType === Node.TEXT_NODE && !!text.trim() && text.length <= 16000;
          send('dblclick',{ ...pick, text:text.slice(0,16000), editable, hash });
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
    if (m.type === 'mode' && ['design','interact'].includes(m.mode)) {
      setMode(m.mode === 'design');
      wheelPolicy = m.wheel === 'forward' ? 'forward' : 'auto';
      cursor = m.cursor === 'crosshair' ? 'crosshair' : 'default';
      document.documentElement.dataset.chortCursor = cursor;
      target = null;
    }
    if (m.type === 'select' && typeof m.source === 'string') {
      selected = instances(m.source)[m.instanceHint] ?? null;
      if (selected) { selectionAnchor = {source:m.source,instanceHint:m.instanceHint}; selected.scrollIntoView({block:'nearest',inline:'nearest'}); send('selection',inspect(selected)); }
    }
    if (m.type === 'anchors' && Array.isArray(m.nodes)) { anchors = m.nodes; positions(); }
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
        for (const el of targets) {
          const hadOpen = el.hasAttribute('open'), hadDisabled = el.hasAttribute('disabled');
          el.setAttribute('data-chort-state', m.state);
          if (m.state === 'open' && !hadOpen) el.setAttribute('open','');
          if (m.state === 'disabled' && !hadDisabled && /^(button|input|select|textarea|fieldset)$/.test(el.localName)) el.setAttribute('disabled','');
          forcedList.push({ el, hadOpen, hadDisabled });
        }
      }
      const primary = selected?.isConnected ? selected : targets[0];
      if (primary) rawRaf(()=>{ if (primary.isConnected) send('inspect',inspect(primary)); });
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
  if (embedded) outline();
}
