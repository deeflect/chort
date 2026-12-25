import { useState } from 'react';
import { ArrowDown, ArrowUp, Blend, Image as ImageIcon, Plus, Sparkles, Square } from 'lucide-react';
import type { Doc, Node, Shader, ShaderControl, ShaderKind, ShaderLayer, ShaderParamValue } from '../../../../../shared/types.ts';
import { defaultLayer, MAX_SHADER_LAYERS, SCALE, SHADER_PRESET_KINDS, SHADER_PRESETS, SHADER_TOKEN, shaderControls, shaderLayers, shaderStats, SPEED, makeShader } from '../../../../../shared/shader.ts';
import { addFill, convertLayer, type Layer, type Place } from '../../../../inspect/fill.ts';
import { Checkbox, IconButton } from '../../../ui/controls.tsx';
import { Menu, type MenuItem } from '../../../ui/Menu.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { ColorField } from './ColorField.tsx';
import { formatCss } from '../../../../inspect/color.ts';
import { readColour } from './ColourPicker.tsx';
import { editLayers } from '../../editLayers.ts';
import { useEditor } from '../../state.ts';
import { client } from '../../../store.ts';
import { choice, NumberField, Select } from './NumberField.tsx';
import { Eye_, Remove } from './rows.tsx';

export const setShader = (node: Node, shader: Shader | null) => void editLayers({ name: 'setShader', args: { ids: [node.id], shader } });

// A bounded decimal field: typed, stepped and scrubbed in `unit` steps, clamped to [lo, hi].
const decimal = ([lo, hi]: readonly [number, number], unit: number) => {
  const digits = unit < 0.001 ? 4 : unit < 0.01 ? 3 : 2;
  const fit = (n: number) => String(Math.min(hi, Math.max(lo, Math.round(n / unit) * unit)).toFixed(digits).replace(/\.?0+$/, ''));
  return {
    format: (css: string) => css,
    parse: (text: string) => Number.isFinite(parseFloat(text)) ? fit(parseFloat(text)) : null,
    stepBy: (css: string, delta: number) => fit((Number.isFinite(Number(css)) ? Number(css) : lo) + delta * unit),
  };
};

const toHex = (css: string) => {
  const colour = readColour(css);
  return colour && formatCss(colour.rgb, colour.alpha, 'hex', 'srgb');
};

const resolveToken = (value: string, tokens: Record<string, string>) => {
  if (!SHADER_TOKEN.test(value)) return { literal: value, token: undefined };
  const token = value.slice(4, -1);
  let cur = tokens[token] ?? '';
  for (let hops = 0; hops < 6 && SHADER_TOKEN.test(cur); hops++) cur = tokens[cur.slice(4, -1)] ?? '';
  return { literal: SHADER_TOKEN.test(cur) ? '' : cur, token };
};

const FILL_PRESETS = SHADER_PRESET_KINDS.filter(k => SHADER_PRESETS[k].category === 'fill');
const EFFECT_PRESETS = SHADER_PRESET_KINDS.filter(k => SHADER_PRESETS[k].category === 'effect');

function kindLabel(layer: ShaderLayer): string {
  if (layer.kind === 'custom') return layer.name || 'Custom GLSL';
  return SHADER_PRESETS[layer.kind]?.label ?? 'Mesh';
}

function kindChoices(current: ShaderKind, onPick: (kind: ShaderKind) => void): MenuItem[] {
  return [
    ...FILL_PRESETS.map(k => choice(SHADER_PRESETS[k].label, k === current, () => k !== current && onPick(k))),
    'separator',
    ...EFFECT_PRESETS.map(k => choice(SHADER_PRESETS[k].label, k === current, () => k !== current && onPick(k))),
    'separator',
    choice('Custom GLSL', current === 'custom', () => current !== 'custom' && onPick('custom')),
  ];
}

