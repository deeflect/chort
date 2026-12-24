import { useEffect, useSyncExternalStore } from 'react';
import { decideTelemetry, getTelemetryState, refreshTelemetryState, subscribeTelemetry } from '../telemetry.tsx';
import { Button } from './controls.tsx';
import { leaveFade } from './motion.ts';
import { TelemetryDetailsButton } from './TelemetryDetails.tsx';
import './TelemetryNotice.css';

// Quiet one-time corner notice for existing users who finished onboarding before telemetry existed.
// Nothing is sent until they acknowledge or opt out; they can also change it anytime in Settings → General.
export function TelemetryNotice({ active }: { active: boolean }) {
  const telemetry = useSyncExternalStore(subscribeTelemetry, getTelemetryState, getTelemetryState);
  useEffect(() => {
    if (!active) return;
    void refreshTelemetryState();
  }, [active]);
  if (!active || !telemetry.loaded || telemetry.decided || telemetry.lockedByEnv) return null;
  return <div ref={leaveFade} className="tel-notice-slot">
    <section className="tel-notice" aria-label="Privacy notice" onPointerDown={event => event.stopPropagation()}>
      <div className="tel-notice-text" role="status">
        <span className="tel-notice-title">Anonymous usage &amp; crash counts</span>
        <p className="tel-notice-desc">
          Helps fix bugs and improve chort. Never includes files, prompts, paths, error text, or personal info. Change anytime in Settings.
        </p>
        {telemetry.error && <span className="tel-notice-error" role="alert">{telemetry.error}</span>}
      </div>
      <div className="tel-notice-actions">
        <TelemetryDetailsButton />
        <div className="tel-notice-buttons">
          <Button variant="ghost" disabled={telemetry.saving} onClick={() => void decideTelemetry(false)}>Opt out</Button>
          <Button variant="primary" disabled={telemetry.saving} onClick={() => void decideTelemetry(true)}>Got it</Button>
        </div>
      </div>
    </section>
  </div>;
}
