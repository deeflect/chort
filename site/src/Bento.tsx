import type { CSSProperties } from 'react';
import { Undo2 } from 'lucide-react';
import { Pin } from './Pin.tsx';
import { Swap } from './Swap.tsx';
import { Comet } from './WorkingOutline.tsx';
import { GlyphMark } from './GlyphMark.tsx';
import './bento.css';

// ~6k: the full tool list is 23,410 bytes (measured 2026-11-16); tokens are an estimate, hence the ~.
export const NUMBERS: [string, string][] = [['$0', 'Free during beta'], ['~6k', "Tokens for the whole tool list in your agent's context"], ['75,953', 'Agent calls from my own design sessions with similar MCP tools']];

const Diamond = ({ filled }: { filled?: boolean }) => <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M5 0.5 L9.5 5 L5 9.5 L0.5 5 Z" className={filled ? 'fill' : 'stroke'} /></svg>;
// A number whose digits roll one turn on hover (bento.css .b-roll); the copy below each digit is CSS, so the text stays the number.
const Roll = ({ value }: { value: string }) => {
  let n = 0;
  return <>{[...value].map((c, i) => /\d/.test(c) ? <span key={i} className="b-roll"><span data-d={c} style={{ '--i': n++ } as CSSProperties}>{c}</span></span> : c)}</>;
};
const Dash = () => <svg width="48" height="2" viewBox="0 0 48 2" aria-hidden><path d="M6 1 H42" className="dash" /></svg>;

// Landed in two passes, like an agent builds it: the text row by row, then the small graphics row by row (data-pass="2"); the sheet wears the comet meanwhile.
export function Bento() {
  return <section className="bento" data-comet="bento">
    <div className="sheet" data-land="b1" data-build="numbers" data-bare>
      <Comet block="bento" radius={14} />
      <div className="b-row">
        {NUMBERS.map(([value, label], index) => <div key={value} className="b-cell b-number" data-land="b1" data-build="numbers"><p className="b-value"><Roll value={value} /></p><p className="b-label">{label}</p>{index === 1 && <Pin id="numbers" />}</div>)}
      </div>
      <div className="b-row">
        <div className="b-cell b-wide">
          <div className="b-art b-html" data-land="b2a" data-pass="2">
            <div className="b-plan"><Swap id="plan" /></div>
            <pre className="b-code"><span>{'<article class="plan">'}</span><span className="b-code-hit">{'  <h2>$0</h2>'}</span><span>{'</article>'}</span></pre>
          </div>
          <p className="b-label" data-land="b2t">Real HTML. Exports JSX and Tailwind</p>
        </div>
        <div className="b-cell">
          <div className="b-art b-tokens" data-land="b2a" data-pass="2">
            <span className="b-token"><i />--ink</span>
            <svg width="40" height="96" viewBox="0 0 40 96" aria-hidden><path d="M0 48 H20 M20 16.5 V79.5 M20 16.5 H40 M20 48 H40 M20 79.5 H40" className="stroke" /></svg>
            <svg width="58" height="96" viewBox="0 0 58 96" aria-hidden>{[6.5, 38.5, 69.5].map(y => <rect key={y} x="0.5" y={y} width="56" height="20" rx="4" className="stroke" />)}</svg>
          </div>
          <p className="b-label" data-land="b2t"><Swap id="token" /></p>
        </div>
      </div>
      <div className="b-row">
        <div className="b-cell">
          <div className="b-art b-component" data-land="b3a" data-pass="2">
            <span className="b-main"><Diamond filled />Plan</span>
            <span className="b-instances">{[0, 1, 2].map(i => <span key={i}><Diamond /></span>)}</span>
          </div>
          <p className="b-label" data-land="b3t">One main, every instance</p>
        </div>
        <div className="b-cell">
          <div className="b-art b-styles" data-land="b3a" data-pass="2">
            <div><span>Fill</span><span className="b-field is-on"><i /><span className="b-fill"><span>#EDEDED</span><span aria-hidden>#D6453D</span></span></span></div>
            <div><span>Radius</span><span className="b-field">16</span></div>
            <div><span>Gap</span><span className="b-field">12</span></div>
          </div>
          <p className="b-label" data-land="b3t">Every style is a control</p>
        </div>
        <div className="b-cell">
          <div className="b-art b-resolve" data-land="b3a" data-pass="2">
            <span className="b-pin">D</span><Dash /><GlyphMark size={20} /><Dash />
            <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden><circle cx="14" cy="14" r="13.5" className="stroke-fg" /><path d="M9 14.5 L12.5 18 L19 10.5" className="stroke-fg check" pathLength={1} /></svg>
          </div>
          <p className="b-label" data-land="b3t"><Swap id="resolve" /></p>
          <Pin id="resolve" land="b3t" />
        </div>
      </div>
      <div className="b-row">
        <div className="b-cell">
          <div className="b-art b-undo" data-land="b4a" data-pass="2">
            <div className="b-calls"><span>write_html</span><span>update_styles</span><s>delete_nodes</s></div>
            <Undo2 size={28} strokeWidth={1.5} aria-hidden />
          </div>
          <p className="b-label" data-land="b4t"><Swap id="undo" /></p>
        </div>
        <div className="b-cell b-wide">
          <div className="b-art b-files" data-land="b4a" data-pass="2">
            <span className="b-file"><svg width="14" height="14" viewBox="0 0 24 24" aria-hidden><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z M14 3v6h6" className="stroke-fg" /></svg>pricing.html</span>
            <div className="b-log">
              <p><span className="b-hash">a1f3c2</span><span>Middle plan, now dark</span></p>
              <p><span>7be901</span><span>Three plans, all $0</span></p>
              <p><span>e4d3a8</span><span>Pricing board</span></p>
            </div>
          </div>
          <p className="b-label" data-land="b4t">Your files. Git is history</p>
        </div>
      </div>
    </div>
  </section>;
}