// Auto-generated inspector controls for a shader's typed `controls` (presets and custom GLSL).
function ControlFields({ layer, doc, onParam }: { layer: ShaderLayer; doc: Doc; onParam: (name: string, value: ShaderParamValue) => void }) {
  const controls = shaderControls(layer);
  if (!controls.length) return null;
  const params = layer.params ?? {};
  const valueOf = (c: ShaderControl) => Object.hasOwn(params, c.name) ? params[c.name] : c.default;
  const labelOf = (c: ShaderControl) => c.label || c.name;
  const shortLead = (c: ShaderControl) => labelOf(c).slice(0, 2);

  return <>
    {controls.map(control => {
      const val = valueOf(control);
      if (control.type === 'float') {
        const num = typeof val === 'number' && Number.isFinite(val) ? val : control.default;
        const step = control.step ?? (control.max - control.min) / 20;
        return <NumberField key={control.name} label={labelOf(control)} lead={shortLead(control)} value={String(num)}
          {...decimal([control.min, control.max], step)} onCommit={css => onParam(control.name, Number(css))} />;
      }
      if (control.type === 'bool') {
        const checked = typeof val === 'boolean' ? val : control.default;
        return <Checkbox key={control.name} label={labelOf(control)} checked={checked} onChange={next => onParam(control.name, next)} />;
      }
      if (control.type === 'vec2') {
        const pair = Array.isArray(val) && val.length === 2 ? val : control.default;
        const range: readonly [number, number] = [control.min ?? -10, control.max ?? 10];
        const step = Math.max(0.01, (range[1] - range[0]) / 40);
        return <div key={control.name} className="ins-grid">
          <NumberField label={`${labelOf(control)} X`} lead="X" value={String(pair[0])} {...decimal(range, step)}
            onCommit={css => onParam(control.name, [Number(css), pair[1]])} />
          <NumberField label={`${labelOf(control)} Y`} lead="Y" value={String(pair[1])} {...decimal(range, step)}
            onCommit={css => onParam(control.name, [pair[0], Number(css)])} />
        </div>;
      }
      const raw = typeof val === 'string' ? val : control.default;
      const { literal, token } = resolveToken(raw, doc.tokens);
      return <div key={control.name} className="ins-row">
        <ColorField label={labelOf(control)} value={literal} token={token} tokens={doc.tokens}
          onCommit={css => { const next = toHex(css); if (next && next !== raw) onParam(control.name, next); }}
          onBind={name => onParam(control.name, `var(${name})`)}
          onDetach={() => literal && onParam(control.name, toHex(literal) ?? control.default)} />
      </div>;
    })}
  </>;
}

