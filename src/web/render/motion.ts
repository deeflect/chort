import { easeCss, numericControls } from '../../shared/motion.ts';
import { shaderLayers } from '../../shared/shader.ts';
import type { Motion, Node, Shader } from '../../shared/types.ts';

type Bar = { motion: Motion; animations: Animation[] };
type Entry = { el: HTMLElement; motion: Motion[]; svg?: string; bars: Bar[] };

const ENTRANCES = new Set<Motion['effect']>(['fade', 'rise', 'slide', 'grow']);
const SHAPES = 'path,line,polyline,polygon,circle,ellipse,rect';

// Paused Web Animations laid over the authored styles: seeking never writes to an inline style, and dropping one leaves the design as it was.
// Each move starts from an offset and ends on the authored value, so nothing holds after its bar.
export class MotionPlayer {
  private entries = new Map<string, Entry>();

  private bar(el: HTMLElement, motion: Motion, enters: boolean, moves: Motion[]): Bar {
    const timing: KeyframeAnimationOptions = { delay: motion.start * 1000, duration: motion.duration * 1000, easing: easeCss(motion.ease), fill: 'backwards' };
    const move = (target: Element, frames: Keyframe[], composite: CompositeOperation = 'replace') => {
      const animation = target.animate(frames, { ...timing, composite });
      animation.pause();
      return animation;
    };
    const fade = () => enters ? [move(el, [{ opacity: 0, offset: 0 }])] : [];
    switch (motion.effect) {
      case 'fade': return { motion, animations: fade() };
      case 'rise': return { motion, animations: [...fade(), move(el, [{ translate: '0px 40px' }, { translate: '0px 0px' }], 'add')] };
      case 'slide': return { motion, animations: [...fade(), move(el, [{ translate: '-60px 0px' }, { translate: '0px 0px' }], 'add')] };
      case 'grow': return { motion, animations: [...fade(), move(el, [{ scale: '0.7' }, { scale: '1' }], 'add')] };
      case 'drift': return { motion, animations: [move(el, [{ translate: '0px 0px', easing: 'ease-in-out' }, { translate: '0px -14px', easing: 'ease-in-out' }, { translate: '0px 0px' }], 'add')] };
      case 'hue': return { motion, animations: [move(el, [{ filter: 'hue-rotate(120deg)' }, { filter: 'hue-rotate(0deg)' }], 'add')] };
      case 'draw': return { motion, animations: [...el.querySelectorAll<SVGGeometryElement>(SHAPES)].flatMap(shape => {
        const length = shape.getTotalLength?.() ?? 0;
        // One unit past the end, so a round cap does not leave a dot before the line starts.
        const dash = `${length} ${length + 2}`;
        return length > 0 ? [move(shape, [{ strokeDasharray: dash, strokeDashoffset: `${length + 1}` }, { strokeDasharray: dash, strokeDashoffset: '0' }])] : [];
      }) };
      // The browser eases these too: an empty animation only keeps the time.
      case 'control':
        // Only the first move sets this control before it starts. Later moves leave earlier beats and gaps alone.
        if (moves.some(other => other.control === motion.control && other.start < motion.start)) timing.fill = 'none';
        return { motion, animations: [move(el, [])] };
    }
  }

  // Puts a node at a time.
  seek(node: Node, el: HTMLElement, seconds: number): void {
    let entry = this.entries.get(node.id);
    if (!entry || entry.el !== el || entry.motion !== node.motion || entry.svg !== node.svg) {
      this.drop(node.id);
      // A layer appears once, with its earliest entrance: a later one fading too would hide it until then.
      const first = node.motion!.filter(motion => ENTRANCES.has(motion.effect)).reduce<Motion | undefined>((a, b) => a && a.start <= b.start ? a : b, undefined);
      entry = { el, motion: node.motion!, svg: node.svg, bars: node.motion!.map((motion, _, moves) => this.bar(el, motion, motion === first, moves)) };
      this.entries.set(node.id, entry);
    }
    for (const bar of entry.bars) for (const animation of bar.animations) animation.currentTime = seconds * 1000;
  }

  // The node's shader with its moving controls where they are now, or null when no control moves.
  shader(node: Node): Shader | null {
    const entry = this.entries.get(node.id);
    const moving = entry?.motion === node.motion && entry?.bars.filter(bar => bar.motion.effect === 'control');
    if (!moving || !moving.length || !node.shader) return null;
    const layers = shaderLayers(node.shader), controls = numericControls(node.shader);
    for (const { motion, animations } of moving) {
      const control = controls.get(motion.control!), progress = animations[0].effect!.getComputedTiming().progress;
      if (!control || typeof progress !== 'number') continue; // past its end: the authored value
      const layer = layers[control.layer];
      layers[control.layer] = { ...layer, params: { ...layer.params, [motion.control!]: motion.from! + (control.value - motion.from!) * progress } };
    }
    return layers.length === 1 ? layers[0] : { kind: 'stack', layers };
  }

  has(id: string): boolean { return this.entries.has(id); }

  // True when the node was moving.
  drop(id: string): boolean {
    for (const bar of this.entries.get(id)?.bars ?? []) for (const animation of bar.animations) animation.cancel();
    return this.entries.delete(id);
  }

  clear(): void { for (const id of [...this.entries.keys()]) this.drop(id); }
}
