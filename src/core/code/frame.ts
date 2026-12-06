// A same-origin frame document can receive a fresh, exact frame-src policy after
// the editor has loaded. The inner project never shares the editor origin.
export function mountFrame() {
  const params = new URLSearchParams(location.search);
  const target = new URL(params.get('url')!);
  const boardId = target.pathname.replace(/^\/__(?:board|element)\//, '');
  const file = params.get('file'), mountId = params.get('mountId') || crypto.randomUUID();
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox','allow-scripts allow-same-origin');
  frame.title = boardId;
  frame.style.cssText = 'position:fixed;inset:0;border:0;width:100%;height:100%';
  const styleMap = (o: unknown) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length <= 48 &&
    Object.entries(o).every(([k,v]) => k.length <= 100 && typeof v === 'string' && v.length < 2000);
  const short = (s: unknown, limit: number) => typeof s === 'string' && s.length <= limit;
  const anchor = (a: Record<string,unknown>) => !!a && typeof a.source === 'string' && a.source.length <= 1100 && /^.+\.(?:jsx|tsx):[1-9]\d*:[1-9]\d*$/.test(a.source) &&
    typeof a.instanceHint === 'number' && Number.isSafeInteger(a.instanceHint) && a.instanceHint >= 0;
  const rect = (r: Record<string,unknown>) => !!r && ['x','y','width','height'].every(k => Number.isFinite(r[k]));
  const nodes = (n: unknown, valid: (v: any) => boolean) => Array.isArray(n) && n.length <= 400 && n.every(valid);
  addEventListener('message', e => {
    const m = e.data;
    if (!m || typeof m !== 'object' || m.mountId !== mountId) return;
    if (e.source === frame.contentWindow && e.origin === target.origin) {
      switch (m.type) {
        case 'ready': case 'leave': case 'deselect': case 'escape': break;
        case 'metrics': if (!Number.isFinite(m.scrollWidth) || !Number.isFinite(m.scrollHeight)) return; break;
        case 'hold': if (!['alt','space'].includes(m.key) || typeof m.down !== 'boolean') return; break;
        case 'wheel': if (![m.x,m.y,m.dx,m.dy].every(Number.isFinite) || typeof m.zoom !== 'boolean') return; break;
        case 'positions': if (!nodes(m.nodes,n => anchor(n) && rect(n.rect))) return; break;
        case 'outline':
          if (!nodes(m.nodes,n => anchor(n) && short(n.tag,60) && short(n.label,80) && Number.isInteger(n.depth) && n.depth >= 0 && n.depth <= 40)) return;
          break;
        case 'dblclick': case 'selection': case 'hover': case 'inspect':
          if (!anchor(m) || !rect(m.rect) || !styleMap(m.styles) || !styleMap(m.tokens)) return;
          if (m.offset !== undefined && (!m.offset || !Number.isFinite(m.offset.x) || !Number.isFinite(m.offset.y))) return;
          if (m.content !== undefined && (!m.content || !short(m.content.value,16000) || !(m.content.expression === null || short(m.content.expression,240)))) return;
          if (m.editable !== undefined && typeof m.editable !== 'boolean') return;
          if (m.hash !== undefined && m.hash !== null && !(typeof m.hash === 'string' && /^[a-f0-9]{64}$/.test(m.hash))) return;
          if (m.type === 'dblclick' && (!short(m.text,16000) || typeof m.editable !== 'boolean' ||
              (m.editable && !(typeof m.hash === 'string' && /^[a-f0-9]{64}$/.test(m.hash))))) return;
          if (m.type === 'selection') void fetch('/api/code/selection',{ method:'POST', headers:{'content-type':'application/json'},
            body:JSON.stringify({file,boardId,source:m.source,instanceHint:m.instanceHint}) }).catch(()=>{});
          break;
        default: return;
      }
      if (parent !== window) parent.postMessage(m,location.origin);
    } else if (e.source === parent && parent !== window && e.origin === location.origin &&
        (m.type === 'replay' || m.type === 'mode' && ['design','interact'].includes(m.mode) && (m.wheel === undefined || m.wheel === 'auto' || m.wheel === 'forward') ||
        m.type === 'select' && anchor(m) || m.type === 'anchors' && nodes(m.nodes,anchor) ||
        m.type === 'playback' && typeof m.paused === 'boolean' && [1,0.5,0.25,0.1].includes(m.speed) ||
        m.type === 'reducedMotion' && typeof m.value === 'boolean' ||
        m.type === 'state' && ['rest','hover','active','focus-visible','open','disabled'].includes(m.state) && (m.scope === undefined || m.scope === 'stage'))) {
      frame.contentWindow?.postMessage(m,target.origin);
    }
  });
  target.searchParams.set('mountId',mountId);
  target.searchParams.set('parent',location.origin);
  frame.src = target.href;
  document.body.append(frame);
}

export function frameTarget(url: URL, origins: string[]) {
  try {
    const target = new URL(url.searchParams.get('url') ?? '');
    return origins.includes(target.origin) && /^\/__(?:board|element)\/[\w-]+$/.test(target.pathname) && !target.username && !target.password ? target : null;
  } catch { return null; }
}
