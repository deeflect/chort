import { useRef, useState } from 'react';
import { Box, FolderOpen, Terminal } from 'lucide-react';
import { fileName } from '../TabBar.tsx';
import { Button } from '../ui/controls.tsx';
import { Dialog, DialogBody, DialogFoot, DialogHead } from '../ui/Dialog.tsx';

export function CodeTrustDialog({ file, project: p, error, onClose, onTrust }: {
  file: string; project?: { folder?: string; packages?: number | null; thumb?: string | null; boardThumbs?: Record<string, string>; manifest: { boards: { module: string }[] } } | null; error?: string; onClose: () => void; onTrust: () => Promise<unknown>;
}) {
  const waiting = useRef(false);
  const [trusting, setTrusting] = useState(false);
  const close = () => { if (!waiting.current && !trusting) onClose(); };
  const title = `Trust ${fileName(file)}?`;
  return <Dialog label={title} size="sm" className="code-trust" busy={trusting} onClose={close}>
    <DialogHead title={title} busy={trusting} onClose={close} />
    <DialogBody>
      <p>{p?.manifest.boards.some(b => b.module.endsWith('.astro'))
        ? 'Chort installs packages from the lockfile and runs Astro server code on your Mac. Trust only projects you know.'
        : 'Chort runs this folder’s dev server and packages on your Mac.'}</p>
      {p && !p.thumb && !Object.keys(p.boardThumbs ?? {}).length && <p>It has no saved preview yet, so its boards stay empty until you run it.</p>}
      <div className="code-trust-info">
        <FolderOpen size={14} /><span>{p?.folder}</span>
        <Terminal size={14} /><span>Vite preview server</span>
        {p?.packages != null && <><Box size={14} /><span>{p.packages} packages</span></>}
      </div>
    </DialogBody>
    <DialogFoot error={error}>
      <Button variant="ghost" disabled={trusting} onClick={close}>Preview only</Button>
      <Button variant="primary" disabled={trusting} aria-busy={trusting} onClick={async () => {
        if (waiting.current) return;
        waiting.current = true;
        setTrusting(true);
        try { await onTrust(); } finally { waiting.current = false; setTrusting(false); }
      }}>{trusting ? 'Trusting…' : 'Trust and run'}</Button>
    </DialogFoot>
  </Dialog>;
}
