import { useEffect, useRef, useState } from 'react';
import { FileCode2 } from 'lucide-react';
import type { CallProp, CallProps, PropValue } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import { Section } from '../editor/right/styles/Section.tsx';
import { Field, ResetRing, SelectTrigger, TextArea } from '../ui/controls.tsx';
import { sourceLabel, type Pick } from './model.ts';
import type { ProjectState } from './useProject.ts';

function reason(prop: CallProp) {
  if (prop.blocked === 'ambiguous') return 'Spread or duplicate property';
  if (prop.blocked === 'computed') return 'Computed in source';
  return prop.expression?.includes('=>') || /^on[A-Z]/.test(prop.name) ? 'Callback in source' : 'No supported literal type';
}

function LiteralField({ prop, disabled, save }: { prop: CallProp; disabled: boolean; save: (value?: PropValue) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const cancelled = useRef(false);
  const lead = <span className="code-expr-tag" title={prop.name}>{prop.name.length > 17 ? '…' + prop.name.slice(-16) : prop.name}</span>;
  const reset = prop.optional && prop.value !== undefined;
  if (prop.blocked) return (
    <div className="code-meta" title={prop.expression}>
      <span>{prop.name}</span><span>{reason(prop)}</span>
    </div>
  );
  if (prop.kind === 'boolean' || prop.kind === 'enum') return (
    <SelectTrigger
      label={prop.name} lead={lead} className="ins-field ins-select is-wide"
      value={prop.value === undefined ? 'Default' : String(prop.value) || '""'} disabled={disabled}
      items={() => [
        ...(prop.kind === 'boolean' ? [true, false] : prop.options ?? []).map(option => ({
          label: String(option) || '""', checked: prop.value === option, onSelect: () => save(option),
        })),
        ...(reset ? [{ label: 'Reset to default', onSelect: () => save() }] : []),
      ]}
    />
  );
  const list = prop.kind === 'array';
  const original = prop.value === undefined ? '' : list ? JSON.stringify(prop.value) : String(prop.value);
  const item = prop.item?.options?.map(v => JSON.stringify(v)).join(' or ') ?? prop.item?.kind;
  const hint = list ? `JSON array of ${item} values` : prop.optional ? 'Default' : prop.kind;
  function commit() {
    if (cancelled.current || draft === null || prop.value !== undefined && original === draft) {
      setDraft(null);
      setError('');
      return;
    }
    let value: PropValue = draft;
    if (list) {
      try { value = JSON.parse(draft); } catch { return setError(`Enter a ${hint}.`); }
      if (!Array.isArray(value) || value.length > 64 || !value.every(v => prop.item?.options ? prop.item.options.includes(v as string | number) : typeof v === prop.item?.kind && (typeof v !== 'number' || Number.isFinite(v)))) {
        return setError(`Enter a ${hint} (up to 64 items).`);
      }
    } else if (prop.kind === 'number') {
      if (!draft.trim() || !Number.isFinite(Number(draft))) return setError('Enter a finite number.');
      value = Number(draft);
    }
    setDraft(null);
    save(value);
  }
  const input = {
    'aria-label': prop.name, 'aria-invalid': !!error, placeholder: hint, value: draft ?? original, disabled,
    onFocus: () => { cancelled.current = false; },
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setDraft(e.target.value); setError(''); },
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      e.stopPropagation();
      if (e.key === 'Escape' || e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        cancelled.current = e.key === 'Escape';
        e.currentTarget.blur();
      }
    },
    trailing: reset && <ResetRing label={`Reset ${prop.name}`} disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={() => save()} />,
  };
  return <>
    {prop.kind === 'number' ? <Field {...input} inputMode="decimal" lead={lead} className="field-row ins-field" /> : <>
      <div className="code-meta"><span>{prop.name}</span>{list && <span>{hint}</span>}</div>
      <TextArea {...input} className="code-text-edit" />
    </>}
    {error && <div role="alert" className="code-muted">{error}</div>}
  </>;
}

export function CallPropFields({ pick, state }: { pick: Pick; state: ProjectState }) {
  const call = pick.call, file = state.project?.file;
  const [read, setRead] = useState<{ source: string; hash: string; info: CallProps } | null>(null);
  const [sent, setSent] = useState('');
  useEffect(() => {
    if (!call || !file) return;
    let live = true;
    setSent('');
    api('code/props', { file, source: call.source, hash: call.hash }).then((info) => { if (live) setRead({ source: call.source, hash: call.hash, info }); }, () => {});
    return () => { live = false; };
  }, [file, call?.source, call?.hash, state.status.revision, state.history.length]);
  // Rows from the previous render stay visible, locked, while the same call reloads.
  const info = call && read?.source === call.source ? read.info : null;
  if (!call || !info || info.conflict && info.reason !== 'stale') return null;
  const waiting = sent === call.hash || read?.hash !== call.hash;
  const repeated = !info.conflict && (info.repeated || call.count > 1);
  const note = info.conflict ? 'The preview is behind the source. Props return when it reloads.'
    : repeated ? 'This call renders more than one instance, so its props are read-only here.'
    : waiting ? 'Updating the preview.' : !info.props.length ? 'No supported prop types found.' : '';
  return (
    <Section title="Props">
      <div className="code-meta" title={`Edits ${call.source}`}><FileCode2 size={14} /><span>{sourceLabel(call.source)}</span></div>
      {!info.conflict && info.props.map(prop => (
        <LiteralField key={call.source + read?.hash + prop.name} prop={prop} disabled={state.editing || waiting || repeated}
          save={value => {
            if (JSON.stringify(value) === JSON.stringify(prop.value)) return;
            void state.prop(call, prop.name, value).then(done => { if (done) setSent(call.hash); });
          }}
        />
      ))}
      {note && <div className="code-muted">{note}</div>}
    </Section>
  );
}
