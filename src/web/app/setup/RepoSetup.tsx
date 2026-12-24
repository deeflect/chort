import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { FolderOpen } from 'lucide-react';
import type { RepoCandidate, RepoSetup } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import { client, openTab } from '../store.ts';
import { Button, Checkbox, Disclosure, Field, ItemRow, SearchField } from '../ui/controls.tsx';
import { Dialog, DialogBody, DialogFoot, DialogHead } from '../ui/Dialog.tsx';
import './RepoSetup.css';

// The New file menus open one wizard, which outlives the menu that asked for it.
let shown = false;
const listeners = new Set<() => void>();
const show = (next: boolean) => { shown = next; listeners.forEach(listener => listener()); };
export const openRepoSetup = () => show(true);

export function RepoSetupHost() {
  const open = useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => shown);
  return open ? <RepoSetupDialog onClose={() => show(false)} /> : null;
}

const keyOf = (c: RepoCandidate) => `${c.module}:${c.export}`;
const message = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);

// Reads the folder first, then lists every write before the one button that makes them.
function RepoSetupDialog({ onClose }: { onClose: () => void }) {
  const [path, setPath] = useState('');
  const [setup, setSetup] = useState<RepoSetup | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState('');
  const [approvedPage, approvePage] = useState('');
  const [approvedProject, approveProject] = useState('');
  const [wrap, setWrap] = useState(true);
  const [busy, setBusy] = useState('');
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const [wrapperOpen, setWrapperOpen] = useState(false);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const chooseFolder = window.chortDesktop?.chooseFolder;
  const inspectSeq = useRef(0);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const visible = setup?.candidates.filter(c => (`${c.name} ${keyOf(c)}`).toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const pick = visible.find(c => keyOf(c) === picked) ?? visible[0];
  const native = !!pick?.module.endsWith('.astro');
  const approved = !native || approvedPage === pick?.plan;
  const project = native && approved && approvedProject === pick?.plan;
  const install = !!setup && !setup.deps.ready && setup.deps.auto;
  const writesWrapper = !!pick?.wrapper && !pick.wrapper.exists && wrap;
  const ready = !!setup && !setup.blockers.length && !!pick && (setup.deps.ready || install);

  async function inspect(root = path) {
    const seq = ++inspectSeq.current;
    setSetup(null);
    setQuery('');
    setPicked('');
    approvePage('');
    approveProject('');
    setWrap(true);
    setBusy('Checking…');
    setError('');
    try {
      const next = await api('code/setup-inspect', { root });
      if (!mounted.current || seq !== inspectSeq.current) return;
      setSetup(next);
      setPath(next.root);
    } catch (failure) { if (mounted.current && seq === inspectSeq.current) setError(message(failure)); }
    finally { if (mounted.current && seq === inspectSeq.current) setBusy(''); }
  }
  async function choose() {
    if (busy) return;
    setBusy('Choosing folder…');
    let folder: string | null | undefined;
    try { folder = await chooseFolder?.(); }
    finally { if (mounted.current) setBusy(''); }
    if (folder && mounted.current) { setPath(folder); await inspect(folder); }
  }
  // Enter only checks a folder. Granting trust takes the button itself.
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!busy && !setup) void inspect();
  }
  async function confirm() {
    if (busy || !setup || !ready || !approved || !pick) return;
    setOpening(true);
    setBusy(install ? 'Installing packages…' : 'Opening…');
    setError('');
    try {
      const opened = await api('code/setup-open', { root: setup.root, identity: setup.identity, plan: pick.plan, module: pick.module, export: pick.export, wrapper: writesWrapper, install, astro: native, ...(project && { project: true }), trust: true });
      await client.refreshFiles();
      if (!mounted.current) return; // closed meanwhile: the project waits in Home
      openTab(opened.file);
      onClose();
    } catch (failure) {
      if (!mounted.current) { client.setError(failure); return; }
      setOpening(false);
      // A step may have landed before the failure; show the folder as it is now.
      await inspect(setup.root);
      setError(message(failure));
      setBusy('');
    }
  }

  // Projects already linked to this folder keep working in place; only the folders they may run change.
  async function allowPackages() {
    if (busy || !setup) return;
    setBusy('Allowing…');
    setError('');
    let failed = '';
    try { await api('code/setup-packages', { root: setup.root, identity: setup.identity, packages: setup.packages.map(({ root, identity }) => ({ root, identity })) }); }
    catch (failure) { failed = message(failure); }
    if (!mounted.current) return;
    await inspect(setup.root);
    if (failed && mounted.current) setError(failed);
  }

  return (
    <Dialog label="Open Astro or React project" size="md" className="repo-setup" onClose={onClose}>
      <form className="dialog-form" onSubmit={submit}>
        <DialogHead title="Open Astro or React project" onClose={onClose} />
        <DialogBody>
          <div className="repo-setup-field">
            <span className="repo-setup-label">Project folder</span>
            <div className="repo-setup-path">
              <Field aria-label="Project folder" placeholder="~/code/app" value={path} disabled={!!busy} autoFocus spellCheck={false}
                onChange={event => { setPath(event.currentTarget.value); setSetup(null); }} />
              {chooseFolder && <Button icon={FolderOpen} disabled={!!busy} onClick={() => void choose()}>Choose</Button>}
            </div>
            <p className="repo-setup-hint">{setup
              ? 'This is the folder Chort will link and run. Edit the path to check another one.'
              : 'Choose an Astro site or a React + Vite app. Chort only reads the folder until you confirm.'}</p>
          </div>
          {setup?.blockers.map(text => <p key={text} className="repo-setup-blocker" role="alert">{text}</p>)}
          {!!setup?.blockers.length && <Button disabled={!!busy} onClick={() => void inspect()}>Check again</Button>}
          {!!setup?.existing.length && (
            <div className="repo-setup-field">
              <span className="repo-setup-label">Already linked in this workspace</span>
              {setup.existing.map(project => <ItemRow key={project.file} disabled={!!busy} label={project.name} trailing={<span className="mono">Open</span>}
                onClick={() => { openTab(project.file); onClose(); }} />)}
            </div>
          )}
          {setup && !setup.blockers.length && (!!setup.packages.length || setup.unapproved) && (
            <div className="repo-setup-field">
              <span className="repo-setup-label">Shared folders</span>
              <p className="repo-setup-hint">{setup.packages.length
                ? 'This app imports code from outside its folder. Chort can run it only after you approve these folders.'
                : 'This app no longer imports the shared folders you approved. Update its linked projects to remove their access.'}</p>
              <ul className="repo-setup-notes">{setup.packages.map(p => <li key={p.root}>{p.name} <span className="mono">{p.root}</span></li>)}</ul>
              {setup.unapproved && <Button disabled={!!busy} onClick={() => void allowPackages()}>{setup.packages.length ? 'Allow for linked projects' : 'Update linked projects'}</Button>}
            </div>
          )}
          {setup && !setup.blockers.length && <>
            {!setup.deps.ready && !setup.deps.auto && (
              <div className="repo-setup-field">
                <span className="repo-setup-label">Packages</span>
                <p className="repo-setup-hint">This repo’s packages are not installed. Run <code className="code-sample">{setup.deps.command}</code> in the folder, then check again.</p>
                <Button disabled={!!busy} onClick={() => void inspect()}>Check again</Button>
              </div>
            )}
            <div className="repo-setup-field">
              <span className="repo-setup-label">Screen to open</span>
              {setup.candidates.length > 8 && <SearchField aria-label="Filter exports" placeholder="Filter exports" value={query} onChange={value => { if (!busy) { setQuery(value); setWrap(true); } }} />}
              <div className="repo-setup-list">
                {visible.map(c => <ItemRow key={keyOf(c)} label={c.name} aria-pressed={c === pick} disabled={!!busy}
                  trailing={<span className="mono" title={c.module}>{c.module}{c.wrapper ? ' · wrapper' : ''}</span>} onClick={() => { setPicked(keyOf(c)); setWrap(true); }} />)}
                {!visible.length && <p className="repo-setup-hint">No supported pages or React exports found{query ? ' for this filter' : ''}.</p>}
              </div>
              {setup.truncated && <p className="repo-setup-hint">This is a large repo, so the list stops early. A missing screen can still be opened through a wrapper file.</p>}
            </div>
            {pick?.wrapper && (
              <div className="repo-setup-field">
                <Disclosure className="repo-setup-fold" open={wrapperOpen} onToggle={() => setWrapperOpen(!wrapperOpen)} label={`Wrapper for ${pick.name}`} />
                {wrapperOpen && <><ul className="repo-setup-notes">{pick.reasons.map(text => <li key={text}>{text}</li>)}</ul>
                {pick.wrapper.exists
                  ? <p className="repo-setup-hint"><span className="mono">{pick.wrapper.path}</span> already exists and stays unchanged. Choose it in the list to open it.</p>
                  : <>
                    <Checkbox label={`Write ${pick.wrapper.path}`} checked={wrap} onChange={setWrap} disabled={!!busy} />
                    <pre className="code-sample repo-setup-code">{pick.wrapper.code}</pre>
                  </>}</>}
              </div>
            )}
            {!!setup.limits.length && (
              <div className="repo-setup-field">
                <Disclosure className="repo-setup-fold" open={limitsOpen} onToggle={() => setLimitsOpen(!limitsOpen)} label="Setup limits" count={setup.limits.length} />
                {limitsOpen && <ul className="repo-setup-notes">{setup.limits.map(text => <li key={text}>{text}</li>)}</ul>}
              </div>
            )}
            {ready && (
              <div className="repo-setup-field">
                {native && <Checkbox label="Allow this project to run Astro server code on my Mac during previews" checked={approved} onChange={value => approvePage(value ? pick!.plan : '')} disabled={!!busy} />}
                {native && setup.project && <>
                  <Checkbox label="Also run this project’s own Astro config and integrations" checked={project} onChange={value => approveProject(value ? pick!.plan : '')} disabled={!!busy || !approved} />
                  <p className="repo-setup-hint">Off: static markup only. On: Chort starts this site’s Astro dev server on 127.0.0.1, which runs {setup.project.config
                    ? <span className="mono">{setup.project.config}</span> : 'Astro’s default config'} and every integration and Vite plugin it loads{setup.project.packages.length
                    ? <> (this site lists <span className="mono">{setup.project.packages.join(', ')}</span>)</> : ''} with your account’s full access to files and network. It enables client islands and page scripts, and Astro writes its <span className="mono">.astro</span> cache in the repo.</p>
                </>}
                <span className="repo-setup-label">On confirm</span>
                <ul className="repo-setup-notes">
                  {install && <li>Runs <code className="code-sample">{setup.deps.command}</code> in the repo. It creates node_modules and skips package install scripts.</li>}
                  {writesWrapper && <li>Writes <span className="mono">{pick!.wrapper!.path}</span> in the repo.</li>}
                  <li>Creates the project {setup.name} in this workspace and trusts it to run this folder’s code and packages{setup.packages.length ? ', and the shared folders above,' : ''} on your Mac.</li>
                  {setup.unapproved && <li>Gives the other projects linked to this folder the same shared folders.</li>}
                  <li>Vite may cache preview files in node_modules. Existing source files stay unchanged.</li>
                </ul>
              </div>
            )}
          </>}
        </DialogBody>
        <DialogFoot error={error || undefined} meta={busy ? opening ? `${busy} Continues if you close this.` : busy : ready && !approved ? 'Allow Astro to continue' : (native ? project ? 'Astro 7 project' : 'Astro 7' : setup ? 'React + Vite' : 'Astro or React')}>
          <Button variant="ghost" onClick={onClose}>{opening ? 'Close' : 'Cancel'}</Button>
          {setup
            ? <Button variant="primary" disabled={!!busy || !ready || !approved} aria-busy={!!busy} onClick={() => void confirm()}>{install ? 'Install, trust and open' : 'Trust and open'}</Button>
            : <Button variant="primary" type="submit" disabled={!!busy || !path.trim()} aria-busy={!!busy}>Check folder</Button>}
        </DialogFoot>
      </form>
    </Dialog>
  );
}
