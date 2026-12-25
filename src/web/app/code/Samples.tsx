import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Component, Image, LayoutGrid, Square, Type } from 'lucide-react';
import type { FramePick, LayerInfo } from '../../../shared/code.ts';
import { Disclosure, PlainButton, Segmented, SelectTrigger, Skeleton } from '../ui/controls.tsx';
import { variants, type Example, type Family, type Mount } from './astro-elements.ts';
import { subscribeSample, useFrameSlot } from './frameQueue.ts';
import './Samples.css';

const states = [['rest', 'Default'], ['hover', 'Hover'], ['focus-visible', 'Focus'], ['active', 'Active'], ['disabled', 'Disabled'], ['open', 'Open']];

export function exampleKey(e: Example) {
  return [e.mount.id, e.source, e.instanceHint].join(':');
}

// Reuse the approved board's isolated runner, including its scoped CSS, props and inherited theme.
function SampleFrame({ example, forced, onInspect, crop, eager }: {
  example: Pick<Example,'mount' | 'source' | 'instanceHint' | 'name'>; crop?: LayerInfo; forced: string; onInspect?: (pick: FramePick) => void; eager?: boolean }) {
  const host = useRef<HTMLSpanElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const rectRef = useRef<FramePick['rect'] | undefined>(undefined);
  const { mount, source, instanceHint } = example;
  const mountId = useMemo(() => crypto.randomUUID(), [mount.url, source, instanceHint]);
  const [ready, setReady] = useState(false);
  const queued = useFrameSlot(host, !eager, ready);
  const shouldMount = !!eager || queued;
  const src = '/code-frame?' + new URLSearchParams({ url:mount.url, mountId, specimen:source, instance:String(instanceHint), ...(crop && {crop:'1'}) });
  useEffect(() => { rectRef.current = undefined; setReady(false); }, [mountId]);
  useEffect(() => {
    if (!shouldMount) return;
    const el = frame.current;
    const viewport = el?.parentElement;
    if (!el || !viewport) return;
    const fit = () => {
      const rect = rectRef.current;
      if (!crop || !rect) return;
      const {x,y,width,height} = rect;
      if (width <= 0 || height <= 0) return;
      const w = viewport.clientWidth, h = viewport.clientHeight;
      const scale = Math.max(0.05, Math.min(1, (w - 16) / width, (h - 16) / height));
      el.style.clipPath = 'inset(' + [y,crop.width-x-width,crop.height-y-height,x].map(n=>n+'px').join(' ') + ')';
      el.style.transform = `translate(${(w-width*scale)/2-x*scale}px,${(h-height*scale)/2-y*scale}px) scale(${scale})`;
    };
    const resize = crop && new ResizeObserver(fit);
    resize?.observe(viewport);
    const apply = () => frame.current?.contentWindow?.postMessage({type:'state', state:forced, mountId}, location.origin);
    const unsubscribe = subscribeSample(mountId, (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data.type === 'specimen-ready') {
        apply();
        if (!crop) setReady(true);
      }
      if (event.data.type === 'inspect') {
        rectRef.current = event.data.rect;
        fit();
        setReady(true);
        onInspect?.(event.data);
      }
    });
    apply();
    return () => { resize?.disconnect(); unsubscribe(); };
  }, [shouldMount, mountId, forced, onInspect, crop?.width, crop?.height]);
  return <span ref={host} className="skeleton-fill">
    {!ready && <Skeleton fill />}
    {shouldMount && <iframe key={mountId} ref={frame} src={src}
      className={ready ? 'skeleton-frame is-ready' : 'skeleton-frame'}
      style={crop && {width:crop.width, height:crop.height, transformOrigin:'top left'}} tabIndex={-1} aria-hidden title={example.name + ' preview'} />}
  </span>;
}

// globalState: the System bar's preview state. The chosen sample's own state wins over it.
export const SampleRow = memo(function SampleRow({ family, selected, forced, globalState = 'rest', choose, mark }: {
  mark?: ReactNode; family: Family; selected?: Example; forced: string; globalState?: string; choose: (example: Example, tile?: HTMLElement) => void;
}) {
  const all = family.examples, first = all[0], component = first.kind === 'component';
  const options = variants(all);
  const shown = component ? [selected ?? first] : options;
  const count = component ? all.length : options.length;
  return <article id={component ? 'sys-cmp-'+family.id : 'sys-el-'+family.id}
    className={'code-element-card sample-row' + (component || first.kind === 'button' ? ' is-wide' : '')}>
    <div className="sample-title">
      <span className="code-element-title">{family.name}</span>
      {count > 1 && first.kind !== 'badge' && <small>{count} {component ? 'instances' : 'variants'}</small>}
    </div>
    <div className="sample-examples">
      {shown.map(option => {
        const active = selected?.variant === option.variant;
        const example = active && selected ? selected : option;
        return <PlainButton key={option.variant} className="interactive sample-tile" data-kind={first.kind}
          aria-pressed={!!active} aria-label={family.name + ' ' + (option.variant || option.label)}
          onClick={(e) => choose(example, e.currentTarget)}>
          <SampleFrame example={example} forced={active && forced !== 'rest' ? forced : globalState} />
        </PlainButton>;
      })}
    </div>
    {mark}
  </article>;
});

function difference(pick: FramePick, state: string) {
  const {styles, tokens} = pick;
  if (state === 'focus-visible' && styles['outline-style'] !== 'none') {
    const color = styles['outline-color'];
    return ['Outline', (tokens['outline-color']?.slice(2) || color) + ' · ' + styles['outline-width'], color];
  }
  const matrix = styles.transform?.match(/^matrix\(([\d.]+), 0, 0, ([\d.]+), 0, 0\)$/);
  if (matrix && matrix[1] === matrix[2]) return ['Scale', Number((Number(matrix[1])*100).toFixed(2)) + '%'];
  const bg = styles['background-color'];
  return bg && bg !== 'rgba(0, 0, 0, 0)' ? ['Background', tokens['background-color']?.slice(2) || bg, bg] : ['Background','Transparent'];
}

