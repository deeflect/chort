// Ported from design/mark/motion/glyph.js (the source of truth): data imported instead of window.GLYPH_DATA,
// exported instead of window.Glyph, and the frame loop only runs while a glyph is mounted.
// @ts-nocheck
import data from './data.ts';

// Morphing status glyph. A state is a set of outlines. On a change the outlines swirl into a ball and the
// next state unrolls from it; a loop per state keeps the points moving in between.
// Glyph.mount(el, { state, size, fit, enter }) returns { set(state) }.
const D = data, S = {}, RAD = Math.PI / 180, TAU = Math.PI * 2;
const sm = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const still = matchMedia("(prefers-reduced-motion: reduce)");

// Per state: breathe [amount, seconds], sway [degrees, seconds], then what the prop does. `zone` marks face
// lines that belong to a prop drawn over the head: a circle [x, y, radius] or a box [x0, y0, x1, y1].
const MOTION = {
  idle: { br: [0.012, 3.4], sw: [0.9, 5.3], blink: 1 },
  working: { br: [0.012, 1.7], sw: [0.6, 2.9], flame: 1, blink: 1 },
  reading: { br: [0.01, 3.4], sw: [1.3, 2.8], bob: [0, 5, 2.8], blink: 1, zone: [180, 645, 720, 941] },
  drawing: { br: [0.01, 2.6], sw: [0.7, 0.84], rot: [4.5, 0.42], bob: [3, 4, 0.42], blink: 1 },
  checking: { br: [0.01, 3], sw: [0.8, 4.4], bob: [9, 0, 2.2], blink: 1, zone: [435, 578, 175] },
  done: { br: [0.014, 2.8], sw: [1.2, 3.6], bob: [0, 6, 1.6] },
  waiting: { br: [0.012, 3], sw: [1.8, 2.6], bob: [0, 8, 1.1], blink: 1 },
  stopped: { br: [0.01, 3.8], sw: [0.5, 6.1], rot: [2.5, 2.4], blink: 1 },
  error: { br: [0.008, 2.2], sw: [0.4, 3.3], shake: 1 },
  asleep: { br: [0.028, 4.6], sw: [0.5, 7], bob: [5, 9, 2.3] },
};

function ring(flat, layer, poly, hole) {
  const n = flat.length / 2, x = new Float32Array(n), y = new Float32Array(n);
  for (let i = 0; i < n; i++) (x[i] = flat[2 * i]), (y[i] = flat[2 * i + 1]);
  return measure({ layer, poly, hole, x, y, d: new Float32Array(n), eye: 0, prop: false });
}
function measure(r) {
  const n = r.x.length;
  let cx = 0, cy = 0, a = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    cx += r.x[i]; cy += r.y[i];
    a += r.x[j] * r.y[i] - r.x[i] * r.y[j];
  }
  r.cx = cx / n; r.cy = cy / n; r.area = Math.abs(a) / 2;
  return r;
}
const biggest = (rs) => rs.reduce((a, b) => (b.area > a.area ? b : a));
const polys = (rs) => { // ink outlines grouped as [outer, hole, ...]
  const by = new Map();
  for (const r of rs) if (r.layer === 1) by.set(r.poly, [...(by.get(r.poly) || []), r]);
  return [...by.values()].map((p) => p.sort((a, b) => a.hole - b.hole));
};
const PROP = 14; // a point this far outside the idle head moves fully with the prop

for (const [name, s] of Object.entries(D.states)) {
  const rings = s.b.map((f) => ring(f, 0, -1, false));
  s.k.forEach((p, pi) => p.forEach((f, ri) => rings.push(ring(f, 1, pi, ri > 0))));
  S[name] = { name, rings, tight: s.t, m: MOTION[name] };
}

