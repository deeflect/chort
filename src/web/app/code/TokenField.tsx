import { useRef, useState } from 'react';
import type { CodeToken } from '../../../shared/code.ts';
import { ColourPicker, readColour } from '../editor/right/styles/ColourPicker.tsx';
import { Field, Swatch, SwatchButton } from '../ui/controls.tsx';
import type { ProjectState } from './useProject.ts';

export function shortTokenName(name: string) {
  return name.replace(/^--(?:color|radius|font|shadow|spacing|space|gap|ease|dur)-/, '').replace(/^--/, '');
}

function alphaText(css: string): string {
  if (!css || css === 'transparent' || css === 'rgba(0, 0, 0, 0)') return '0%';
  const parsed = readColour(css);
  if (!parsed) return '100%';
  return `${Math.round(parsed.alpha * 100)}%`;
}

export function ColorRow({
  label,
  prop,
  source, hash,
  computed,
  token,
  state,
}: {
  label: string;
  prop: string;
  source: string; hash?: string;
  computed: string;
  token?: CodeToken;
  state: ProjectState;
}) {
  const [picker, setPicker] = useState<DOMRect | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const transparent = !token && (!computed || computed === 'transparent' || computed === 'rgba(0, 0, 0, 0)');
  const display = token ? shortTokenName(token.name) : transparent ? 'transparent' : computed;
  const swatchBg = token ? token.value : transparent ? 'transparent' : computed;
  const alpha = alphaText(swatchBg);
  const colorRows = state.theme.tokens
    .filter((t) => !t.theme && t.group === 'Colors')
    .map((t) => ({ key: t.name, label: shortTokenName(t.name), detail: t.value, swatch: t.value, checked: token?.name === t.name }));

  const commitText = () => {
    if (draft === null || cancelled.current) {
      setDraft(null);
      return;
    }
    const next = draft.trim();
    setDraft(null);
    if (!next || next === display) return;
    const match = state.theme.tokens.find((t) => !t.theme && t.group === 'Colors' && (shortTokenName(t.name) === next || t.name === next));
    if (match) void state.style(source, hash, prop, `var(${match.name})`);
    else void state.style(source, hash, prop, next);
  };

  return (
    <div className="code-color-wrap">
      <Field
        aria-label={token ? `${label} (${token.name})` : label}
        className="field-row ins-field is-wide code-color-field"
        value={draft ?? display}
        disabled={state.editing}
        lead={
          <SwatchButton
            label={`Choose ${label}`}
            background={swatchBg}
            aria-haspopup="dialog"
            aria-expanded={!!picker}
            disabled={state.editing}
            onClick={(e) => {
              e.stopPropagation();
              const box = (e.currentTarget.closest('.field') ?? e.currentTarget).getBoundingClientRect();
              setPicker(picker ? null : box);
            }}
          >
            {transparent ? <Swatch className="is-transparent" /> : undefined}
          </SwatchButton>
        }
        trailing={<span className="code-color-alpha">{alpha}</span>}
        onFocus={(e) => {
          cancelled.current = false;
          setDraft(token ? token.value : display);
          e.target.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commitText}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            cancelled.current = true;
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
      />
      {picker && (
        <ColourPicker
          anchor={picker}
          label={label}
          value={swatchBg}
          token={token?.name}
          rows={colorRows}
          onClose={() => setPicker(null)}
          onCommit={(css) => void state.style(source, hash, prop, css)}
          onBind={(name) => void state.style(source, hash, prop, `var(${name})`)}
          onDetach={token ? () => void state.style(source, hash, prop, token.value) : undefined}
        />
      )}
    </div>
  );
}
