import { useEffect, useSyncExternalStore } from 'react';
import { CircleAlert, Folder, Globe, LoaderCircle, RotateCw, Shield } from 'lucide-react';
import { api } from '../../../client/api.ts';
import { getTelemetryState, refreshTelemetryState, setTelemetryEnabled, subscribeTelemetry, track } from '../../telemetry.tsx';
import type { Info } from '../Agents.tsx';
import { Button, Switch } from '../controls.tsx';
import { TelemetryDetailsButton } from '../TelemetryDetails.tsx';
import { useUpdateState } from '../updates/state.ts';
import { openWhatsNew } from '../updates/UpdatesHost.tsx';
import { CopyButton, Group, Line } from './parts.tsx';

// Shown with ~ for the home folder; the copy is the full path.
const short = (path: string) => path.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');

export function General({ info }: { info: Info }) {
  const desktop = typeof window !== 'undefined' ? window.chortDesktop : undefined;
  const update = useUpdateState();
  const telemetry = useSyncExternalStore(subscribeTelemetry, getTelemetryState, getTelemetryState);
  useEffect(() => { void refreshTelemetryState(); }, []);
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
        {ready ? <Button variant="primary" onClick={() => { track('feature_used', { feature: 'update_installed' }); void desktop?.installUpdate(); }}>Restart to update</Button> : desktop && <>
          <Button onClick={openWhatsNew}>What’s new</Button>
          {status !== 'unsupported' && <Button className={`set-update${checking ? ' is-checking' : ''}`} icon={checking ? LoaderCircle : undefined} disabled={checking} aria-busy={checking} onClick={() => void desktop.checkForUpdates()}>
            {checking ? 'Checking' : failed ? 'Try again' : 'Check for updates'}
          </Button>}
        </>}
      </Line>
    </Group>
    <Group title="Privacy">
      <Line
        icon={Shield}
        danger={!!telemetry.error}
        className={telemetry.error ? 'is-error' : ''}
        name="Anonymous usage & crash counts"
        description={telemetry.error
          ? telemetry.error
          : telemetry.lockedByEnv
            ? 'Disabled by DO_NOT_TRACK or CHORT_TELEMETRY=0'
            : 'Counts and error categories only. Never includes files, prompts, paths, or personal info.'}
      >
        <TelemetryDetailsButton />
        <Switch
          label="Anonymous usage & crash counts"
          checked={telemetry.loaded ? telemetry.enabled : false}
          disabled={!telemetry.loaded || telemetry.lockedByEnv || telemetry.saving}
          onChange={next => void setTelemetryEnabled(next)}
        />
      </Line>
    </Group>
  </>;
}
