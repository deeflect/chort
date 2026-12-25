import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Folder } from 'lucide-react';
import type { Board, HandoffContext, PromoteMode, PromotePlan } from '../../../shared/code.ts';
import { projectLinks } from '../../../shared/project-nav.ts';
import { api } from '../../client/api.ts';
import { client, openTab, useClient } from '../store.ts';
import { Button, Checkbox, Field, Segmented, SelectTrigger } from '../ui/controls.tsx';
import type { MenuItem } from '../ui/Menu.tsx';
import { Dialog, DialogBody, DialogFoot, DialogHead } from '../ui/Dialog.tsx';
import { CODE_ACTION, describePlan, openImplementation, projectName, promoteRequest, type HandoffIntent } from './handoff.ts';
import './SendToCodeDialog.css';
import './handoff.css';

type Props = {
  sourceFile: string;
  // Omitted (Home): the person picks one draft here. Nothing is sent until they do.
  nodeIds?: string[];
  defaultName: string;
  defaultMode?: PromoteMode;
  intent?: HandoffIntent;
  summary?: string;
  onClose: () => void;
};

const KIND_OPTIONS: { value: PromoteMode; label: string }[] = [
  { value: 'board', label: 'Board' },
  { value: 'element', label: 'Element' },
  { value: 'component', label: 'Component' },
];

