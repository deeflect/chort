import { useEffect, useMemo, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import type { CodeToken } from '../../../shared/code.ts';
import { ColourPicker } from '../editor/right/styles/ColourPicker.tsx';
import { Disclosure, IconButton, PlainButton, Skeleton } from '../ui/controls.tsx';
import { reducedMotion as osReducedMotion } from '../ui/motion.ts';
import { Tooltip } from '../ui/Tooltip.tsx';
import { shortTokenName } from './TokenField.tsx';
import type { ProjectState } from './useProject.ts';

function parseBezier(css?: string): [number, number, number, number] {
  const m = /cubic-bezier\(\s*([\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*([\d.]+)\s*,\s*(-?[\d.]+)\s*\)/.exec(css ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : [0.22, 1, 0.36, 1];
}

function bezierPath([x1, y1, x2, y2]: [number, number, number, number]) {
  const sx = (x: number) => (8 + x * 144).toFixed(1);
  const sy = (y: number) => (76 - y * 64).toFixed(1);
  return `M ${sx(0)} ${sy(0)} C ${sx(x1)} ${sy(y1)}, ${sx(x2)} ${sy(y2)}, ${sx(1)} ${sy(1)}`;
}

function sampleBezier([x1, y1, x2, y2]: [number, number, number, number], t: number) {
  const u = 1 - t;
  const x = 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t;
  const y = 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t;
  return { x: 8 + x * 144, y: 76 - y * 64 };
}

function pickPalette(tokens: CodeToken[]) {
  const colors = tokens.filter((t) => t.group === 'Colors');
  const preferred = ['background', 'card', 'muted', 'border', 'foreground', 'primary', 'live', 'accent'];
  const picked: CodeToken[] = [];
  for (const name of preferred) {
    const found = colors.find((c) => shortTokenName(c.name) === name);
    if (found && !picked.includes(found)) picked.push(found);
  }
  for (const c of colors) {
    if (picked.length >= 8) break;
    if (!picked.includes(c)) picked.push(c);
  }
  return picked;
}

// Marks what a tile draws without a project token behind it, so a stand-in never reads as the project's own value.
function Placeholder({ missing }: { missing: (string | false)[] }) {
  const names = missing.filter(Boolean);
  if (!names.length) return null;
  return <small>{names.length === missing.length ? 'Placeholder — no project tokens yet' : `Placeholder ${names.join(' and ')}`}</small>;
}

export function FoundationsBand({
  state,
  open,
  onToggle,
  speed,
  reducedMotion,
}: {
  state: ProjectState;
  open: boolean;
  onToggle: () => void;
  speed: number;
  reducedMotion: boolean;
}) {
  const [hoveredSwatch, setHoveredSwatch] = useState<CodeToken | null>(null);
  const [picker, setPicker] = useState<{ token: CodeToken; anchor: DOMRect; hash: string } | null>(null);
  const [motionT, setMotionT] = useState(1);
  const animRef = useRef(0);

  const tokens = useMemo(() => state.theme.tokens.filter(t => !t.theme), [state.theme.tokens]);
  const palette = useMemo(() => pickPalette(tokens), [tokens]);
  const fontDisplay = tokens.find((t) => t.name === '--font-display')?.value;
  const fontSans = tokens.find((t) => t.name === '--font-sans')?.value;
  const radii = useMemo(() => tokens.filter((t) => t.group === 'Radius').slice(0, 3), [tokens]);
  const toPx = (raw: string) => {
    const m = /^([\d.]+)\s*(rem|em|px)?$/i.exec(raw.trim());
    if (!m) return NaN;
    const n = parseFloat(m[1]);
    return m[2]?.toLowerCase() === 'rem' || m[2]?.toLowerCase() === 'em' ? n * 16 : n;
  };
  const spacingBase = useMemo(() => {
    const sp = tokens.find((t) => t.group === 'Spacing');
    const n = sp ? toPx(sp.value) : NaN;
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }, [tokens]);
  const typeSteps = useMemo(() => {
    const sizes = tokens
      .filter((t) => /^--text-/.test(t.name) && !t.name.slice(2).includes('--') && /\d/.test(t.value))
      .map((t) => Math.round(toPx(t.value)))
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => b - a)
      .slice(0, 4);
    return sizes;
  }, [tokens]);
  const easeToken = tokens.find((t) => t.name.includes('ease-out') || t.name.startsWith('--ease-'));
  const durToken = tokens.find(t => t.group === 'Motion' && /^--dur/.test(t.name) && /^(?:\d*\.)?\d+m?s$/.test(t.value));
  const duration = durToken?.value ?? '150ms';
  const hasCurve = easeToken?.value.includes('cubic-bezier(');
  const bezier = useMemo(() => parseBezier(easeToken?.value), [easeToken?.value]);
  const dotPos = sampleBezier(bezier, motionT);

  useEffect(() => () => cancelAnimationFrame(animRef.current), []);

  const playCurve = () => {
    cancelAnimationFrame(animRef.current);
    if (reducedMotion || osReducedMotion()) {
      setMotionT(1);
      return;
    }
    const ms = Math.max(1, parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000) / speed);
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      setMotionT(t);
      if (t < 1) animRef.current = requestAnimationFrame(step);
    };
    setMotionT(0);
    animRef.current = requestAnimationFrame(step);
  };

  const colorRows = tokens
    .filter((t) => t.group === 'Colors')
    .map((t) => ({
      key: t.name,
      label: shortTokenName(t.name),
      detail: t.value,
      swatch: t.value,
      checked: picker?.token.name === t.name,
    }));

  function saveColour(value: string) {
    if (!picker) return;
    void state.token(picker.token, value, picker.hash).then((hash) => {
      if (hash) setPicker((p) => p === picker ? { ...p, hash, token: { ...p.token, value } } : p);
    });
  }
  const shownSteps = typeSteps.length ? typeSteps : [48, 24, 15, 12];
  const radiusList = radii.length
    ? radii
    : ([
        { name: '--radius-sm', value: '3px', group: 'Radius', uses: 0 },
        { name: '--radius-md', value: '6px', group: 'Radius', uses: 0 },
        { name: '--radius-lg', value: '10px', group: 'Radius', uses: 0 },
      ] as CodeToken[]);

  return (
    <section className="code-sys-section" aria-label="Foundations">
      <Disclosure open={open} onToggle={onToggle} label="Foundations" trailing={open && tokens.length > 0 && <small>{state.theme.source ?? 'tokens.css'}</small>} />
      {open && (
        state.starting && !tokens.length ? (
          <div className="code-foundations" role="status" aria-label="Loading foundations">
            {['Palette', 'Typography', 'Spacing & Radius', 'Motion'].map((title) => (
              <article key={title} className="code-foundation-tile">
                <div className="code-tile-head"><span>{title}</span></div>
                <Skeleton className="code-palette-strip" />
              </article>
            ))}
          </div>
        ) : (
        <div className="code-foundations">
          <article id="sys-palette" className="code-foundation-tile">
            <div className="code-tile-head">
              <span>Palette</span>
              {!palette.length && <small>No colors</small>}
              {hoveredSwatch && (
                <span className="code-palette-tip">
                  {shortTokenName(hoveredSwatch.name)} {hoveredSwatch.value}
                </span>
              )}
            </div>
            <div className="code-palette-strip" onMouseLeave={() => setHoveredSwatch(null)}>
              {palette.map((t) => (
                <PlainButton
                  key={t.name}
                  className="code-palette-swatch"
                  disabled={!state.manualEditing}
                  style={{ background: t.value }}
                  aria-label={`${shortTokenName(t.name)} ${t.value}`}
                  title={`${shortTokenName(t.name)} · ${t.value}`}
                  onMouseEnter={() => setHoveredSwatch(t)}
                  onFocus={() => setHoveredSwatch(t)}
                  onClick={(e) => setPicker({ token: t, hash: state.theme.hash, anchor: e.currentTarget.getBoundingClientRect() })}
                />
              ))}
            </div>
          </article>

          <article id="sys-typography" className="code-foundation-tile">
            <div className="code-tile-head">
              <span>Typography</span>
            </div>
            <Placeholder missing={[!fontDisplay && 'display font', !fontSans && 'text font', !typeSteps.length && 'sizes']} />
            <div className="code-type-specimen">
              <span className="code-type-display" style={fontDisplay ? { fontFamily: fontDisplay } : undefined} title={fontDisplay ?? 'Display'}>
                Aa
              </span>
              <span className="code-type-sans" style={fontSans ? { fontFamily: fontSans } : undefined} title={fontSans ?? 'Sans'}>
                Aa
              </span>
            </div>
            <div className="code-type-bars" aria-hidden>
              {shownSteps.map((step, i) => (
                <div key={step + '-' + i} className="code-type-scale-row">
                  <span>{step}</span>
                  <span
                    className={`code-type-bar${i === 0 ? ' is-lg' : i === 1 ? ' is-md' : ' is-sm'}`}
                    style={{ width: `${Math.max(18, Math.round((step / shownSteps[0]) * 100))}%` }}
                  />
                </div>
              ))}
            </div>
          </article>

          <article id="sys-radius" className="code-foundation-tile">
            <div className="code-tile-head">
              <span>Spacing &amp; Radius</span>
            </div>
            <Placeholder missing={[!spacingBase && 'spacing', !radii.length && 'radii']} />
            <div className="code-radius-grid">
              {radiusList.map((r) => (
                <div key={r.name} className="code-radius-item" title={`${shortTokenName(r.name)} · ${r.value}`}>
                  <span className="code-radius-arc" style={{ borderTopLeftRadius: r.value }} />
                  <span>{r.value.replace(/px$/, '')}</span>
                </div>
              ))}
            </div>
            <div className="code-spacing-ruler" aria-hidden>
              <div className="code-spacing-ticks">
                {Array.from({ length: 17 }, (_, i) => (
                  <span key={i} className={`code-spacing-tick${i % 4 === 0 ? ' is-major' : ''}`} />
                ))}
              </div>
              <span>{spacingBase ?? 4}</span>
            </div>
          </article>

          <article id="sys-motion" className="code-foundation-tile">
            <div className="code-tile-head">
              <span>Motion</span>
              <Tooltip label="Preview easing curve">
                <IconButton icon={Play} size={12} label="Preview motion curve" className="code-motion-play" onClick={playCurve} />
              </Tooltip>
            </div>
            <Placeholder missing={[!hasCurve && 'curve', !durToken && 'duration']} />
            <svg className="code-motion-svg" viewBox="0 0 160 84" aria-label="Motion easing curve">
              <line x1="8" y1="12" x2="152" y2="12" className="code-curve-grid" />
              <line x1="8" y1="44" x2="152" y2="44" className="code-curve-grid" />
              <line x1="8" y1="76" x2="152" y2="76" className="code-curve-grid" />
              <line x1="56" y1="12" x2="56" y2="76" className="code-curve-grid" />
              <line x1="104" y1="12" x2="104" y2="76" className="code-curve-grid" />
              <path d="M 8 76 C 36 14, 72 12, 152 12" className="code-curve-spring" />
              <path d={bezierPath(bezier)} className="code-curve-ease" />
              <circle cx={dotPos.x} cy={dotPos.y} r="3" className="code-curve-dot" />
            </svg>
            <div className="code-motion-meta">
              <span>{hasCurve && easeToken ? shortTokenName(easeToken.name) : 'ease-out'}</span>
              <span>{duration}</span>
            </div>
          </article>
        </div>
        )
      )}
      {state.manualEditing && picker && (
        <ColourPicker
          anchor={picker.anchor}
          label={picker.token.name}
          value={picker.token.value}
          rows={colorRows}
          onClose={() => setPicker(null)}
          onCommit={saveColour}
          onBind={(ref) => saveColour(`var(${ref})`)}
        />
      )}
    </section>
  );
}