// The idle shapes are the reference: how far a point sits outside them says how much it is "prop".
const idle = S.idle.rings.filter((r) => r.layer === 0);
let hx0 = 1e9, hx1 = -1e9, hy0 = 1e9, hy1 = -1e9;
for (const R of idle) for (let i = 0; i < R.x.length; i++) {
  hx0 = Math.min(hx0, R.x[i]); hx1 = Math.max(hx1, R.x[i]);
  hy0 = Math.min(hy0, R.y[i]); hy1 = Math.max(hy1, R.y[i]);
}
const PX = (hx0 + hx1) / 2, PY = hy1; // the chin: everything sways and breathes around it
function inside(R, px, py) {
  let hit = false;
  for (let i = 0, j = R.x.length - 1; i < R.x.length; j = i++) {
    const y1 = R.y[j], y2 = R.y[i];
    if (y1 > py !== y2 > py && px < R.x[j] + ((py - y1) * (R.x[i] - R.x[j])) / (y2 - y1)) hit = !hit;
  }
  return hit;
}
const within = (z, x, y) => (z.length === 3 ? Math.hypot(x - z[0], y - z[1]) < z[2] : x > z[0] && y > z[1] && x < z[2] && y < z[3]);
function outside(px, py) {
  let best = 1e18;
  for (const R of idle) {
    if (inside(R, px, py)) return 0;
    for (let i = 0; i < R.x.length; i++) best = Math.min(best, (px - R.x[i]) ** 2 + (py - R.y[i]) ** 2);
  }
  return Math.sqrt(best);
}
for (const st of Object.values(S)) {
  const body = st.rings.filter((r) => r.layer === 0), head = biggest(body), props = [], z = st.m.zone;
  for (const r of body) {
    // A loose piece that idle has too (an ear), or a chip of the head a prop cut off, belongs to the head.
    // Any other is a prop and moves as one piece.
    let on = 0;
    for (let i = 0; i < r.x.length; i++) if (outside(r.x[i], r.y[i]) < 30) on++;
    r.prop = r !== head && !(r.area < 8000 && on > 0.6 * r.x.length) &&
      !idle.some((o) => Math.hypot(o.cx - r.cx, o.cy - r.cy) < 60 && Math.abs(Math.log(o.area / r.area)) < 0.5);
    if (r.prop) props.push(r);
  }
  for (const p of polys(st.rings)) { // ink drawn on a prop, or inside the state's zone, moves with it
    const o = p[0];
    let on = 0, near = 0;
    for (let i = 0; i < o.x.length; i++) {
      if (props.some((r) => inside(r, o.x[i], o.y[i]))) on++;
      else if (z && within(z, o.x[i], o.y[i])) near++;
    }
    for (const r of p) r.prop = (on + near) * 2 > o.x.length;
  }
  let wx = 0, wy = 0, ww = 0;
  for (const r of st.rings) {
    for (let i = 0; i < r.x.length; i++) {
      r.d[i] = r.prop ? 200 : outside(r.x[i], r.y[i]);
      const w = sm(r.d[i] / PROP);
      wx += w * r.x[i]; wy += w * r.y[i]; ww += w;
    }
  }
  st.prop = ww > 1 ? [wx / ww, wy / ww] : [PX, PY];
  // Eyes: tall ink in the eye band of the face (brows sit higher, ear lines further out). They close towards the lower lid.
  const w = hx1 - hx0, h = hy1 - hy0;
  for (const r of st.rings) {
    if (r.layer !== 1 || r.hole) continue;
    let y0 = 1e9, y1 = -1e9;
    for (const v of r.y) { y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
    const inBand = r.cx > hx0 + 0.13 * w && r.cx < hx0 + 0.7 * w && r.cy > hy0 + 0.56 * h && r.cy < hy0 + 0.74 * h;
    if (inBand && y1 - y0 > 60) for (const o of st.rings) if (o.layer === 1 && o.poly === r.poly) o.eye = y0 + 0.62 * (y1 - y0);
  }
}
// Every change goes through one ball: the middle of the idle head, a bit smaller than it. Points keep
// their distance and angle from its centre, so a state can roll up into the ball and out of it again.
const HEAD = biggest(idle), CX = HEAD.cx, CY = HEAD.cy, BALL = 0.74 * Math.sqrt(HEAD.area / Math.PI);
for (const st of Object.values(S)) for (const r of st.rings) {
  const n = r.x.length;
  r.rim = r.layer === 0 && !r.prop; // the head outline becomes the edge of the ball; lines and props go into its middle
  r.r = new Float32Array(n); r.a = new Float32Array(n);
  for (let i = 0; i < n; i++) { r.r[i] = Math.hypot(r.x[i] - CX, r.y[i] - CY); r.a[i] = Math.atan2(r.y[i] - CY, r.x[i] - CX); }
}
const CLOSE = 0.2, OPEN = 0.42; // seconds into the ball and out of it
const SPIN = 1.5, TRAIL = 0.9, CURL = 1.8; // radians: the turn on the way in, how far tips trail, how much the middle winds up
// How open the shape is at step u. Past 1 on the way: it lands a little too big and settles, and winds up before closing.
const open = (u) => 1 + 2 * (u - 1) ** 3 + (u - 1) ** 2;

// One outline as path data: a curve through the midpoints, smooth where the points are spread
// and sharp where a point is doubled. Holes run the other way round, so the ink can fill nonzero.
const BX = [], BY = [], q = (v) => Math.round(v * 10) / 10;
function curve(c, hole) {
  if (hole) for (let i = 0, j = c - 1; i < j; i++, j--) {
    const x = BX[i], y = BY[i];
    BX[i] = BX[j]; BY[i] = BY[j]; BX[j] = x; BY[j] = y;
  }
  let s = "M" + q((BX[c - 1] + BX[0]) / 2) + " " + q((BY[c - 1] + BY[0]) / 2);
  for (let i = 0; i < c; i++) {
    const j = i + 1 === c ? 0 : i + 1;
    s += "Q" + q(BX[i]) + " " + q(BY[i]) + " " + q((BX[i] + BX[j]) / 2) + " " + q((BY[i] + BY[j]) / 2);
  }
  return s + "Z";
}

// The loop of one state at time t, as numbers the point loop can use.
function pose(st, t) {
  const m = st.m, b = m.br[0] * Math.sin((TAU * t) / m.br[1]), th = m.sw[0] * RAD * Math.sin((TAU * t) / m.sw[1] + 1);
  const u = t % 1.9, env = m.shake && u < 0.45 ? Math.sin((Math.PI * u) / 0.45) : 0;
  return { st, m, t, sx: 1 - b * 0.6, sy: 1 + b, c: Math.cos(th), s: Math.sin(th), env,
    q: m.bob ? Math.sin((TAU * t) / m.bob[2]) : 0, r: m.rot ? m.rot[0] * RAD * Math.sin((TAU * t) / m.rot[1]) : 0 };
}
let OX = 0, OY = 0;
function move(p, x, y, d) {
  const rx = (x - PX) * p.sx, ry = (y - PY) * p.sy, m = p.m;
  let nx = PX + rx * p.c - ry * p.s, ny = PY + rx * p.s + ry * p.c;
  const w = sm(d / PROP);
  if (w > 0) {
    if (m.flame) {
      const f = sm(d / 110);
      nx += f * (9 * Math.sin(9.5 * p.t + y * 0.028) + 4 * Math.sin(15.3 * p.t + y * 0.05 + 1.3));
      ny -= f * 7 * (0.5 + 0.5 * Math.sin(12.1 * p.t + x * 0.021));
    }
    if (m.bob) (nx += w * m.bob[0] * p.q), (ny += w * m.bob[1] * p.q);
    if (m.rot) {
      const a = w * p.r, c = Math.cos(a), s = Math.sin(a), dx = nx - p.st.prop[0], dy = ny - p.st.prop[1];
      nx = p.st.prop[0] + dx * c - dy * s; ny = p.st.prop[1] + dx * s + dy * c;
    }
  }
  if (p.env) {
    nx += p.env * (3 * Math.sin(55 * p.t) + w * 5 * Math.sin(71 * p.t + 1));
    ny += p.env * w * 4 * Math.sin(63 * p.t);
  }
  OX = nx - x; OY = ny - y;
}

const glyphs = new Set();
const G = { clock: () => performance.now(), cost: 0, states: Object.keys(S), data: S };
let uid = 0;

function draw(g, now) {
  const dt = (now - g.last) / 1000;
  g.last = now;
  // The shape on screen closes into the ball, is swapped there for the new one, and that one opens.
  // A change that arrives halfway just turns the same motion round, so nothing ever jumps.
  if (g.shape !== g.to) { if ((g.u -= dt / CLOSE) <= 0) { g.u = 0; g.shape = g.to; g.dir = -1; } }
  else if (g.u < 1 && (g.u += dt / OPEN) >= 1) { g.u = 1; g.dir = 1; }
  const settled = g.u === 1, o = settled ? 1 : open(g.u), c = 1 - o, live = Math.min(1, Math.max(0, o));
  const p = pose(g.shape, still.matches || (settled && g.shape.name === "idle") ? 0 : now / 1000);
  let bl = 0; // blink: eyes shut for a moment, at uneven intervals
  if (settled && g.shape.m.blink && !still.matches) {
    if (now > g.blink + 150) g.blink = now + 2400 + Math.random() * 3600;
    if (now > g.blink) bl = Math.sin((Math.PI * (now - g.blink)) / 150);
  }
  const step = g.size < 40 ? 3 : g.size < 120 ? 2 : 1, d = ["", "", ""]; // head, ink, props
  for (const r of g.shape.rings) {
    let n = 0;
    for (let i = 0; i < r.x.length; i += step) {
      let x = r.x[i], y = r.y[i];
      if (bl && r.eye) y = r.eye + (y - r.eye) * (1 - 0.9 * bl);
      move(p, x, y, r.d[i]);
      if (c) {
        const far = r.r[i] / BALL, rad = r.rim ? r.r[i] + (BALL - r.r[i]) * c : r.r[i] * o;
        const a = r.a[i] + g.dir * c * (r.rim ? SPIN - TRAIL * Math.max(0, far - 1) : SPIN + CURL * Math.max(0, 1 - far));
        x = CX + rad * Math.cos(a); y = CY + rad * Math.sin(a);
        OX *= live; OY *= live;
      }
      BX[n] = x + OX; BY[n++] = y + OY;
    }
    if (n > 2) d[r.layer || (r.prop ? 2 : 0)] += curve(n, r.hole);
  }
  g.body.setAttribute("d", d[0]);
  g.ink.setAttribute("d", d[1]);
  g.prop.setAttribute("d", d[2]);
  if (live !== g.live) { // line widths shrink with the shape, or a prop would leave a dot in the ball
    g.live = live;
    g.ink.setAttribute("stroke-width", q(g.line * live));
    g.cut.setAttribute("stroke-width", q((16 + g.line) * live));
  }
  if (g.fit) {
    const b = g.to.tight, f = still.matches ? 1 : 1 - Math.exp(-dt / 0.12);
    if (Math.abs(g.box[0] - b[0]) + Math.abs(g.box[1] - b[1]) + Math.abs(g.box[2] - b[2]) > 0.05) {
      g.box = g.box.map((v, i) => v + (b[i] - v) * f);
      g.svg.setAttribute("viewBox", `${g.box[0].toFixed(1)} ${g.box[1].toFixed(1)} ${g.box[2].toFixed(1)} ${g.box[2].toFixed(1)}`);
    }
  }
}

G.mount = (el, opt = {}) => {
  const id = "glyph-mask-" + ++uid, side = D.side, size = opt.size || el.clientWidth || 96;
  const ink = size <= 18 ? 22 : size <= 32 ? 14 : size <= 64 ? 6 : 0; // thicker face lines when small
  // A prop is drawn over the head: its outline, grown by the width of a contour line, is cut out of the head.
  const area = `maskUnits="userSpaceOnUse" x="-300" y="-300" width="${side + 600}" height="${side + 600}"`;
  const paper = `<rect x="-300" y="-300" width="${side + 600}" height="${side + 600}" fill="#fff"/>`;
  const to = S[opt.state] || S.idle, box = opt.fit ? to.tight : [0, 0, side];
  el.innerHTML =
    `<svg viewBox="${box[0]} ${box[1]} ${box[2]} ${box[2]}" fill="currentColor" aria-hidden="true" style="display:block;width:100%;height:100%;overflow:visible">` +
    `<mask id="${id}" ${area}>${paper}<path id="${id}-i" fill="#000" stroke="#000" stroke-linejoin="round"/>` +
    `<use href="#${id}-p" fill="#000" stroke="#000" stroke-linejoin="round"/></mask>` +
    `<mask id="${id}-m" ${area}>${paper}<use href="#${id}-i"/></mask>` +
    `<path mask="url(#${id})"/><g mask="url(#${id}-m)"><path id="${id}-p"/></g></svg>`;
  const g = { el, size, fit: !!opt.fit, svg: el.firstChild, ink: el.querySelector("mask path"), cut: el.querySelector("mask use"),
    body: el.querySelector("svg > path"), prop: el.querySelector("g path"), line: ink, live: -1,
    to, shape: to, u: 1, dir: 1, last: G.clock(), blink: G.clock() + 1500 + Math.random() * 3000, box };
  if (opt.enter && !still.matches) { g.u = 0; g.dir = -1; } // enter: unroll from the ball, as after a change
  el.dataset.state = to.name;
  glyphs.add(g);
  draw(g, G.clock());
  G.wake();
  return {
    set(name) {
      const next = S[name];
      if (!next || next === g.to) return;
      g.to = next; g.last = G.clock(); el.dataset.state = name;
      if (still.matches) { g.shape = next; g.u = 1; g.dir = 1; draw(g, g.last); }
      G.wake();
    },
    remove() {
      glyphs.delete(g); el.innerHTML = "";
      if (frame && !hasActive()) { cancelAnimationFrame(frame); frame = 0; }
    },
  };
};

function settledBox(g) {
  if (!g.fit) return true;
  const b = g.to.tight;
  return Math.abs(g.box[0] - b[0]) + Math.abs(g.box[1] - b[1]) + Math.abs(g.box[2] - b[2]) <= 0.05;
}
function active(g) {
  if (g.shape !== g.to || g.u < 1 || !settledBox(g)) return true;
  return !still.matches && g.shape.name !== "idle";
}
function hasActive() {
  for (const g of glyphs) if (active(g)) return true;
  return false;
}

let frame = 0;
function tick() {
  frame = 0;
  if (typeof document !== "undefined" && document.hidden) return;
  const a = performance.now(), now = G.clock();
  for (const g of glyphs) if (active(g)) draw(g, now);
  G.cost += (performance.now() - a - G.cost) * 0.05; // running average, ms per frame for all glyphs
  if (hasActive()) frame = requestAnimationFrame(tick);
}
G.wake = () => {
  if (frame || (typeof document !== "undefined" && document.hidden) || !hasActive()) return;
  frame = requestAnimationFrame(tick);
};
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      return;
    }
    const now = G.clock();
    for (const g of glyphs) g.last = now;
    G.wake();
  });
}

export default G;
