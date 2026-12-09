import { useEffect, useMemo, useState } from 'react';
import { Code2, X } from 'lucide-react';
import type { Board, PromoteMode } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import { client, openTab, useClient } from '../store.ts';
import { Button, Checkbox, Field, IconButton, Segmented, SelectTrigger } from '../ui/controls.tsx';
import { Dialog } from '../ui/Dialog.tsx';
import './SendToCodeDialog.css';

type Props = {
  sourceFile: string;
  nodeIds?: string[];
  defaultName: string;
  defaultMode?: PromoteMode;
  summary?: string;
  onClose: () => void;
};

const MODE_OPTIONS: { value: PromoteMode; label: string }[] = [
  { value: 'board', label: 'Board' },
  { value: 'element', label: 'Element' },
  { value: 'component', label: 'Component' },
  { value: 'pin', label: 'Port pin' },
];

export function SendToCodeDialog({ sourceFile, nodeIds, defaultName, defaultMode = 'board', summary, onClose }: Props) {
  const { files } = useClient();
  const codeFiles = useMemo(() => files.filter(f => f.kind === 'code' && !f.archived), [files]);
  const [dest, setDest] = useState<'new' | 'existing'>(() => (defaultMode !== 'board' && codeFiles.length ? 'existing' : 'new'));
  const [name, setName] = useState(defaultName);
  const [targetFile, setTargetFile] = useState(() => codeFiles[0]?.file ?? '');
  const [mode, setMode] = useState<PromoteMode>(defaultMode);
  const [boards, setBoards] = useState<Board[]>([]);
  const [targetBoardId, setTargetBoardId] = useState('');
  const [includeTokens, setIncludeTokens] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!targetFile && codeFiles.length) setTargetFile(codeFiles[0].file);
  }, [codeFiles, targetFile]);

  useEffect(() => {
    if (dest !== 'existing' || !targetFile) {
      setBoards([]);
      setTargetBoardId('');
      return;
    }
    let live = true;
    setError('');
    setBoards([]);
    setTargetBoardId('');
    api('code/boards', { file: targetFile }).then(res => {
      if (!live || Array.isArray(res)) return;
      setBoards(res.boards);
      setTargetBoardId(res.boards[0]?.id ?? '');
    }, err => {
      if (!live) return;
      setBoards([]);
      setTargetBoardId('');
      setError(err instanceof Error ? err.message : String(err));
    });
    return () => { live = false; };
  }, [dest, targetFile]);

  const targetProject = codeFiles.find(f => f.file === targetFile);
  const targetBoard = boards.find(b => b.id === targetBoardId);
  const canSubmit = !busy && (
    dest === 'new'
      ? Boolean(name.trim())
      : Boolean(targetFile) && (mode !== 'pin' || Boolean(targetBoardId))
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    try {
      const res = await api('code/promote', {
        sourceFile,
        ...(nodeIds?.length ? { nodeIds } : {}),
        ...(dest === 'new'
          ? { name: name.trim(), includeTokens }
          : {
              target: {
                file: targetFile,
                mode,
                ...(mode === 'pin' && targetBoardId ? { targetBoardId } : {}),
              },
              includeTokens: mode !== 'pin' ? includeTokens : false,
            }),
      });
      await client.refreshFiles();
      openTab(res.file);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog label="Send to Code" className="send-code-dialog" onClose={onClose}>
      <form className="send-code-form" onSubmit={submit}>
        <div className="send-code-head">
          <Code2 size={16} strokeWidth={1.5} aria-hidden />
          <h2 className="send-code-title">Send to Code</h2>
          <IconButton icon={X} size={14} label="Close" onClick={onClose} />
        </div>
        <div className="send-code-body">
          {summary && <p className="send-code-summary">{summary}</p>}
          <Segmented
            fill
            label="Destination"
            value={dest}
            onChange={next => { setDest(next); setError(''); }}
            options={[
              { value: 'new', label: 'New Code project' },
              { value: 'existing', label: 'Existing project' },
            ]}
          />
          {dest === 'new' ? (
            <>
              <div className="send-code-field">
                <span className="send-code-label">Project name</span>
                <Field
                  aria-label="Project name"
                  placeholder="Project name"
                  value={name}
                  disabled={busy}
                  autoFocus
                  onChange={e => setName(e.currentTarget.value)}
                />
              </div>
              <Checkbox
                label="Transfer design tokens & fonts"
                checked={includeTokens}
                onChange={setIncludeTokens}
                disabled={busy}
              />
            </>
          ) : codeFiles.length ? (
            <>
              <div className="send-code-field">
                <span className="send-code-label">Target project</span>
                <SelectTrigger
                  label="Target project"
                  value={targetProject?.name ?? 'Choose project'}
                  disabled={busy}
                  items={() => codeFiles.map(f => ({
                    label: f.name,
                    checked: f.file === targetFile,
                    onSelect: () => setTargetFile(f.file),
                  }))}
                />
              </div>
              <div className="send-code-field">
                <span className="send-code-label">Add as</span>
                <Segmented
                  fill
                  small
                  label="Add as"
                  value={mode}
                  onChange={setMode}
                  options={MODE_OPTIONS}
                />
              </div>
              {mode === 'pin' ? (
                <div className="send-code-field">
                  <span className="send-code-label">Attach pin to board</span>
                  <SelectTrigger
                    label="Target board"
                    value={targetBoard?.name ?? 'No boards found'}
                    disabled={busy || !boards.length}
                    items={() => boards.map(b => ({
                      label: b.name,
                      checked: b.id === targetBoardId,
                      onSelect: () => setTargetBoardId(b.id),
                    }))}
                  />
                  <p className="send-code-hint">
                    Non-destructive: drops screenshot, JSX & assets into .chort-port/ and posts a comment for your agent.
                  </p>
                </div>
              ) : (
                <Checkbox
                  label="Merge missing tokens & fonts"
                  checked={includeTokens}
                  onChange={setIncludeTokens}
                  disabled={busy}
                />
              )}
            </>
          ) : (
            <p className="send-code-hint">No Code projects in this workspace yet. Switch to New Code project.</p>
          )}
        </div>
        <div className="send-code-foot">
          {error ? (
            <span className="send-code-error" role="alert" title={error}>{error}</span>
          ) : (
            <span className="mono send-code-meta">Seed TSX + .chort-port/ ref</span>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={!canSubmit} aria-busy={busy}>
            {busy ? 'Sending…' : dest === 'new' ? 'Create & open' : mode === 'pin' ? 'Attach pin' : 'Send'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
