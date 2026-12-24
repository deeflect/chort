import { Component, type ErrorInfo, type ReactNode } from 'react';
import { api } from '../client/api.ts';
import {
  classifyErrorKind,
  type TelemetryEventName,
  type TelemetryProps,
  type TelemetryState,
} from '../../shared/telemetry.ts';
import { Button } from './ui/controls.tsx';
import { Glyph } from './ui/glyph/Glyph.tsx';

export type TelemetrySnapshot = TelemetryState & { loaded: boolean; saving: boolean; error: string | null };

const INITIAL: TelemetrySnapshot = { loaded: false, saving: false, enabled: false, decided: false, lockedByEnv: false, error: null };

let snapshot: TelemetrySnapshot = INITIAL;
const listeners = new Set<() => void>();
let seq = 0;
let errorCount = 0;
const seenErrors = new Set<string>();

function publish(next: TelemetrySnapshot) {
  snapshot = next;
  listeners.forEach(fn => fn());
}

export function getTelemetryState(): TelemetrySnapshot { return snapshot; }
export function subscribeTelemetry(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export async function refreshTelemetryState(): Promise<TelemetrySnapshot> {
  const token = ++seq;
  try {
    const next = await api('telemetry.get', {});
    if (token === seq) publish({ ...next, loaded: true, saving: false, error: null });
    return snapshot;
  } catch {
    if (token === seq) publish({ ...snapshot, loaded: false, saving: false, error: 'Could not read privacy setting' });
    return snapshot;
  }
}

export async function setTelemetryEnabled(enabled: boolean): Promise<boolean> {
  const token = ++seq;
  publish({ ...snapshot, saving: true, error: null });
  try {
    const next = await api('telemetry.set', { enabled });
    if (token === seq) publish({ ...next, loaded: true, saving: false, error: null });
    return true;
  } catch {
    if (token === seq) publish({ ...snapshot, saving: false, error: 'Could not save privacy setting' });
    return false;
  }
}

export async function decideTelemetry(enabled: boolean): Promise<boolean> {
  const token = ++seq;
  publish({ ...snapshot, saving: true, error: null });
  try {
    const next = await api('telemetry.decide', { enabled });
    if (token === seq) publish({ ...next, loaded: true, saving: false, error: null });
    return true;
  } catch {
    if (token === seq) publish({ ...snapshot, saving: false, error: 'Could not save privacy preference' });
    return false;
  }
}

export function track(event: TelemetryEventName, props?: TelemetryProps): void {
  void api('telemetry.track', { event, ...(props ? { props } : {}) }).catch(() => {});
}

export function reportRendererError(source: 'window' | 'rejection' | 'react', error: unknown): void {
  if (errorCount >= 20) return;
  const error_kind = classifyErrorKind(error);
  const fingerprint = `${source}:${error_kind}`;
  if (seenErrors.has(fingerprint)) return;
  seenErrors.add(fingerprint);
  errorCount++;
  // Never send error.message or stack traces automatically — closed category only.
  track('renderer_error', { source, error_kind });
}

export function installErrorTracking(): () => void {
  if (typeof window === 'undefined') return () => {};
  const onError = (event: ErrorEvent) => { reportRendererError('window', event.error ?? event.message); };
  const onRejection = (event: PromiseRejectionEvent) => { reportRendererError('rejection', event.reason); };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, { crashed: boolean }> {
  override state = { crashed: false };
  static getDerivedStateFromError() { return { crashed: true }; }
  override componentDidCatch(error: Error, _info: ErrorInfo) {
    reportRendererError('react', error);
  }
  override render() {
    if (!this.state.crashed) return this.props.children;
    return <div className="empty-state" role="alert">
      <Glyph state="error" size={64} label="Error" />
      <p>Something went wrong in the window.</p>
      <Button variant="primary" onClick={() => location.reload()}>Reload chort</Button>
    </div>;
  }
}