// Shader stack inspector: supports 1..N ordered layers on frames, images, and videos, with token-bindable colours and auto-generated controls.
export function ShaderRows({ node, shader, doc, uploadImage }: { node: Node; shader: Shader; doc: Doc; uploadImage: (file: string, done: (url: string) => void) => void }) {
  const { file } = useEditor();
  const layers = shaderLayers(shader);
  const [fillMenu, setFillMenu] = useState<DOMRect | null>(null);
  const [addMenu, setAddMenu] = useState<DOMRect | null>(null);
  const stats = shaderStats(shader);

  const commitLayers = (next: ShaderLayer[]) => setShader(node, makeShader(next));
  const updateLayer = (index: number, patch: Partial<ShaderLayer>) => commitLayers(layers.map((l, i) => i === index ? { ...l, ...patch } : l));
  const replaceKind = (index: number, kind: ShaderKind) => {
    const prev = layers[index];
    const fresh = defaultLayer(kind);
    // Keep existing palette when switching between generative fills.
    const keepColors = prev.kind !== 'custom' && kind !== 'custom' && SHADER_PRESETS[prev.kind].category === 'fill' && SHADER_PRESETS[kind].category === 'fill';
    commitLayers(layers.map((l, i) => i === index ? { ...fresh, ...(keepColors ? { colors: prev.colors } : {}) } : l));
  };
  const moveLayer = (from: number, to: number) => {
    if (to < 0 || to >= layers.length) return;
    const next = [...layers];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    commitLayers(next);
  };
  const removeLayer = (index: number) => commitLayers(layers.filter((_, i) => i !== index));

  // Leaving a single frame shader puts its colours into a fill row; one batch, one undo step.
  const firstColor = resolveToken(layers[0]?.colors[0] ?? '#5B8CFF', doc.tokens).literal || '#5B8CFF';
  const swap = (layer: Layer, place?: Place) => void editLayers({ name: 'batch', args: { operations: [
    { name: 'setShader', args: { ids: [node.id], shader: null } }, { name: 'setStyles', args: addFill(node, layer, place) }] } });
  const gradient = () => {
    const colors = (layers[0]?.colors ?? ['#5B8CFF', '#FF7A59']).map(c => resolveToken(c, doc.tokens).literal || '#5B8CFF');
    const g = convertLayer({ type: 'solid', color: colors[0] }, 'gradient') as Extract<Layer, { type: 'gradient' }>;
    return { ...g, gradient: { ...g.gradient, stops: g.gradient.stops.map((stop, i) => ({ ...stop, color: colors[i] ?? colors.at(-1)! })) } };
  };

  return <>
    {layers.map((layer, index) => {
      const enabled = layer.enabled !== false;
      const isMediaEffect = layer.kind !== 'custom' && SHADER_PRESETS[layer.kind].category === 'effect';
      const showColors = !isMediaEffect || node.type === 'frame';
      return <div key={`${node.id}-${index}-${layer.kind}`} className="ins-rows">
        <div className={`ins-row${enabled ? '' : ' is-off'}`}>
          <Select label={`Shader layer ${index + 1}`} lead={layers.length > 1 ? undefined : Sparkles} className="ins-row-main" value={kindLabel(layer)}
            items={() => kindChoices(layer.kind, kind => replaceKind(index, kind))} />
          {index === 0 && node.type === 'frame' && layers.length === 1 && <>
            <Tooltip label="Fill type"><IconButton icon={Sparkles} label="Shader fill type" aria-haspopup="menu" aria-expanded={!!fillMenu}
              onClick={event => setFillMenu(fillMenu ? null : event.currentTarget.getBoundingClientRect())} /></Tooltip>
            {fillMenu && <Menu anchor={fillMenu} align="end" label="Fill type" onClose={() => setFillMenu(null)} items={[
              choice('Solid', false, () => swap({ type: 'solid', color: firstColor }), Square),
              choice('Gradient', false, () => swap(gradient()), Blend),
              choice('Image', false, () => {
                const targetFile = file, nodeId = node.id;
                uploadImage(targetFile, url => {
                  if (client.mirror.file !== targetFile || !client.mirror.renderer.element(nodeId)) return;
                  swap({ type: 'image', url: `url("${url}")` }, { size: 'cover', position: 'center', repeat: 'no-repeat' });
                });
              }, ImageIcon),
              choice('Shader', true, () => {}, Sparkles)]} />}
          </>}
          {/* One move per row reaches every order and leaves room for the name. */}
          {layers.length > 1 && (index
            ? <Tooltip label="Move up"><IconButton icon={ArrowUp} label={`Move shader ${index + 1} up`} onClick={() => moveLayer(index, index - 1)} /></Tooltip>
            : <Tooltip label="Move down"><IconButton icon={ArrowDown} label="Move shader 1 down" onClick={() => moveLayer(0, 1)} /></Tooltip>)}
          {layers.length > 1 && <Eye_ on={enabled} label={`shader ${index + 1}`} onToggle={() => updateLayer(index, { enabled: !enabled })} />}
          {showColors && <Tooltip label="Add color"><IconButton icon={Plus} label="Add shader color" disabled={layer.colors.length >= 4}
            onClick={() => updateLayer(index, { colors: [...layer.colors, layer.colors.at(-1)!] })} /></Tooltip>}
          <Remove label="shader" onRemove={() => removeLayer(index)} />
        </div>
        {enabled && <>
          {showColors && layer.colors.map((color, i) => {
            const { literal, token } = resolveToken(color, doc.tokens);
            return <div key={`${index}-${i}-${layer.colors.length}`} className="ins-row">
              <ColorField label={`Shader color ${i + 1}`} value={literal} token={token} tokens={doc.tokens}
                onCommit={css => { const next = toHex(css); if (next && next !== color) updateLayer(index, { colors: layer.colors.map((c, k) => k === i ? next : c) }); }}
                onBind={name => updateLayer(index, { colors: layer.colors.map((c, k) => k === i ? `var(${name})` : c) })}
                onDetach={() => literal && updateLayer(index, { colors: layer.colors.map((c, k) => k === i ? (toHex(literal) ?? '#000000') : c) })} />
              <Remove label={`shader color ${i + 1}`} disabled={layer.colors.length <= 2} onRemove={() => updateLayer(index, { colors: layer.colors.filter((_, k) => k !== i) })} />
            </div>;
          })}
          <div className="ins-grid">
            <NumberField label="Shader speed" lead="S" value={String(layer.speed)} {...decimal(SPEED, 0.1)} onCommit={css => updateLayer(index, { speed: Number(css) })} />
            <NumberField label="Shader scale" lead="Z" value={String(layer.scale)} {...decimal(SCALE, 0.05)} onCommit={css => updateLayer(index, { scale: Number(css) })} />
          </div>
          <ControlFields layer={layer} doc={doc} onParam={(name, value) => updateLayer(index, { params: { ...(layer.params ?? {}), [name]: value } })} />
        </>}
      </div>;
    })}
    {layers.length < MAX_SHADER_LAYERS && <div className="ins-row">
      <span className="ins-row-name ins-row-value">
        {stats.passes > 4 ? `${stats.passes} passes — consider downsampling` : `${stats.passes} ${stats.passes === 1 ? 'pass' : 'passes'}${stats.feedback ? ' · feedback' : ''}`}
      </span>
      <Tooltip label="Add shader layer"><IconButton icon={Plus} label="Add shader layer" aria-haspopup="menu" aria-expanded={!!addMenu}
        onClick={event => setAddMenu(addMenu ? null : event.currentTarget.getBoundingClientRect())} /></Tooltip>
      {addMenu && <Menu anchor={addMenu} align="end" label="Add shader layer" onClose={() => setAddMenu(null)}
        items={kindChoices('' as ShaderKind, kind => commitLayers([...layers, defaultLayer(kind)]))} />}
    </div>}
  </>;
}
