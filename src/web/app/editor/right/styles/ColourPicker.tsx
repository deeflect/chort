import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Pipette } from 'lucide-react';
import { formatCss, fromHsl, fromOklch, fromP3, hsvToRgb, looseColor, parseCss, rgbToHex, rgbToHsv, toHsl, toOklch, toP3, type Colour, type Format, type Gamut, type Hsv, type Rgb } from '../../../../inspect/color.ts';
import { IconButton, Segmented } from '../../../ui/controls.tsx';
import { aside } from '../../../ui/float.ts';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { formatPercent, parsePercent } from './logic.ts';
import { NumberField } from './NumberField.tsx';
import { Picker, type PickerRow } from './Picker.tsx';

type EyeDropperApi = { open: () => Promise<{ sRGBHex: string }> };
const eyeDropper = (window as unknown as { EyeDropper?: new () => EyeDropperApi }).EyeDropper;

// Pointer drag on a track with pointer capture: fractions 0..1 while moving, one commit on release (one undo step).
function track(event: React.PointerEvent<HTMLElement>, move: (x: number, y: number) => void, commit: () => void) {
  if (event.button !== 0) return;
  const el = event.currentTarget, box = el.getBoundingClientRect();
  const at = (e: { clientX: number; clientY: number }) => move(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)), Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)));
  el.setPointerCapture(event.pointerId);
  at(event);
  const onMove = (e: PointerEvent) => at(e);
  const onUp = () => { el.removeEventListener('pointermove', onMove); el.removeEventListener('pointerup', onUp); el.removeEventListener('pointercancel', onUp); commit(); };
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);
}

// A value parseCss cannot read (named, lab(), color-mix()) opens as Hex through the platform's sRGB reading.
export const readColour = (value: string): Colour | null => parseCss(value) ?? (() => { const loose = parseCss(looseColor(value) ?? ''); return loose && { ...loose, format: 'hex' as const }; })();

const clamp = (c: Rgb) => c.map(v => Math.min(1, Math.max(0, v))) as Rgb;
const fixed = (n: number, digits: number) => String(Math.round(n * 10 ** digits) / 10 ** digits);
const FORMATS = [['hex', 'Hex'], ['rgb', 'RGB'], ['hsl', 'HSL'], ['oklch', 'OKLCH']] as const;
// Channel fields per format: label, letter, read from the colour, write back; numbers in the units the field shows.
type Channel = { label: string; lead: string; max: number; digits: number };
const CHANNELS: Record<Exclude<Format, 'hex'>, Channel[]> = {
  rgb: [{ label: 'Red', lead: 'R', max: 255, digits: 0 }, { label: 'Green', lead: 'G', max: 255, digits: 0 }, { label: 'Blue', lead: 'B', max: 255, digits: 0 }],
  hsl: [{ label: 'Hue', lead: 'H', max: 360, digits: 0 }, { label: 'Saturation', lead: 'S', max: 100, digits: 0 }, { label: 'Lightness', lead: 'L', max: 100, digits: 0 }],
  oklch: [{ label: 'Lightness', lead: 'L', max: 100, digits: 1 }, { label: 'Chroma', lead: 'C', max: 0.4, digits: 3 }, { label: 'Hue', lead: 'H', max: 360, digits: 0 }],
};

