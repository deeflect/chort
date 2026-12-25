import { useState } from 'react';
import { Code2, Download, File, FileCode, FolderOpen, LayoutDashboard, PanelTop, Smartphone, TriangleAlert, Upload, X, type LucideIcon } from 'lucide-react';
import { api } from '../client/api.ts';
import { openRepoSetup } from './setup/RepoSetup.tsx';
import { client, openTab } from './store.ts';
import { Button, Field, IconButton } from './ui/controls.tsx';
import { Dialog, DialogBody, DialogFoot, DialogHead } from './ui/Dialog.tsx';
import { Menu, type MenuItem } from './ui/Menu.tsx';
import './NewFile.css';

// Home's open folder, where new files go; null everywhere else.
export const newFiles: { folder: string | null } = { folder: null };
// Files are created at the top level, then moved, so in a folder the name has to be free in both places. An untitled file's name is free across drafts and Code.
export async function createHere<T extends { file: string }>(create: (name?: string) => Promise<T>, base = 'Untitled'): Promise<string> {
  const parent = newFiles.folder;
  if (!parent && base !== 'Untitled') return (await create()).file;
  const taken = new Set(client.files.map(info => info.name.toLowerCase()));
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
  const { file } = await create(name);
  if (!parent) return file;
  try { return (await api('files.move', { file, parent })).file; }
  catch (error) { client.setError(error); return file; }
}

let creating = false; // a second click while the first is under way does nothing
async function createAndOpen(create: Parameters<typeof createHere>[0], beforeOpening?: () => void): Promise<void> {
  if (creating) return;
  creating = true;
  try { const file = await createHere(create); await client.refreshFiles(); beforeOpening?.(); openTab(file); }
  catch (error) { client.setError(error); }
  finally { creating = false; }
}
export const createFile = (beforeOpening?: () => void, kind: 'canvas' | 'code' = 'canvas') =>
  createAndOpen(name => kind === 'code' ? api('code/create', { name: name ?? 'Untitled' }) : api('files.create', { name }), beforeOpening);

type FileTemplate = 'landing' | 'dashboard' | 'mobile';
export const TEMPLATES: { value: FileTemplate; label: string; icon: LucideIcon }[] = [
  { value: 'landing', label: 'Landing page', icon: PanelTop },
  { value: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { value: 'mobile', label: 'Mobile app', icon: Smartphone },
];

const createFromTemplate = (template: FileTemplate) => createAndOpen(name => api('files.create', { name, template }));

// The New file menu's middle group: templates, then Import from Paper.
export function templateMenuItems(create = createFromTemplate, onImport?: () => void): MenuItem[] {
  const items: MenuItem[] = TEMPLATES.map(item => ({ label: item.label, icon: item.icon, onSelect: () => void create(item.value) }));
  return onImport ? [...items, 'separator', { label: 'Import from Paper…', icon: Download, onSelect: onImport }] : items;
}

const PAPER_TYPES = /\.(?:json|jsx|tsx|html|htm)$/i;
const kb = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
type Picked = { name: string; size: number; content: string; error: string };

// Board W4-02: drop, paste or pick an export; the picked file shows as one row, a bad one in red with the reason in the footer.
function ImportPaperDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<Picked | null>(null);
  const [busy, setBusy] = useState(false);
  const choose = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.jsx,.tsx,.html,.htm';
    input.onchange = () => { const file = input.files?.[0]; if (file) void take(file); };
    input.click();
  };

  const take = async (file: File) => {
    const ok = PAPER_TYPES.test(file.name);
    const content = ok ? await file.text().catch(() => '') : '';
    setPicked({ name: file.name, size: file.size, content, error: ok && content.trim() ? '' : 'Not a Paper export' });
    if (ok && !name.trim()) setName(file.name.replace(PAPER_TYPES, ''));
  };
  const paste = (event: React.ClipboardEvent) => {
    if ((event.target as HTMLElement).closest('input')) return;
    const file = event.clipboardData.files[0];
    const text = event.clipboardData.getData('text');
    if (!file && !text.trim()) return;
    event.preventDefault();
    if (file) void take(file);
    else setPicked({ name: 'Pasted text', size: new Blob([text]).size, content: text, error: '' });
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !picked || picked.error) return;
    setBusy(true);
    try {
      const trimmed = name.trim();
      const file = await createHere(free => api('files.importPaper', { name: free ?? (trimmed || undefined), content: picked.content }), trimmed || 'Imported from Paper');
      await client.refreshFiles();
      openTab(file);
      onClose();
    } catch (failure) { setPicked({ ...picked, error: failure instanceof Error ? failure.message : String(failure) }); }
    finally { setBusy(false); }
  };

  return <Dialog label="Import from Paper" size="sm" onClose={onClose}>
    <form className="dialog-form" onSubmit={submit} onPaste={paste}
      onDragOver={event => event.preventDefault()}
      onDrop={event => { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file && !busy) void take(file); }}>
      <DialogHead title="Import from Paper" onClose={onClose} />
      <DialogBody>
        {picked
          ? <div className={`paper-import-picked${picked.error ? ' is-error' : ''}`}>
            <span className="icon-slot">{picked.error ? <TriangleAlert size={14} strokeWidth={1.5} aria-hidden /> : <FileCode size={14} strokeWidth={1.5} aria-hidden />}</span>
            <span className="mono paper-import-file" title={picked.name}>{picked.name}</span>
            {!picked.error && <span className="mono paper-import-size">{kb(picked.size)}</span>}
            <IconButton icon={X} label="Clear" disabled={busy} onClick={() => setPicked(null)} />
          </div>
          : <div className="paper-import-drop">
            <Upload size={14} strokeWidth={1.5} aria-hidden />
            <span>Drop an export or paste it</span>
            <Button className="button-chip" onClick={choose}>Choose file</Button>
          </div>}
        <Field aria-label="File name" placeholder="File name" value={name} disabled={busy} onChange={event => setName(event.currentTarget.value)} />
      </DialogBody>
      <DialogFoot meta="JSX · HTML · JSON" error={picked?.error}>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={busy || !picked || !!picked.error} aria-busy={busy}>Import</Button>
      </DialogFoot>
    </form>
  </Dialog>;
}

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
export const beta = <span className="mono">Beta</span>;
// The one New file menu, on Home and at the end of the tab bar. It stays mounted: the Paper import outlives the menu that opened it.
export function NewFileMenu({ anchor, close }: { anchor: DOMRect | null; close: () => void }) {
  const [importing, setImporting] = useState(false);
  return <>
    {anchor && <Menu anchor={anchor} label="New file" align="end" onClose={close} items={[
      { label: 'New draft', icon: File, keycap: MAC ? '⌘N' : 'Ctrl N', onSelect: () => void createFile() },
      ...templateMenuItems(createFromTemplate, () => setImporting(true)),
      'separator',
      { label: 'Open Astro or React project…', icon: FolderOpen, trailing: beta, onSelect: openRepoSetup },
      { label: 'New React project', icon: Code2, trailing: beta, onSelect: () => void createFile(undefined, 'code') },
    ]} />}
    {importing && <ImportPaperDialog onClose={() => setImporting(false)} />}
  </>;
}
