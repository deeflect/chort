import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MAX_MOTION_SECONDS, MAX_MOTIONS, MIN_MOTION_SECONDS, MOTION_EASES, motionLabel, motionPresets, motionWorks } from '../../../../../shared/motion.ts';
import type { Doc, Motion, MotionEase, Node, Shader } from '../../../../../shared/types.ts';
import { Renderer } from '../../../../render/apply.ts';
import { client } from '../../../store.ts';
import { FieldButton } from '../../../ui/FieldButton.tsx';
import { reducedMotion } from '../../../ui/motion.ts';
import { Popover } from '../../../ui/Popover.tsx';
import { PreviewTile } from '../../../ui/PreviewTile.tsx';
import { clampMotionTime, playMotion, stopMotion } from '../../Motion.tsx';
import { editLayers } from '../../editLayers.ts';
import type { Ctx } from './context.ts';
import { choice, NumberField, Select } from './NumberField.tsx';
import { Remove } from './rows.tsx';
import { Section } from './Section.tsx';

const round = (n: number) => Math.round(n * 100) / 100;
const time = (min: number, max: number) => {
  const fit = (n: number) => String(clampMotionTime(n, min, max));
  return { format: (css: string) => `${css} s`, parse: (text: string) => Number.isFinite(parseFloat(text)) ? fit(parseFloat(text)) : null, stepBy: (css: string, delta: number) => fit(Number(css) + delta * 0.1) };
};

function Curve({ ease }: { ease: MotionEase }) {
  const [x1, y1, x2, y2] = MOTION_EASES[ease].curve.map(value => value * 14);
  return <svg viewBox="0 0 14 14" className="motion-curve" aria-hidden><path d={`M0 14C${x1} ${14 - y1} ${x2} ${14 - y2} 14 0`} /></svg>;
}

