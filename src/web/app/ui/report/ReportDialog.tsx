import { useEffect, useState } from 'react';
import { CircleAlert, Copy, Check, FileText, Image, Lock, Monitor, TriangleAlert, X } from 'lucide-react';
import type { ReportInput, SystemInfo } from '../../../../shared/api.ts';
import { CHORT_REPO_URL, REPORT_ERROR, githubIssueUrl, validateReport } from '../../../../shared/report.ts';
import { Button, Field, IconButton, Switch, TextArea, useCopy } from '../controls.tsx';
import { Dialog } from '../Dialog.tsx';
import { Glyph } from '../glyph/Glyph.tsx';
import './report.css';

export const systemLine = (system: SystemInfo, commit = true) => `chort ${system.version}${commit ? ` (${system.commit})` : ''} · ${system.os} · ${system.arch}`;

// Quiet text button that copies and says so for 1.5 s; both labels share one grid cell, so the width never changes.
export function CopyText({ text, label, variant, className = '', disabled }: { text: string; label: string; variant?: 'ghost'; className?: string; disabled?: boolean }) {
  const [copied, copy] = useCopy(text);
  return <Button variant={variant} className={`copy-text ${className}`} icon={copied ? Check : Copy} disabled={disabled} onClick={() => copy()}>
    <span className="copy-text-labels"><span aria-hidden={copied}>{label}</span><span aria-hidden={!copied}>Copied</span></span>
  </Button>;
}

type Props = {
  send: (input: ReportInput) => Promise<{ ref: string }>; system?: SystemInfo; loadLogs?: () => Promise<string>; capture?: string; crash?: string; onClose: () => void;
};

