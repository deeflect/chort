import { CircleAlert, Folder, Globe, LoaderCircle, RotateCw } from 'lucide-react';
import { api } from '../../../client/api.ts';
import type { Info } from '../Agents.tsx';
import { Button } from '../controls.tsx';
import { useUpdateState } from '../updates/state.ts';
import { openWhatsNew } from '../updates/UpdatesHost.tsx';
import { CopyButton, Group, Line } from './parts.tsx';

// Shown with ~ for the home folder; the copy is the full path.
const short = (path: string) => path.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');

export function General({ info }: { info: Info }) {
  const desktop = typeof window !== 'undefined' ? window.chortDesktop : undefined;
  const update = useUpdateState();
  const status = update?.status, checking = status === 'checking', failed = status === 'error', ready = update?.status === 'ready' ? update : null;
  const updateDesc = !desktop ? 'Updates come with the desktop app'
    : ready ? `${ready.version || 'An update'} is ready`
    : status === 'unsupported' ? 'Updates need the installed Apple silicon app'
    : failed ? 'Couldn’t check for updates' : status === 'current' ? 'Up to date' : undefined;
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
      <Line icon={RotateCw} danger={failed} className={failed ? 'is-error' : ''} name={`Version ${info.version}`} description={updateDesc}>
        {ready ? <Button variant="primary" onClick={() => void desktop?.installUpdate()}>Restart to update</Button> : desktop && <>
          <Button onClick={openWhatsNew}>What’s new</Button>
          {status !== 'unsupported' && <Button className={`set-update${checking ? ' is-checking' : ''}`} icon={checking ? LoaderCircle : undefined} disabled={checking} aria-busy={checking} onClick={() => void desktop.checkForUpdates()}>
            {checking ? 'Checking' : failed ? 'Try again' : 'Check for updates'}
          </Button>}
        </>}
      </Line>
    </Group>
  </>;
}
