import { useState } from 'react';
import { DRIFT_THRESHOLD_PCT, type CheckedTarget, type CheckRun, type CodeMethods } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import { Button, PlainButton, TextArea } from '../ui/controls.tsx';
import { Dialog, DialogBody, DialogFoot, DialogHead } from '../ui/Dialog.tsx';

type Props = {
  file: string; rev: string; id: string; item: CheckedTarget;
  invalidate: (message: string) => void;
  openTarget: (run: CheckRun) => void;
};

const describe = (run: CheckRun) => [run.state ?? 'Default', run.width + '×' + run.height, run.reference && 'Draft comparison'].filter(Boolean).join(' · ');

type Drift = NonNullable<CheckedTarget['portDrift']>;
type Images = CodeMethods['code/drift']['result'];

export function DriftDetail({ drift, images, open, accept }: {
  drift: Drift; images: Images; open: () => void; accept: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const region = drift.worstRegion!;
  async function submit() {
    setSaving(true);
    await accept(reason.trim());
  }
  return (
    <>
      <DialogBody>
        <p><strong>{drift.diffPct || '<0.1'}% of pixels differ</strong> · {drift.accepted ? 'Accepted' : drift.diffPct < DRIFT_THRESHOLD_PCT ? 'Advisory' : 'Blocking'}</p>
        <p>At {DRIFT_THRESHOLD_PCT}% or more, unaccepted changes block the check.</p>
        <div className="code-drift-images">
          <figure><figcaption>Draft</figcaption><img src={images.draft} alt="Saved Draft" /></figure>
          <figure><figcaption>Implementation</figcaption><img src={images.implementation} alt="Checked implementation" /></figure>
        </div>
        <p>Changed region · {region.width}×{region.height} at {region.x}, {region.y}</p>
        <div className="code-drift-images">
          <figure><figcaption>Draft crop</figcaption><img src={images.draftCrop} alt="Changed area in the Draft" /></figure>
          <figure><figcaption>Implementation crop</figcaption><img src={images.implementationCrop} alt="Changed area in the implementation" /></figure>
        </div>
      </DialogBody>
      <div className="code-drift-reason">
        {drift.accepted ? <p>Accepted · {drift.accepted}</p> : (
          <>
            <p>Applies only to this image pair.</p>
            <TextArea aria-label="Reason for accepting this difference" placeholder="Why is this difference intentional?" required maxLength={500}
              value={reason} disabled={saving} onChange={event => setReason(event.currentTarget.value)} />
          </>
        )}
      </div>
      <DialogFoot>
        <Button variant={drift.accepted ? 'quiet' : 'ghost'} onClick={open} disabled={saving}>Go to source board</Button>
        {!drift.accepted && <Button variant="primary" disabled={saving || !reason.trim()} onClick={() => void submit()}>
          {saving ? 'Verifying…' : 'Accept this difference'}
        </Button>}
      </DialogFoot>
    </>
  );
}

export function CheckRuns({ file, rev, id, item, openTarget, invalidate }: Props) {
  const drift = item.portDrift?.worstRegion ? item.portDrift : undefined;
  const [preview, setPreview] = useState<{ run: CheckRun; image?: string; images?: Images; error?: string } | null>(null);
  async function replay(run: CheckRun) {
    const request = { run };
    setPreview(request);
    try {
      if (run.reference && drift) {
        const images = await api('code/drift', { file, id, rev, fingerprint: drift.fingerprint });
        setPreview(current => current === request ? { run, images } : current);
        return;
      }
      const shot = await api('code/capture', { file, boardId: id, width: run.width, height: run.height,
        state: run.state, reference: run.reference, inline: true, format: 'webp' });
      if (shot.rev !== rev || !shot.data) throw Error('The checked revision is unavailable. Run checks again.');
      setPreview(current => current === request ? { run, image: 'data:image/webp;base64,' + shot.data } : current);
    } catch (e) {
      setPreview(current => current === request ? { run, error: (e as Error).message } : current);
    }
  }
  function close() {
    if (preview?.run.reference && drift && preview.error) invalidate(preview.error);
    setPreview(null);
  }
  function open(run: CheckRun) {
    close();
    openTarget(run);
  }
  // Errors outside a render (such as an unreadable draft reference) precede the runs.
  let errorIndex = item.errors.length - item.runs.reduce((n, run) => n + run.errors, 0);
  let findingIndex = 0;
  return (
    <article className="code-check-target">
      <h3>{id}</h3>
      {item.errors.slice(0, errorIndex).map((error, i) => <pre key={i}>Blocking · {error}</pre>)}
      {item.runs.map((run, i) => {
        const errors = item.errors.slice(errorIndex, errorIndex + run.errors);
        const findings = item.findings.slice(findingIndex, findingIndex + run.findings);
        errorIndex += run.errors;
        findingIndex += run.findings;
        const blocking = errors.length || findings.some(f => !f.heuristic);
        return (
          <div key={i}>
            <PlainButton className="code-run-link interactive" title={run.reference && drift ? 'Review this difference' : 'Replay this check'} onClick={() => void replay(run)}>
              <span className={'code-health-status' + (blocking ? ' is-fail' : ' is-pass')}><i aria-hidden />{run.reference && drift ? `Review difference · ${run.width}×${run.height}` : describe(run)}</span>
            </PlainButton>
            {errors.map((error, j) => <pre key={j}>Blocking · {error}</pre>)}
            {findings.map((f, j) => <p key={j}>{f.heuristic ? 'Advisory' : 'Blocking'} · {f.rule}<small>{f.detail}</small></p>)}
          </div>
        );
      })}
      {item.skippedStates.length > 0 && <p className="code-muted">Skipped states · {item.skippedStates.join(', ')}</p>}
      {preview && (
        <Dialog label="Check replay" size="lg" className="code-check-replay" onClose={close}>
          <DialogHead title={`${id} · ${describe(preview.run)}`} onClose={close} />
          {preview.images && drift ? (
            <DriftDetail drift={drift} images={preview.images} open={() => open(preview.run)} accept={async reason => {
              try {
                await api('code/origin', { file, id, rev, action: 'accept-drift', accept: { fingerprint: drift.fingerprint, reason } });
                invalidate('Difference accepted. Run checks again for an updated report.');
              } catch (e) { invalidate((e as Error).message); }
            }} />
          ) : (
            <>
              <DialogBody>
                {preview.image ? <img src={preview.image} alt={'Replay of ' + id} /> : <p role="status">{preview.error ?? 'Replaying…'}</p>}
              </DialogBody>
              <DialogFoot><Button onClick={() => open(preview.run)}>Go to source board</Button></DialogFoot>
            </>
          )}
        </Dialog>
      )}
    </article>
  );
}