const PREVIEW_NODES = 60, PREVIEW_MOVE = 1.8, PREVIEW_LOOP = 2.8;
const PLACED = new Set(['position', 'left', 'top', 'right', 'bottom', 'inset', 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'margin', 'margin-left', 'margin-top', 'margin-right', 'margin-bottom', 'flex', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-self']);

const still = (shader: Shader): Shader => shader.kind === 'stack' ? { ...shader, layers: shader.layers.map(layer => ({ ...layer, speed: 0 })) } : { ...shader, speed: 0 };

// A scratch document with one board per preset, each holding a copy of the layer that plays only that move.
function previewDoc(doc: Doc, node: Node, el: HTMLElement, presets: Motion[]): Doc {
  const { color, fontFamily, fontSize, lineHeight } = getComputedStyle(el);
  const size: Node['styles'] = [['width', `${el.offsetWidth}px`], ['height', `${el.offsetHeight}px`]];
  const subtree = [node];
  for (let i = 0; i < subtree.length && subtree.length < PREVIEW_NODES; i++) subtree.push(...client.mirror.renderer.childNodes(subtree[i].id));
  const nodes: Doc['nodes'] = {};
  presets.forEach((motion, index) => {
    const board = `b${index}`, idOf = (id: string) => `${board}-${id}`;
    nodes[board] = { id: board, type: 'frame', name: board, parent: 'preview', order: board, styles: [...size, ['background', 'transparent'], ['overflow', 'visible'], ['color', color], ['font-family', fontFamily], ['font-size', fontSize], ['line-height', lineHeight]] };
    for (const { source: _source, component: _component, motion: _motion, ...whole } of subtree) {
      // Only control tiles need their shader running; the rest hold it still, so the menu's own loop is the only one.
      const part = whole.shader && motion.effect !== 'control' ? { ...whole, shader: still(whole.shader) } : whole;
      nodes[idOf(part.id)] = part.id === node.id
        ? { ...part, id: idOf(part.id), parent: board, styles: [...part.styles.filter(([name]) => !PLACED.has(name)), ['position', 'relative'], ...size], motion: [{ ...motion, start: 0.2, duration: PREVIEW_MOVE }] }
        : { ...part, id: idOf(part.id), parent: idOf(part.parent) };
    }
  });
  return { ...doc, pages: { preview: { ...Object.values(doc.pages)[0], id: 'preview' } }, nodes };
}

// Every tile plays its move on this layer, drawn by one renderer so all tiles share a single WebGL context.
function PresetMenu({ ctx, node, presets, anchor, onPick, onClose }: { ctx: Ctx; node: Node; presets: Motion[]; anchor: DOMRect; onPick: (motion: Motion) => void; onClose: () => void }) {
  const stages = useRef<(HTMLElement | null)[]>([]);
  // Rebuilt only when the layer's shader or the moves on offer change, so control tiles follow a live shader edit.
  const look = JSON.stringify([node.shader ?? null, presets]);
  useLayoutEffect(() => {
    const el = client.mirror.renderer.element(node.id);
    if (!el || !el.offsetWidth || !el.offsetHeight) return;
    // Every layout read comes before the first write, so the tiles cost one layout pass.
    const { offsetWidth, offsetHeight } = el, preview = previewDoc(ctx.doc, node, el, presets);
    const sizes = presets.map((_, index) => { const stage = stages.current[index]; return stage ? { width: stage.clientWidth, height: stage.clientHeight } : null; });
    let behind: HTMLElement | null = el.parentElement, page = '';
    for (; behind && !page; behind = behind.parentElement) { const { backgroundColor } = getComputedStyle(behind); if (!/^(?:transparent|rgba\(.*, 0\))$/.test(backgroundColor)) page = backgroundColor; }
    const renderer = new Renderer(document.createElement('div'));
    let frame = 0;
    try {
      renderer.mount(preview, { editor: true, assetPrefix: `/files/${encodeURIComponent(client.mirror.file)}/assets/` });
      let zoom = 1;
      presets.forEach((_, index) => {
        const stage = stages.current[index], size = sizes[index], host = renderer.hosts.get(`b${index}`);
        if (!stage || !size || !host) return;
        // A shader fills the tile; anything else keeps room to move.
        const scale = node.shader ? Math.max(size.width / offsetWidth, size.height / offsetHeight) : Math.min(1, size.width * 0.7 / offsetWidth, size.height * 0.6 / offsetHeight);
        zoom = scale;
        Object.assign(host.style, { left: '50%', top: '50%', contentVisibility: 'visible', transform: `scale(${scale}) translate(-50%, -50%)`, transformOrigin: '0 0' });
        if (!node.shader) stage.style.background = page;
        stage.replaceChildren(host);
      });
      renderer.setCamera(zoom, false);
      renderer.drawShaders();
      // Hold the scratch painter's own loop so feedback shaders stay still on non-control tiles; play() still redraws control tiles on each tick.
      renderer.setCamera(zoom, true);
      if (!reducedMotion()) {
        const from = performance.now();
        const tick = (now: number) => { renderer.setMotion(Math.max(0, now - from) / 1000 % PREVIEW_LOOP); frame = requestAnimationFrame(tick); };
        frame = requestAnimationFrame(tick);
      }
    } catch (error) { renderer.dispose(); throw error; }
    return () => { cancelAnimationFrame(frame); renderer.dispose(); };
  }, [look]);
  // It is tall: keep it above the canvas tools, which the shared placement does not know about.
  useLayoutEffect(() => {
    const pop = stages.current[0]?.closest<HTMLElement>('.motion-menu'), tools = document.querySelector('.canvas-tools')?.getBoundingClientRect();
    if (pop && tools) pop.style.top = `${Math.max(8, Math.min(parseFloat(pop.style.top), tools.top - 8 - pop.offsetHeight))}px`;
  }, [anchor]);
  return <Popover anchor={anchor} label="Add motion" onClose={onClose} className="motion-menu">
    <div className="motion-tiles">
      {presets.map((motion, index) => <PreviewTile key={motion.effect + (motion.control ?? '')} label={motionLabel(node, motion)} stage={el => { stages.current[index] = el; }} onClick={() => onPick(motion)} />)}
    </div>
  </Popover>;
}

export function MotionSection(ctx: Ctx) {
  const node = ctx.single!, list = node.motion ?? [], board = !ctx.doc.nodes[node.parent];
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [open, setOpen] = useState(0);
  const close = useCallback(() => setMenu(null), []);
  // The doc is patched in place, so its rev is what changes when the layer does.
  const rev = client.documents.get(client.mirror.file)?.rev;
  const presets = useMemo(() => motionPresets(node, board), [node, board, rev]);
  // Each edit waits for the one before and builds on the list the document holds then, so quick edits before a re-render all land.
  const queue = useRef<Promise<string[] | null>>(Promise.resolve(null));
  const save = (edit: (list: Motion[]) => Motion[]) => {
    const { file } = client.mirror;
    return queue.current = queue.current.then(() => {
      if (client.mirror.file !== file) return null;
      const motion = edit(client.documents.get(file)?.doc.nodes[node.id]?.motion ?? []);
      stopMotion();
      return editLayers({ name: 'setMotion', args: { ids: [node.id], motion: motion.length ? motion : null } }, file);
    });
  };
  const change = (index: number, next: Partial<Motion>) => void save(list => list.map((item, at) => at === index ? { ...item, ...next } : item));
  const add = async (motion: Motion) => {
    close();
    setOpen(list.length);
    const { file } = client.mirror;
    if (await save(list => [...list, motion]) === null || client.mirror.file !== file) return;
    // Show the result at once: play the board it is on.
    const doc = client.documents.get(file)?.doc;
    let top: Node | undefined = doc?.nodes[node.id];
    while (doc && top && doc.nodes[top.parent]) top = doc.nodes[top.parent];
    if (doc && top) playMotion(top.id);
  };
  const onAdd = (anchor: DOMRect) => setMenu(menu ? null : anchor);
  return <>
    <Section title="Motion" tag={<span className="mono ins-beta">Beta</span>} empty={!list.length} onAdd={onAdd} addDisabled={!presets.length || list.length >= MAX_MOTIONS}>
      <div className="ins-rows">
        {list.map((motion, index) => {
          const label = motionLabel(node, motion), works = motionWorks(node, motion);
          return <div key={index} className="ins-rows">
            <div className={`ins-row${works ? '' : ' is-off'}`}>
              <FieldButton className="ins-field ins-row-main" lead={<Curve ease={motion.ease} />} label={label} title={works ? undefined : 'This layer’s shader no longer has this control'}
                value={`${motion.start}–${round(motion.start + motion.duration)} s`} aria-expanded={open === index} onClick={() => setOpen(open === index ? -1 : index)} />
              <Remove label={label.toLowerCase()} onRemove={() => void save(list => list.filter((_, at) => at !== index))} />
            </div>
            {open === index && <div className="motion-fields">
              <span>Starts at</span>
              <NumberField label="Starts at" value={String(motion.start)} {...time(0, MAX_MOTION_SECONDS - motion.duration)} onCommit={css => change(index, { start: Number(css) })} />
              <span>Lasts</span>
              <NumberField label="Lasts" value={String(motion.duration)} {...time(MIN_MOTION_SECONDS, MAX_MOTION_SECONDS - motion.start)} onCommit={css => change(index, { duration: Number(css) })} />
              <span>Ease</span>
              <Select label="Ease" value={MOTION_EASES[motion.ease].label} items={() => (Object.keys(MOTION_EASES) as MotionEase[]).map(ease =>
                choice(MOTION_EASES[ease].label, ease === motion.ease, () => change(index, { ease }), undefined, { preview: <Curve ease={ease} /> }))} />
            </div>}
          </div>;
        })}
      </div>
    </Section>
    {menu && <PresetMenu ctx={ctx} node={node} presets={presets} anchor={menu} onPick={motion => void add(motion)} onClose={close} />}
  </>;
}
