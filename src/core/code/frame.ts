// A same-origin frame document can receive a fresh, exact frame-src policy after
// the editor has loaded. The inner project never shares the editor origin.
export function mountFrame() {
  const params = new URLSearchParams(location.search);
  const target = new URL(params.get('url')!);
  const boardId = target.pathname.replace(/^\/__(?:board|element|component)\//, '');
  const file = params.get('file'), mountId = params.get('mountId') || crypto.randomUUID();
  const specimen = params.get('specimen');
  const crop = !!specimen && params.has('crop');
  const instanceHint = Number(params.get('instance') ?? 0);
  target.searchParams.set('mountId',mountId);
  target.searchParams.set('parent',location.origin);
  const open = (hidden: boolean) => {
    const el = document.createElement('iframe');
    el.setAttribute('sandbox','allow-scripts allow-same-origin');
    el.title = boardId;
    el.style.cssText = 'position:fixed;inset:0;border:0;width:100%;height:100%';
    if (hidden) el.style.opacity = '0';
    el.src = target.href;
    document.body.append(el);
    return el;
  };
  // A page that must reload loads again in a hidden frame, and takes over once it has painted. A reload in place goes blank first.
  let frame: HTMLIFrameElement, next: HTMLIFrameElement | null = null, held: any[] = [];
  const swap = () => {
    if (!next) return;
    const ready = held;
    frame.remove(); frame = next; next = null; held = [];
    if (!specimen) frame.style.opacity = '';
    ready.forEach(receive);
  };
  const reload = () => {
    next?.remove(); held = [];
    const el = next = open(true);
    // An error page has no bridge, so it never says it painted.
    el.addEventListener('load', () => setTimeout(() => { if (next === el && !held.length) swap(); }, 2000), { once: true });
  };
  const styleMap = (o: unknown) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length <= 48 &&
    Object.entries(o).every(([k,v]) => k.length <= 100 && typeof v === 'string' && v.length < 2000);
  const short = (s: unknown, limit: number) => typeof s === 'string' && s.length <= limit;
  const anchor = (a: Record<string,unknown>) => !!a && typeof a.source === 'string' && a.source.length <= 1100 && /^.+\.(?:jsx|tsx|astro):[1-9]\d*:[1-9]\d*$/.test(a.source) &&
    typeof a.instanceHint === 'number' && Number.isSafeInteger(a.instanceHint) && a.instanceHint >= 0;
  const rect = (r: Record<string,unknown>) => !!r && ['x','y','width','height'].every(k => Number.isFinite(r[k]));
  const states = (list: unknown) => Array.isArray(list) && list.length <= 5 &&
    list.every(s => typeof s === 'string' && ['hover','focus-visible','active','open','disabled'].includes(s));
  const nodes = (n: unknown, valid: (v: any) => boolean) => Array.isArray(n) && n.length <= 400 && n.every(valid);
  const specimenTo = (el: HTMLIFrameElement) => {
    if (specimen && anchor({source:specimen, instanceHint})) {
      el.contentWindow?.postMessage({ type: 'specimen', mountId, source: specimen, instanceHint, crop }, target.origin);
    }
  };
  const receive = (m: any) => {
    switch (m.type) {
      case 'specimen-ready':
        if (!specimen) return;
        frame.style.opacity = '1';
        break;
      case 'ready':
        specimenTo(frame);
        break;
      case 'painted': case 'settled': case 'leave': case 'deselect': case 'escape': break;
      case 'metrics': if (!Number.isFinite(m.scrollWidth) || !Number.isFinite(m.scrollHeight)) return; break;
      case 'hold': if (!['alt','space'].includes(m.key) || typeof m.down !== 'boolean') return; break;
      case 'shortcut':
        if (typeof m.key !== 'string' || !['v','h','c','i','r','p','z','0','Escape'].includes(m.key.length === 1 ? m.key.toLowerCase() : m.key) ||
            ![m.meta,m.ctrl,m.shift,m.alt].every(v => typeof v === 'boolean')) return;
        break;
      case 'wheel': if (![m.x,m.y,m.dx,m.dy].every(Number.isFinite) || typeof m.zoom !== 'boolean') return; break;
      case 'positions': if (!nodes(m.nodes,n => anchor(n) && rect(n.rect))) return; break;
      case 'outline':
        if (!nodes(m.nodes,n => anchor(n) && short(n.tag,60) && short(n.label,80) && Number.isInteger(n.depth) && n.depth >= 0 && n.depth <= 40 &&
          (n.sample === undefined || n.sample && ['button','field','component','badge','disclosure','link'].includes(n.sample.kind) &&
            short(n.sample.label,120) && short(n.sample.variant,80) && states(n.sample.states)))) return;
        break;
      case 'area': {
        if (m.phase === 'move' && rect(m.rect) || m.phase === 'cancel') break;
        const a = m.area;
        if (m.phase !== 'end' || !a || !rect(a) || !(a.width > 0 && a.height > 0) || !a.page || !Number.isFinite(a.page.x) || !Number.isFinite(a.page.y) ||
            !Array.isArray(a.inside) || a.inside.length > 12 || !a.inside.every(anchor)) return;
      }
      // An ended frame carries the anchor element's pick, checked below.
      // falls through
      case 'dblclick': case 'selection': case 'hover': case 'inspect':
        if (!anchor(m) || !rect(m.rect) || !styleMap(m.styles) || !styleMap(m.tokens)) return;
        if (m.layer !== undefined && (!m.layer || !short(m.layer.tag,60) || !states(m.layer.states) ||
          ![m.layer.width,m.layer.height].every(n => Number.isInteger(n) && n > 0 && n <= 32768))) return;
        if (m.offset !== undefined && (!m.offset || !Number.isFinite(m.offset.x) || !Number.isFinite(m.offset.y))) return;
        if (m.content !== undefined && (!m.content || !short(m.content.value,16000) || !(m.content.expression === null || short(m.content.expression,240)))) return;
        if (m.editable !== undefined && typeof m.editable !== 'boolean') return;
        if (m.hash !== undefined && m.hash !== null && !(typeof m.hash === 'string' && /^[a-f0-9]{64}$/.test(m.hash))) return;
        if (m.call !== undefined && !(m.call && anchor({ source: m.call.source, instanceHint: 0 }) && typeof m.call.hash === 'string' && /^[a-f0-9]{64}$/.test(m.call.hash) &&
            Number.isSafeInteger(m.call.count) && m.call.count >= 1)) return;
        if (m.type === 'dblclick' && (!short(m.text,16000) || typeof m.editable !== 'boolean' ||
            (m.editable && !(typeof m.hash === 'string' && /^[a-f0-9]{64}$/.test(m.hash))))) return;
        if (m.type === 'selection') void fetch('/api/code/selection',{ method:'POST', headers:{'content-type':'application/json'},
          body:JSON.stringify({file,boardId,source:m.source,instanceHint:m.instanceHint,rect:m.rect,hash:m.hash,call:m.call}) }).catch(()=>{});
        break;
      default: return;
    }
    if (parent !== window) parent.postMessage(m,location.origin);
  };
  addEventListener('message', e => {
    const m = e.data;
    if (!m || typeof m !== 'object' || m.mountId !== mountId) return;
    const fresh = !!next && e.source === next.contentWindow;
    if ((fresh || e.source === frame.contentWindow) && e.origin === target.origin) {
      if (m.type === 'reload') reload();
      else if (!fresh) receive(m);
      else {
        if (m.type !== 'painted') held.push(m);
        if (m.type === 'ready') specimenTo(next!);
        if (m.type === (specimen ? 'specimen-ready' : 'painted')) swap();
      }
    } else if (e.source === parent && parent !== window && e.origin === location.origin &&
        (m.type === 'replay' || m.type === 'mode' && ['design','interact'].includes(m.mode) && (m.wheel === undefined || m.wheel === 'auto' || m.wheel === 'forward') && (m.cursor === undefined || m.cursor === 'default' || m.cursor === 'crosshair') && (m.drag === undefined || Number.isFinite(m.drag)) ||
        m.type === 'area' && rect(m.rect) ||
        m.type === 'select' && anchor(m) || m.type === 'anchors' && nodes(m.nodes,anchor) ||
        m.type === 'playback' && typeof m.paused === 'boolean' && [1,0.5,0.25,0.1].includes(m.speed) ||
        m.type === 'reducedMotion' && typeof m.value === 'boolean' ||
        m.type === 'state' && ['rest','hover','active','focus-visible','open','disabled'].includes(m.state) && (m.scope === undefined || m.scope === 'stage') ||
        m.type === 'steps' && Array.isArray(m.steps) && m.steps.length <= 32 && m.steps.every((s: unknown) => {
          if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
          const entries = Object.entries(s);
          if (entries.length !== 1) return false;
          const [k, v] = entries[0];
          return (['hover','click','focus'].includes(k) && typeof v === 'string' && v.length > 0 && v.length <= 512) ||
            (k === 'key' && typeof v === 'string' && v.length > 0 && v.length <= 40) ||
            (k === 'at' && typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10000);
        }))) {
      frame.contentWindow?.postMessage(m,target.origin);
    }
  });
  frame = open(!!specimen);
}

export function frameTarget(url: URL, origins: string[]) {
  try {
    const target = new URL(url.searchParams.get('url') ?? '');
    return origins.includes(target.origin) && /^\/__(?:board|element|component)\/[\w-]+$/.test(target.pathname) && !target.username && !target.password ? target : null;
  } catch { return null; }
}