type Picker = { forced: string; force: (s: string) => void };
function StatePicker({supported, forced, force}: Picker & {supported: string[]}) {
  const available = states.filter(([key]) => key === 'rest' || supported.includes(key));
  if (available.length < 2) return null;
  return <Segmented size="small" fill label="Element state" value={forced} onChange={force}
    options={available.map(([value, label]) => ({ value, label }))} />;
}

function SampleDetails({children}: {children: ReactNode}) {
  const [details, setDetails] = useState(false);
  return <>
    <Disclosure className="sample-details" label="Details" open={details} onToggle={() => setDetails(!details)} />
    {details && children}
  </>;
}

export function layerName({layer, content, styles}: FramePick) {
  const tag = layer?.tag ?? '';
  if (/^h[1-6]$/.test(tag)) return 'Heading';
  if (content?.value.trim() || ['p','label','strong','em'].includes(tag)) return 'Text';
  if (['img','picture','video','canvas'].includes(tag)) return 'Image';
  if (['svg','path'].includes(tag)) return 'Graphic';
  if (styles.display?.includes('grid')) return 'Grid';
  if (styles.display?.includes('flex')) return 'Stack';
  return 'Frame';
}

export function LayerInspector({pick, mount, forced, force, scope, children}: Picker & {
  pick: FramePick; mount?: Mount; scope?: ReactNode; children: ReactNode;
}) {
  const {layer, styles, tokens, rect} = pick;
  const name = layerName(pick);
  const text = name === 'Text' || name === 'Heading';
  const graphic = name === 'Graphic' || name === 'Image';
  const Icon = text ? Type : graphic ? Image : LayoutGrid;
  const family = styles['font-family']?.split(',')[0].replace(/['"]/g, '');
  const dimensions = [rect.width, rect.height].map(n => Math.round(n * 10) / 10).join(' × ');
  const colour = tokens.color?.slice(2) || styles.color;
  return <>
    <section className="sample-inspector">
      <div className="code-id-title">
        <Icon size={14} strokeWidth={1.5} className="ins-icon" aria-hidden /><h2>{name}</h2>
        <small>{dimensions}</small>
      </div>
      {scope}
      {layer && mount && rect.width > 0 && rect.height > 0 &&
        <div className="sample-preview" role="img" aria-label={pick.content?.value.trim() || name} style={{backgroundColor:styles.surface}}>
          <SampleFrame eager example={{mount, name, source:pick.source, instanceHint:pick.instanceHint}} forced={forced} crop={layer} />
        </div>}
      <StatePicker supported={layer?.states ?? []} forced={forced} force={force} />
      {text && <>
        <div className="sample-value"><span>Type</span><span>{family} · {styles['font-weight']} · {styles['font-size']}</span></div>
        <div className="sample-value"><span>Color</span><i style={{backgroundColor:styles.color}}/><span title={styles.color}>{colour}</span></div>
      </>}
      {!text && !graphic && <>
        {name === 'Stack' && <div className="sample-value"><span>Direction</span><span>{styles['flex-direction']?.startsWith('column') ? 'Vertical' : 'Horizontal'}</span></div>}
        {styles.gap && styles.gap !== 'normal' && <div className="sample-value"><span>Gap</span><span>{styles.gap}</span></div>}
        {styles.padding && styles.padding !== '0px' && <div className="sample-value"><span>Padding</span><span>{styles.padding}</span></div>}
      </>}
    </section>
    <SampleDetails>{children}</SampleDetails>
  </>;
}

export function SampleInspector({ example, options, forced, force, choose, scope, children }: {
  example: Example; options: Example[]; forced: string; force: (s: string) => void; choose: (e: Example) => void; scope?: ReactNode; children: ReactNode;
}) {
  const [pick, setPick] = useState<FramePick>();
  const component = example.kind === 'component';
  const Icon = component ? Component : Square;
  const property = component || example.kind === 'badge' ? 'Status' : 'Variant';
  const [prop, value, color] = pick ? difference(pick, forced) : [];
  const showLabel = !!example.label && !component && example.kind !== 'badge';
  return <>
    <section className="sample-inspector">
      <div className="code-id-title">
        <Icon size={14} strokeWidth={1.5} className="ins-icon" aria-hidden /><h2>{example.name}</h2>
        <small>{component ? 'Component' : 'Element'}</small>
      </div>
      {scope}
      <div className="sample-preview">
        <SampleFrame eager example={example} forced={forced} onInspect={setPick} />
      </div>
      <StatePicker supported={example.states} forced={forced} force={force} />
      <div className="sample-value" aria-live="polite">
        <span>{prop}</span>{color && <i style={{backgroundColor:color}} />}<span title={value}>{value}</span>
      </div>
    </section>
    {(options.length > 1 || showLabel) && <section className="sample-properties">
      {options.length > 1 && <div className="sample-value"><span>{property}</span>
        <SelectTrigger label={property} value={example.variant || example.label} items={() => options.map(e => ({
          label: e.variant || e.label, checked: e.variant === example.variant, onSelect: () => choose(e),
        }))} />
      </div>}
      {showLabel && <div className="sample-value"><span>{example.kind === 'field' ? 'Placeholder' : 'Label'}</span><span title={example.label}>{example.label}</span></div>}
    </section>}
    <SampleDetails>{children}</SampleDetails>
  </>;
}