// Colour popover: Custom (gamut, square, hue, alpha, eyedropper, format and values) or Tokens (the token list).
export function ColourPicker({ anchor, label, value, token, rows, onCommit, onBind, onDetach, onClose }: {
  anchor: DOMRect; label: string; value: string; token?: string; rows: PickerRow[];
  onCommit: (css: string) => void; onBind: (token: string) => void; onDetach?: () => void; onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'custom' | 'tokens'>(token ? 'tokens' : 'custom');
  const stored = readColour(value) ?? { rgb: [0, 0, 0] as Rgb, alpha: 1, format: 'hex' as const, gamut: 'srgb' as const };
  const [format, setFormat] = useState<Format>(stored.format);
  const [gamut, setGamut] = useState<Gamut>(stored.gamut);
  // The square and hue strip work in the chosen gamut's own coordinates.
  const space = (rgb: Rgb) => clamp(gamut === 'p3' ? toP3(rgb) : rgb);
  const back = (coords: Rgb) => gamut === 'p3' ? fromP3(coords) : coords;
  const paint = (coords: Rgb) => gamut === 'p3' ? `color(display-p3 ${coords.map(c => fixed(c, 4)).join(' ')})` : rgbToHex(coords);
  // While dragging the local colour leads; it falls back to the stored one after each commit.
  const [drag, setDrag] = useState<{ hsv: Hsv; alpha: number } | null>(null);
  const live = useRef<{ hsv: Hsv; alpha: number } | null>(null);
  const base = { hsv: rgbToHsv(space(stored.rgb)), alpha: stored.alpha };
  const [hue, setHue] = useState(base.hsv.h); // kept when the colour is grey and its hue is lost
  const { hsv, alpha } = drag ?? { hsv: { ...base.hsv, h: base.hsv.s && base.hsv.v ? base.hsv.h : hue }, alpha: base.alpha };
  const coords = hsvToRgb(hsv), rgb = drag ? back(coords) : stored.rgb;
  const [draft, setDraft] = useState<{ hex?: string; alpha?: string }>({});

  useLayoutEffect(() => { aside(anchor, root.current!, 8); }, [anchor, mode]);
  // Closing from a field inside (Enter, Escape) hands focus back to the swatch, as Popover does.
  useLayoutEffect(() => { const opener = document.activeElement as HTMLElement | null; return () => { if (opener?.isConnected) opener.focus(); }; }, []);
  useLayoutEffect(() => {
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onClose(); };
    // Escape with focus outside (on the swatch) closes this first; the canvas skips a prevented key.
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); onClose(); } };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape); };
  }, [onClose]);

  // Writes only when the CSS text changes, so opening, closing or re-picking the same colour writes nothing.
  const emit = (next: Rgb, nextAlpha = alpha, nextFormat = format, nextGamut = gamut) => {
    const css = formatCss(next, Math.round(nextAlpha * 100) / 100, nextFormat, nextGamut);
    if (css !== value) onCommit(css);
  };
  const update = (next: Partial<{ hsv: Hsv; alpha: number }>) => {
    const value = { hsv, alpha, ...live.current, ...next };
    live.current = value; setDrag(value); setHue(value.hsv.h);
  };
  const commit = () => {
    const value = live.current;
    live.current = null; setDrag(null);
    if (value) emit(back(hsvToRgb(value.hsv)), value.alpha);
  };
  const hex = rgbToHex(coords);
  const commitHex = (text: string) => {
    setDraft({});
    const digits = text.trim().replace(/^#/, '');
    // Hex digits are coordinates in the current gamut; anything else is read as a CSS colour.
    const isHex = /^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(digits);
    const typed = isHex ? parseCss(`#${digits}`) : readColour(text);
    if (typed && (!isHex || rgbToHex(typed.rgb) !== hex)) emit(isHex ? back(typed.rgb) : typed.rgb);
  };
  const commitAlpha = (text: string) => {
    setDraft({});
    const next = parsePercent(text);
    if (next !== null) emit(rgb, next);
  };
  const keys = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); onClose(); } // prevented: focus lands on the swatch, which Enter would press again
    if (event.key === 'Escape') { event.stopPropagation(); setDraft({}); onClose(); }
  };
  const pure = paint(hsvToRgb({ h: hsv.h, s: 1, v: 1 }));
  const hues = [[1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 0, 0]].map(c => paint(c as Rgb)).join(', ');

  // Channel values in the field's units, and the colour they make.
  const channels = format === 'hex' ? [] : format === 'rgb' ? coords.map(c => c * 255)
    : format === 'hsl' ? (([h, s, l]) => [h, s * 100, l * 100])(toHsl(coords)) : (([L, C, H]) => [L * 100, C, H])(toOklch(rgb));
  const fromChannels = (next: number[]): Rgb => format === 'rgb' ? back(next.map(c => c / 255) as Rgb)
    : format === 'hsl' ? back(fromHsl([next[0], next[1] / 100, next[2] / 100])) : fromOklch([next[0] / 100, next[1], next[2]]);
  const segments = <T extends string>(name: string, items: readonly (readonly [T, string])[], current: T, pick: (next: T) => void) =>
    <Segmented row className="colour-modes" label={name} value={current} options={items.map(([next, text]) => ({ value: next, label: text }))} onChange={pick} />;

  return createPortal(<div ref={root} className="colour" role="dialog" aria-label={label}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } else if (event.key === 'Enter') event.stopPropagation(); /* stays inside, not the popover under it */ }}>
    {segments('Colour mode', [['custom', 'Custom'], ['tokens', 'Tokens']] as const, mode, setMode)}
    {mode === 'tokens'
      ? <Picker inline label={`${label} tokens`} rows={rows} onPick={onBind} onDetach={onDetach} onClose={onClose} />
      : <div className="colour-body">
          {segments('Gamut', [['srgb', 'sRGB'], ['p3', 'P3']] as const, gamut, next => { setGamut(next); emit(rgb, alpha, format, next); })}
          {/* Painted with gradients; the one place where CSS gradients draw the control itself. */}
          <div className="colour-square" style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${pure})` }}
            role="slider" aria-label="Saturation and brightness" aria-valuetext={formatCss(rgb, 1, format, gamut)} tabIndex={0}
            onPointerDown={event => track(event, (x, y) => update({ hsv: { h: hsv.h, s: x, v: 1 - y } }), commit)}>
            <span className="colour-knob" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: paint(coords) }} aria-hidden />
          </div>
          <div className="colour-sliders">
            {eyeDropper && <Tooltip label="Pick from screen"><IconButton icon={Pipette} label="Pick from screen" className="colour-dropper"
              onClick={() => new eyeDropper().open().then(({ sRGBHex }) => { const next = parseCss(sRGBHex); if (next) emit(next.rgb); }, () => {})} /></Tooltip>}
            <div className="colour-tracks">
              <div className="colour-track colour-hue" style={{ background: `linear-gradient(to right, ${hues})` }} role="slider" aria-label="Hue" aria-valuemin={0} aria-valuemax={360} aria-valuenow={Math.round(hsv.h)} tabIndex={0}
                onPointerDown={event => track(event, x => update({ hsv: { ...hsv, h: x * 360 } }), commit)}>
                <span className="colour-knob" style={{ left: `${hsv.h / 3.6}%`, background: pure }} aria-hidden />
              </div>
              <div className="colour-track colour-alpha" style={{ '--colour': paint(coords) } as React.CSSProperties} role="slider" aria-label="Opacity" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(alpha * 100)} tabIndex={0}
                onPointerDown={event => track(event, x => update({ alpha: x }), commit)}>
                <span className="colour-knob" style={{ left: `${alpha * 100}%`, background: paint(coords), opacity: alpha }} aria-hidden />
              </div>
            </div>
          </div>
          {segments('Format', FORMATS, format, next => { setFormat(next); emit(rgb, alpha, next); })}
          <div className="colour-values">
            {format === 'hex'
              ? <label className="field field-row ins-field colour-hex">
                  <span className="mono ins-letter" aria-hidden>#</span>
                  <input className="mono" aria-label={`${label} hex`} value={draft.hex ?? hex.slice(1)} spellCheck={false}
                    onChange={event => setDraft({ hex: event.currentTarget.value })} onKeyDown={keys} onBlur={event => commitHex(event.currentTarget.value)} />
                </label>
              : CHANNELS[format].map((channel, index) => <NumberField key={`${format}-${index}`} className="colour-channel" label={`${label} ${channel.label.toLowerCase()}`} lead={channel.lead}
                  value={fixed(channels[index], channel.digits)} format={css => css}
                  parse={text => { const n = parseFloat(text); return Number.isFinite(n) ? String(Math.min(channel.max, Math.max(0, n))) : null; }}
                  stepBy={(css, delta) => String(Math.min(channel.max, Math.max(0, Number(fixed(parseFloat(css) + delta * (channel.max < 1 ? 0.01 : 1), channel.digits)))))}
                  onCommit={css => emit(fromChannels(channels.map((c, i) => i === index ? parseFloat(css) : c)))} />)}
            <label className="field field-row ins-field colour-opacity">
              <input className="mono" aria-label={`${label} opacity`} value={draft.alpha ?? formatPercent(alpha)} spellCheck={false}
                onChange={event => setDraft({ alpha: event.currentTarget.value })} onKeyDown={keys} onBlur={event => commitAlpha(event.currentTarget.value)} />
            </label>
          </div>
        </div>}
  </div>, document.body);
}
