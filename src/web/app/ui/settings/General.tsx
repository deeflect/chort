import { useState } from 'react';
import { CircleAlert, Folder, Globe, LoaderCircle, RotateCw } from 'lucide-react';
import { api } from '../../../client/api.ts';
import type { Info } from '../Agents.tsx';
import { Button } from '../controls.tsx';
import { CopyButton, Group, Line } from './parts.tsx';

// Shown with ~ for the home folder; the copy is the full path.
const short = (path: string) => path.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');

// A started check reports back through the desktop app itself, so success returns the row to idle.
export async function runUpdateCheck(desktop?: { checkForUpdates?: () => Promise<void> }): Promise<{ state: 'error' | 'idle'; error: string | null }> {
  if (!desktop?.checkForUpdates) return { state: 'idle', error: null };
  try {
    await desktop.checkForUpdates();
    return { state: 'idle', error: null };
  } catch (error) {
    return { state: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

export function General({ info }: { info: Info }) {
  const desktop = typeof window !== 'undefined' ? window.chortDesktop : undefined;
  const [updateState, setUpdateState] = useState<'idle' | 'checking' | 'error'>('idle');
  const checking = updateState === 'checking';
  const checkUpdates = async () => {
    if (!desktop?.checkForUpdates || checking) return;
    setUpdateState('checking');
    setUpdateState((await runUpdateCheck(desktop)).state);
  };
  const updateDesc = !desktop?.checkForUpdates ? 'Updates come with the desktop app' : updateState === 'error' ? "Couldn't check for updates" : undefined;
  return <>
    <Group title="Workspace">
      <Line icon={Folder} name={info.workspace.name} path={short(info.workspace.path)}>
        <CopyButton text={info.workspace.path} label="Copy path" />
        <Button onClick={() => void api('files.reveal', { file: '' }).catch(() => {})}>Show in Finder</Button>
      </Line>
    </Group>
    <Group title="Rendering">
      {info.browser.found
        ? <Line icon={Globe} name={info.browser.name ?? 'Browser'} />
        : <Line icon={CircleAlert} danger name="No browser found" description="Install Google Chrome to render designs" />}
    </Group>
    <Group title="Updates">
      <Line icon={RotateCw} danger={updateState === 'error'} className={updateState === 'error' ? 'is-error' : ''} name={`Version ${info.version}`} description={updateDesc}>
        {desktop?.showNotes && <Button onClick={() => void desktop.showNotes()}>What’s new</Button>}
        {desktop?.checkForUpdates && <Button className={`set-update${checking ? ' is-checking' : ''}`} icon={checking ? LoaderCircle : undefined} disabled={checking} aria-busy={checking} onClick={() => void checkUpdates()}>
          {checking ? 'Checking' : updateState === 'error' ? 'Try again' : 'Check for updates'}
        </Button>}
      </Line>
    </Group>
  </>;
}
