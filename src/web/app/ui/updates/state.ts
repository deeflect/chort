import { useEffect, useState } from 'react';
import type { UpdateState } from '../../../desktop.d.ts';

export const CHANGELOG_URL = 'https://chort.design/changelog';

// The desktop app's updater; null in a browser.
export function useUpdateState(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => window.chortDesktop?.onUpdateState?.(setState), []);
  return state;
}
