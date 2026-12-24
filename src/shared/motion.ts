// Motion (beta): named moves on a node. Each move is one bar in time, and every move ends on the authored design,
// so a board at rest is always the design itself.
import { canHaveShader, SHADER_CONTROL_NAME, shaderControls, shaderLayers } from './shader.ts';
import type { Doc, Motion, MotionEase, MotionEffect, Node, NodeId, Shader } from './types.ts';

export const MAX_MOTIONS = 12;
export const MAX_MOTION_SECONDS = 60; // the longest video export
export const MIN_MOTION_SECONDS = 0.1;

type Bezier = readonly [number, number, number, number];
export const MOTION_EASES: Record<MotionEase, { label: string; curve: Bezier }> = {
  smooth: { label: 'Smooth', curve: [0.45, 0, 0.15, 1] },
  out: { label: 'Slow end', curve: [0.16, 1, 0.3, 1] },
  in: { label: 'Slow start', curve: [0.7, 0, 0.84, 0] },
  linear: { label: 'Even', curve: [0, 0, 1, 1] },
  overshoot: { label: 'Overshoot', curve: [0.34, 1.56, 0.64, 1] },
};
export const easeCss = (ease: MotionEase) => `cubic-bezier(${MOTION_EASES[ease].curve.join(', ')})`;

export const MOTION_EFFECTS: Record<MotionEffect, string> = {
  fade: 'Fade in', rise: 'Rise', slide: 'Slide in', grow: 'Grow', drift: 'Drift', draw: 'Draw', hue: 'Shift colour', control: 'Shader control',
};

const own = Object.hasOwn;
const seconds = (value: unknown, min: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= MAX_MOTION_SECONDS;
export const canMove = (type: Node['type'], effect: MotionEffect) => effect === 'draw' ? type === 'svg' : effect === 'control' ? canHaveShader(type) : true;

export function isMotionList(type: Node['type'], value: unknown): value is Motion[] {
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_MOTIONS && value.every(item => {
    if (!item || typeof item !== 'object' || Object.keys(item).some(key => !['effect', 'control', 'from', 'start', 'duration', 'ease'].includes(key))) return false;
    const { effect, control, from, start, duration, ease } = item as Motion;
    return own(MOTION_EFFECTS, effect) && canMove(type, effect) && own(MOTION_EASES, ease)
      && seconds(start, 0) && seconds(duration, MIN_MOTION_SECONDS) && start + duration <= MAX_MOTION_SECONDS + 1e-6
      && (effect === 'control' ? typeof control === 'string' && SHADER_CONTROL_NAME.test(control) && typeof from === 'number' && Number.isFinite(from) : control === undefined && from === undefined);
  });
}

export const cloneMotion = (motion: Motion[]): Motion[] => motion.map(item => ({ ...item }));

// The numeric controls a shader exposes, by name, each with its authored value. The first enabled layer that has a name owns it.
export function numericControls(shader: Shader | undefined) {
  const found = new Map<string, { layer: number; label: string; min: number; max: number; value: number }>();
  shaderLayers(shader).forEach((layer, index) => {
    if (layer.enabled === false) return;
    for (const control of shaderControls(layer)) {
      if (control.type !== 'float' || found.has(control.name)) continue;
      const value = layer.params?.[control.name];
      found.set(control.name, { layer: index, label: control.label ?? control.name, min: control.min, max: control.max, value: typeof value === 'number' ? value : control.default });
    }
  });
  return found;
}

// A control move stops working when its shader is swapped or cleared; it stays stored and is skipped.
export const motionWorks = (node: Node, motion: Motion) => motion.effect !== 'control' || numericControls(node.shader).has(motion.control!);

const CONTROL_LABELS: Record<string, string> = { twist: 'Twist in', width: 'Widen' };
export function motionLabel(node: Node, motion: Motion): string {
  if (motion.effect !== 'control') return MOTION_EFFECTS[motion.effect];
  return (own(CONTROL_LABELS, motion.control!) ? CONTROL_LABELS[motion.control!] : undefined) ?? numericControls(node.shader).get(motion.control!)?.label ?? motion.control!;
}

// What the inspector offers for this layer, its own shader's moves first. A board only moves its shader: fading a board would fade the page behind the design.
export function motionPresets(node: Node, board: boolean): Motion[] {
  const plain = (effect: MotionEffect, duration = 1.2, ease: MotionEase = 'out'): Motion => ({ effect, start: 0, duration, ease });
  const controls = [...numericControls(node.shader)].filter(([, control]) => control.max > control.min).slice(0, 4).map(([name, control]): Motion =>
    ({ effect: 'control', control: name, from: control.value > control.min ? control.min : control.max, start: 0, duration: 3, ease: 'smooth' }));
  return [
    ...controls,
    ...(node.type === 'svg' && /stroke/i.test(`${node.svg ?? ''}${node.styles.map(([name]) => name).join()}`) ? [plain('draw', 1.6, 'smooth')] : []),
    ...(board ? [] : [plain('fade'), plain('rise'), plain('slide'), plain('grow'), plain('drift', 4, 'linear')]),
    ...(node.shader ? [plain('hue', 3, 'smooth')] : []),
  ];
}

// When a layer's own last working move ends. The shader is read once, and only when a control move needs it.
function motionEnd(node: Node): number {
  const motion = node.motion ?? [];
  const controls = motion.some(item => item.effect === 'control') ? numericControls(node.shader) : undefined;
  return Math.max(0, ...motion.filter(item => item.effect !== 'control' || controls!.has(item.control!)).map(item => item.start + item.duration));
}
const roundSeconds = (value: number) => Math.round(value * 100) / 100;

// When the last move under a node ends, in seconds; 0 without motion.
export function motionLength(doc: Doc, root: NodeId): number {
  let end = 0;
  for (const node of Object.values(doc.nodes)) {
    if (!node.motion) continue;
    let at: Node | undefined = node;
    while (at && at.id !== root) at = doc.nodes[at.parent];
    if (at) end = Math.max(end, motionEnd(node));
  }
  return roundSeconds(end);
}

// motionLength of every board with motion, in one pass over the document.
export function boardMotionLengths(doc: Doc): Map<NodeId, number> {
  const ends = new Map<NodeId, number>();
  for (const node of Object.values(doc.nodes)) {
    if (!node.motion) continue;
    let top = node;
    while (doc.nodes[top.parent]) top = doc.nodes[top.parent];
    ends.set(top.id, Math.max(ends.get(top.id) ?? 0, roundSeconds(motionEnd(node))));
  }
  return ends;
}

// The length a video gets when nobody set one: the motion rounded up, or 5 seconds.
export const videoSeconds = (doc: Doc, root: NodeId) => Math.min(MAX_MOTION_SECONDS, Math.ceil(motionLength(doc, root))) || 5;