// Report a bug (Paper B10, states B11). The caller starts capture before mounting this dialog.
export function ReportDialog({ send, system, loadLogs, capture, crash, onClose }: Props) {
  const [text, setText] = useState(''), [email, setEmail] = useState('');
  const [logs, setLogs] = useState(true), [shoot, setShoot] = useState(false), [viewing, setViewing] = useState(false);
  const [logText, setLogText] = useState<string | null>(null);
  const [phase, setPhase] = useState<'edit' | 'sending' | 'failed' | 'sent'>('edit'), [ref, setRef] = useState(''), [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    loadLogs?.().then(data => { if (live) setLogText(data); }, () => { if (live) setLogText(''); });
    return () => { live = false; };
  }, []);

  const messageOf = (err: unknown) => (err instanceof Error ? err.message.trim() : typeof err === 'string' ? err.trim() : '') || REPORT_ERROR;
  const input = (): ReportInput => ({ text: text.trim(), ...(email.trim() && { email: email.trim() }), logs, ...(shoot && capture && { screenshot: capture }), ...(crash && { crash }) });
  const submit = () => {
    if (phase === 'sending' || !text.trim()) return;
    const payload = input();
    try {
      validateReport(payload);
    } catch (err) {
      setError(messageOf(err));
      setPhase('failed');
      return;
    }
    setError('');
    setPhase('sending');
    send(payload).then(result => { setRef(result.ref); setPhase('sent'); }, err => { setError(messageOf(err)); setPhase('failed'); });
  };
  const asText = [text.trim(), email.trim() && `Email: ${email.trim()}`, system && systemLine(system), crash && `Crash:\n${crash}`, logs && logText && `Logs:\n${logText}`].filter(Boolean).join('\n\n');
  const issueHref = githubIssueUrl({
    title: text.trim().split('\n')[0]?.slice(0, 120),
    body: [text.trim(), system && `**System:** ${systemLine(system)}`].filter(Boolean).join('\n\n'),
    labels: ['bug'],
  });

  if (phase === 'sent') return <Dialog label="Report a bug" size="sm" className="report" onClose={onClose}>
    <div className="report-head is-plain"><IconButton icon={X} label="Close" onClick={onClose} /></div>
    <div className="report-sent" role="status">
      <span className="report-sent-glyph"><Glyph state="done" size={64} /></span>
      <div className="report-sent-copy"><h2 className="report-sent-title">Report sent</h2><p className="report-sent-sub">Thanks. That helps more than you'd think</p></div>
      <span className="report-ref mono">Ref {ref}</span>
      <a className="report-view interactive" href={CHORT_REPO_URL} target="_blank" rel="noopener">Star chort on GitHub</a>
    </div>
    <div className="report-foot is-end"><Button variant="primary" className="report-primary" autoFocus onClick={onClose}>Done</Button></div>
  </Dialog>;

  const sending = phase === 'sending';
  return <Dialog label="Report a bug" size="sm" className="report" onClose={onClose}>
    <div className="report-head"><h2 className="report-title">Report a bug</h2><IconButton icon={X} label="Close" onClick={onClose} /></div>
    <div className={`report-body${sending ? ' is-sending' : ''}`} inert={sending}>
      <TextArea className="report-text" autoFocus maxLength={5000} aria-label="What happened" value={text} onChange={event => setText(event.currentTarget.value)}
        placeholder={crash ? 'What were you doing when it stopped?' : 'What happened, and what did you expect?'} />
      <Field className="report-email" type="email" maxLength={200} aria-label="Email" placeholder="Email, if you want a reply" value={email} onChange={event => setEmail(event.currentTarget.value)} />
    </div>
    <div className={`report-attached${sending ? ' is-sending' : ''}`} inert={sending}>
      <span className="report-label">Sent with it</span>
      {system && <div className="report-row"><Monitor size={14} strokeWidth={1.5} aria-hidden /><span className="report-system mono">{systemLine(system)}</span></div>}
      <div className="report-row">
        <FileText size={14} strokeWidth={1.5} aria-hidden />
        <span>Recent logs</span>
        {loadLogs && <button type="button" className="report-view interactive" aria-expanded={viewing} onClick={() => setViewing(!viewing)}>View</button>}
        <span className="report-fill" />
        <Switch label="Recent logs" checked={logs} onChange={setLogs} />
      </div>
      {viewing && <pre className="report-logs code-sample" tabIndex={0} aria-label="Recent logs">{logText ?? ''}</pre>}
      {capture && <div className="report-row">
        <Image size={14} strokeWidth={1.5} aria-hidden />
        <span className="report-fill">Screenshot of this window</span>
        <Switch label="Screenshot of this window" checked={shoot} onChange={setShoot} />
      </div>}
      {crash && <div className="report-row">
        <TriangleAlert size={14} strokeWidth={1.5} aria-hidden />
        <span>Crash</span>
        <span className="report-crash code-sample" title={crash}>{crash.split('\n')[0]}</span>
        <Lock size={14} strokeWidth={1.5} className="report-dim" aria-label="Always sent" />
      </div>}
    </div>
    {phase === 'failed'
      ? <div className="report-foot" role="alert">
        <CircleAlert size={12} strokeWidth={1.5} className="report-alert" aria-hidden />
        <span className="report-note is-failed">{error || REPORT_ERROR}</span>
        <CopyText variant="ghost" className="report-quiet" text={asText} label="Copy report" />
        <Button variant="primary" className="report-primary" disabled={!text.trim()} onClick={submit}>Try again</Button>
      </div>
      : <div className="report-foot">
        <Lock size={12} strokeWidth={1.5} className="report-dim" aria-hidden />
        <span className="report-note">Private · <a className="report-view interactive" href={issueHref} target="_blank" rel="noopener">or open on GitHub</a></span>
        <Button variant="ghost" className="report-quiet" onClick={onClose}>Cancel</Button>
        <button type="button" className={`button button-primary interactive report-primary${sending ? ' is-sending' : ''}`} disabled={sending || !text.trim()} aria-busy={sending} onClick={submit}>
          {sending && <Glyph state="working" size={16} />}
          <span>{sending ? 'Sending' : 'Send report'}</span>
        </button>
      </div>}
  </Dialog>;
}
