import { useRef, useState } from 'react';
import type { CodeToken } from '../../../shared/code.ts';
import { ColourPicker, readColour } from '../editor/right/styles/ColourPicker.tsx';
import '../editor/right/styles/styles.css';
import { Field, PlainButton, Swatch } from '../ui/controls.tsx';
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

function TokenGlyph({ token }: { token: CodeToken }) {
  if (token.group === 'Radius') return <span className="code-token-radius" aria-hidden />;
  if (token.group === 'Type') return <span className="code-token-type" aria-hidden>Aa</span>;
  return <span className="code-token-dot" aria-hidden />;
}

export function TokenField({ token, state }: { token: CodeToken; state: ProjectState }) {
  const hint = `${token.name} · ${token.uses} ${token.uses === 1 ? 'use' : 'uses'}`;
  const [edit, setEdit] = useState<{ value: string; hash: string; token: CodeToken } | null>(null);
  const [picker, setPicker] = useState<DOMRect | null>(null);
  const cancelled = useRef(false);
  const save = () => {
    if (edit && !cancelled.current) void state.token(edit.token, edit.value.trim(), edit.hash);
    setEdit(null);
  };
  const colorRows = state.theme.tokens
    .filter((t) => t.group === 'Colors' && t.name !== token.name)
    .map((t) => ({ key: t.name, label: shortTokenName(t.name), detail: t.value, swatch: t.value, checked: token.value === `var(${t.name})` }));

  return (
    <div className="code-token-row interactive" title={hint}>
      {token.group === 'Colors' ? (
        <PlainButton
          className="code-swatch-btn"
          aria-label={`Pick colour for ${token.name}`}
          aria-haspopup="dialog"
          aria-expanded={!!picker}
          disabled={state.editing}
          onClick={(e) => {
            e.stopPropagation();
            const box = (e.currentTarget.closest('.code-token-row') ?? e.currentTarget).getBoundingClientRect();
            setPicker(picker ? null : box);
          }}
        >
          <Swatch background={edit?.value ?? token.value} />
        </PlainButton>
      ) : (
        <TokenGlyph token={token} />
      )}
      <span className="code-token-name">{shortTokenName(token.name)}</span>
      <Field
        aria-label={`Edit ${token.name}`}
        className="field-inline code-token-input mono"
        value={edit?.value ?? token.value}
        disabled={state.editing}
        onFocus={(e) => {
          cancelled.current = false;
          setEdit({ token, value: token.value, hash: state.theme.hash });
          e.target.select();
        }}
        onChange={(e) => setEdit((prev) => prev && { ...prev, value: e.target.value })}
        onBlur={save}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            cancelled.current = true;
            setEdit(null);
            e.currentTarget.value = token.value;
            e.currentTarget.blur();
          }
        }}
      />
      {picker && (
        <ColourPicker
          anchor={picker}
          label={token.name}
          value={token.value}
          rows={colorRows}
          onClose={() => setPicker(null)}
          onCommit={(css) => void state.token(token, css, state.theme.hash)}
          onBind={(ref) => void state.token(token, `var(${ref})`, state.theme.hash)}
        />
      )}
    </div>
  );
}

export function ColorRow({
  label,
  prop,
  source,
  computed,
  token,
  state,
}: {
  label: string;
  prop: string;
  source: string;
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
    .filter((t) => t.group === 'Colors')
    .map((t) => ({ key: t.name, label: shortTokenName(t.name), detail: t.value, swatch: t.value, checked: token?.name === t.name }));

  const commitText = () => {
    if (draft === null || cancelled.current) {
      setDraft(null);
      return;
    }
    const next = draft.trim();
    setDraft(null);
    if (!next || next === display) return;
    const match = state.theme.tokens.find((t) => t.group === 'Colors' && (shortTokenName(t.name) === next || t.name === next));
    if (match) void state.style(source, prop, `var(${match.name})`);
    else void state.style(source, prop, next);
  };

  return (
    <div className="code-color-wrap">
      <Field
        aria-label={token ? `${label} (${token.name})` : label}
        className="field-row ins-field is-wide code-color-field"
        value={draft ?? display}
        disabled={state.editing}
        lead={
          <PlainButton
            className="ins-swatch-button"
            aria-label={`Choose ${label}`}
            aria-haspopup="dialog"
            aria-expanded={!!picker}
            disabled={state.editing}
            onClick={(e) => {
              e.stopPropagation();
              const box = (e.currentTarget.closest('.field') ?? e.currentTarget).getBoundingClientRect();
              setPicker(picker ? null : box);
            }}
          >
            <Swatch background={swatchBg} className={transparent ? 'is-transparent' : ''} />
          </PlainButton>
        }
        trailing={<span className="mono code-color-alpha">{alpha}</span>}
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
          onCommit={(css) => void state.style(source, prop, css)}
          onBind={(name) => void state.style(source, prop, `var(${name})`)}
          onDetach={token ? () => void state.style(source, prop, token.value) : undefined}
        />
      )}
    </div>
  );
}