// Read-only: the plan the server will carry out. Closed it is one count; open it lists every real path by group, then where and what it touches.
function HandoffPreview({ plan }: { plan: PromotePlan }) {
  const view = describePlan(plan), linked = plan.destination.linked;
  return <>
    <details className="send-code-preview handoff-files">
      <summary className="handoff-disclosure interactive">
        <Folder size={14} strokeWidth={1.5} aria-hidden />
        <span className="handoff-grow">{view.changes}</span>
        <span className="handoff-when-closed">View files</span>
        <span className="handoff-when-open">Hide files</span>
        <ChevronRight size={12} strokeWidth={2} className="handoff-chevron" aria-hidden />
      </summary>
      {view.groups.map(group => <details key={`${group.where}:${group.label}`} className="handoff-group">
        <summary className="handoff-disclosure interactive">
          <Folder size={14} strokeWidth={1.5} aria-hidden />
          <span className="handoff-grow">{group.label}</span>
          {linked && <span className="handoff-meta">{group.where === 'repo' ? 'Checkout' : 'Chort'}</span>}
          <span className="handoff-meta">{group.files.length}</span>
          <ChevronRight size={12} strokeWidth={2} className="handoff-chevron" aria-hidden />
        </summary>
        <ul className="mono send-code-files">
          {group.files.map(row => <li key={row.path}>
            <span className="handoff-meta">{row.change === 'modify' ? 'edit' : 'new'}</span>
            <span className="send-code-file" title={row.path}>{row.path}</span>
          </li>)}
        </ul>
      </details>)}
      <dl className="send-code-facts">
        {view.paths.length > 0 && <><dt>Location</dt><dd>{view.paths.map(path => <span key={path} className="mono send-code-path" title={path}>{path}</span>)}</dd></>}
        <dt>Assets</dt>
        <dd>{view.assets}</dd>
        <dt>Tokens</dt>
        <dd>{view.tokens}</dd>
      </dl>
    </details>
    {view.checkout && <p className="send-code-hint">{view.checkout}</p>}
    {plan.warnings.length > 0 && <ul className="send-code-warnings">{plan.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
  </>;
}

export function SendToCodeDialog({ sourceFile, nodeIds, defaultName, defaultMode = 'board', intent = 'implement', summary, onClose }: Props) {
  const { files } = useClient();
  const codeFiles = useMemo(() => files.filter(f => f.kind === 'code' && !f.archived), [files]);
  const [context, setContext] = useState<HandoffContext>();
  const [picked, setPicked] = useState<string[]>(nodeIds ?? []);
  // The project that already holds this draft's screens. A second one would break the tab the two share.
  const linked = useMemo(() => { const code = projectLinks(files).get(sourceFile)?.code; return codeFiles.find(f => code ? f.file === code : f.draftFile === sourceFile); }, [files, codeFiles, sourceFile]);
  const [dest, setDest] = useState<'new' | 'existing'>(() => (linked || (defaultMode !== 'board' && codeFiles.length) ? 'existing' : 'new'));
  const [framework, setFramework] = useState<'astro' | 'react'>(() => {
    if (defaultMode !== 'board') return 'react';
    try { return localStorage.getItem('chort.handoff.framework') === 'react' ? 'react' : 'astro'; }
    catch { return 'astro'; }
  });
  const [name, setName] = useState(defaultName);
  const [project, setProject] = useState('');
  const [suggestProject, setSuggestProject] = useState('');
  const single = picked.length === 1 ? picked[0] : '';
  const draft = context?.drafts.find(item => item.nodeId === single);
  const hint = draft?.returnTo;
  const defaultProject = project || linked?.file || codeFiles[0]?.file || '';
  const targetFile = intent === 'suggest' ? suggestProject || hint?.file || defaultProject : defaultProject;
  const [mode, setMode] = useState<PromoteMode>(defaultMode);
  const [boards, setBoards] = useState<Board[]>([]);
  const [targetBoardId, setTargetBoardId] = useState('');
  const [includeTokens, setIncludeTokens] = useState(true);
  const [openId, setOpenId] = useState('');
  const [preview, setPreview] = useState<{ key: string; plan: PromotePlan }>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [previewError, setPreviewError] = useState('');

  const implemented = useMemo(() => (context?.implementations ?? []).filter(item => !picked.length || picked.includes(item.nodeId)), [context, picked]);
  const toOpen = implemented.find(item => `${item.file}:${item.id}` === openId) ?? implemented[0];

  useEffect(() => {
    let live = true;
    api('code/handoff', { sourceFile }).then(next => {
      if (!live) return;
      // One implementation to open: go straight there. Reopening never passes through a write.
      const only = next.implementations.filter(item => !nodeIds?.length || nodeIds.includes(item.nodeId));
      if (intent === 'open' && only.length === 1) { openImplementation(only[0], openTab); onClose(); return; }
      setContext(next);
      if (!nodeIds?.length && next.drafts.length === 1) setPicked([next.drafts[0].nodeId]);
    }, failure => { if (live) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => { live = false; };
  }, [sourceFile]);

  useEffect(() => {
    setBoards([]);
    setTargetBoardId('');
    if (intent !== 'suggest' || !targetFile || !context) return;
    let live = true;
    api('code/boards', { file: targetFile }).then(res => {
      if (!live || Array.isArray(res)) return;
      setBoards(res.boards);
      const original = hint?.file === targetFile ? res.boards.find(board => board.id === hint.boardId) : undefined;
      setTargetBoardId(original?.id ?? res.boards[0]?.id ?? '');
    }, failure => { if (live) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => { live = false; };
  }, [intent, targetFile, context, hint]);

  const request = promoteRequest({ framework, sourceFile, picked, intent, dest, name, targetFile, mode, targetBoardId, includeTokens });
  const requestKey = request && JSON.stringify(request);
  useEffect(() => {
    setPreview(undefined);
    setPreviewError('');
    if (!requestKey) return;
    let live = true;
    // Typing a project name should not render a draft per keystroke.
    const timer = setTimeout(() => {
      api('code/promote-preview', JSON.parse(requestKey)).then(next => { if (live) setPreview({ key: requestKey, plan: next }); },
        failure => { if (live) setPreviewError(failure instanceof Error ? failure.message : String(failure)); });
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [requestKey, refresh]);

  const plan = preview && preview.key === requestKey ? preview.plan : undefined;
  const canSubmit = !busy && (intent === 'open' ? !!toOpen : !!plan);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    if (intent === 'open') { openImplementation(toOpen!, openTab); onClose(); return; }
    setBusy(true);
    setError('');
    try {
      // expect ties the write to the preview on screen; the server refuses when they differ.
      const res = await api('code/promote', { ...request!, expect: plan!.id });
      if (res.created && defaultMode === 'board') {
        try { localStorage.setItem('chort.handoff.framework', framework); } catch { /* Storage is optional. */ }
      }
      await client.refreshFiles();
      const first = res.items[0];
      if (first) openImplementation({ file: res.file, id: first.id, kind: first.kind === 'pin' ? 'board' : first.kind }, openTab);
      else openTab(res.file);
      onClose();
    } catch (failure) {
      // The message stays while the preview reloads, so a refused write is never mistaken for a finished one.
      setError(failure instanceof Error ? failure.message : String(failure));
      setRefresh(n => n + 1);
    } finally {
      setBusy(false);
    }
  }

  // Opening straight through: nothing to show while the lookup runs.
  if (intent === 'open' && !context && !error) return null;
  const pages = new Set(context?.drafts.map(item => item.page));
  const targetProject = codeFiles.find(f => f.file === targetFile);
  const targetBoard = boards.find(b => b.id === targetBoardId);
  const view = plan && describePlan(plan);
  const prop = (label: string, control: React.ReactNode) => <div className="handoff-prop"><span className="send-code-label">{label}</span>{control}</div>;
  const projectItems = (): MenuItem[] => codeFiles.map(f => ({ label: f.name, checked: !newProject && f.file === targetFile, onSelect: () => { setDest('existing'); setError(''); intent === 'suggest' ? setSuggestProject(f.file) : setProject(f.file); } }));
  const projectField = prop('Project', <SelectTrigger label="Project" value={targetProject?.name ?? 'Choose project'} disabled={busy} items={projectItems} />);
  const noProjects = <p className="send-code-hint">No Code projects in this workspace yet.</p>;
  const newProject = intent === 'implement' && dest === 'new';

  return (
    <Dialog label={CODE_ACTION[intent].title} size="sm" className="send-code-dialog handoff-dialog" onClose={onClose}>
      <form className="dialog-form" onSubmit={submit}>
        <DialogHead title={CODE_ACTION[intent].title} onClose={onClose} />
        <DialogBody className="send-code-body">
          <div className="handoff-draft">
            <div className="handoff-grow">
              {nodeIds?.length ? <p className="handoff-name">{summary ?? draft?.name ?? `${nodeIds.length} layers`}</p> : (
                <SelectTrigger
                  label="Board"
                  value={draft?.name ?? (context ? context.drafts.length ? 'Choose a board' : 'No artboards in this file' : 'Loading…')}
                  disabled={busy || !context?.drafts.length}
                  items={() => (context?.drafts ?? []).map(item => ({
                    label: pages.size > 1 ? `${item.name} · ${item.page}` : item.name,
                    checked: item.nodeId === single,
                    onSelect: () => { setPicked([item.nodeId]); setSuggestProject(''); },
                  }))}
                />
              )}
              {view && <p className="send-code-hint">{view.detail}</p>}
            </div>
            {newProject && defaultMode === 'board' && <SelectTrigger label="Framework" className="handoff-framework" value={framework === 'astro' ? 'Astro' : 'React'} disabled={busy}
              items={() => [{ value: 'astro' as const, label: 'Astro' }, { value: 'react' as const, label: 'React' }].map(item => ({ label: item.label, checked: item.value === framework, onSelect: () => setFramework(item.value) }))} />}
          </div>
          {intent === 'implement' && <>
            {/* One destination: a new project, or any existing Code project. */}
            {prop('Project', <SelectTrigger label="Project" value={newProject ? 'New project' : targetProject?.name ?? 'Choose project'} disabled={busy}
              items={() => [{ label: 'New project', checked: newProject, onSelect: () => { setDest('new'); setError(''); } }, ...(codeFiles.length ? ['separator' as const, ...projectItems()] : [])]} />)}
            {newProject && prop('Name', <Field className="field-row" aria-label="Project name" placeholder="Project name" value={name} disabled={busy} autoFocus onChange={e => setName(e.currentTarget.value)} />)}
            {newProject && linked && <p className="send-code-hint">This draft already has a project, {linked.name}. A second one unlinks the two, so they stop sharing a tab.</p>}
            {/* A reusable part is the only time the kind is a choice; a picked board is a board. */}
            {!newProject && defaultMode !== 'board' && prop('Add as', <Segmented fill size="small" label="Add as" value={mode} onChange={setMode} options={KIND_OPTIONS} />)}
            {(newProject ? framework === 'react' : (!plan || plan.tokens.policy !== 'astro')) &&
              <Checkbox label="Transfer design tokens & fonts" checked={includeTokens} onChange={setIncludeTokens} disabled={busy} />}
          </>}
          {intent === 'suggest' && (codeFiles.length ? <>
            {projectField}
            {prop('Screen', <SelectTrigger
              label="Screen"
              value={targetBoard?.name ?? 'No boards found'}
              disabled={busy || !boards.length}
              items={() => boards.map(b => ({ label: b.name, checked: b.id === targetBoardId, onSelect: () => setTargetBoardId(b.id) }))}
            />)}
            <p className="send-code-hint">Attaches the draft as a reference and posts a comment on this screen. App source is not changed.</p>
          </> : noProjects)}
          {intent === 'open' && (implemented.length ? prop('Open', <SelectTrigger
            label="Implementation"
            value={`${toOpen!.name} · ${projectName(toOpen!.file)}`}
            disabled={implemented.length < 2}
            items={() => implemented.map(item => ({
              label: `${item.name} · ${projectName(item.file)}`,
              checked: item === toOpen,
              onSelect: () => setOpenId(`${item.file}:${item.id}`),
            }))}
          />) : <p className="send-code-hint">{context ? single ? 'This board has no implementation yet.' : 'Choose a board to compare.' : 'Loading…'}</p>)}
          {intent !== 'open' && (plan
            ? <HandoffPreview plan={plan} />
            : <p className="send-code-hint">{request ? previewError ? 'No preview.' : 'Preparing preview…' : picked.length ? 'Choose a destination to preview what will be written.' : 'Choose a board to preview what will be written.'}</p>)}
        </DialogBody>
        <DialogFoot error={error || previewError || undefined} meta={intent === 'open' ? 'Read-only' : 'Writes only what is listed'}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={!canSubmit} aria-busy={busy}>
            {busy ? 'Writing…' : CODE_ACTION[intent].verb}
          </Button>
        </DialogFoot>
      </form>
    </Dialog>
  );
}
