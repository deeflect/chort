import { useSyncExternalStore } from 'react';
import { api } from '../../../client/api.ts';
import { useInfo } from '../Agents.tsx';
import { ReportDialog } from './ReportDialog.tsx';

// About and the desktop Help menu open the same report dialog.
let shown = false;
let capture: string | undefined;
const listeners = new Set<() => void>();
const show = (next: boolean) => { shown = next; listeners.forEach(listener => listener()); };
export const openReport = async () => { capture = await window.chortDesktop?.capture().catch(() => undefined); show(true); };

export function ReportHost() {
  const open = useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => shown);
  const info = useInfo();
  const desktop = window.chortDesktop;
  return open ? <ReportDialog send={input => api('report.send', input)} system={info?.system} loadLogs={() => api('report.logs', {}).then(result => result.text)}
    capture={desktop && capture} onClose={() => show(false)} /> : null;
}
