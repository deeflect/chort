import type { ReportInput, SystemInfo } from '../shared/api.ts';

export type CanvasMenuCommand = 'undo' | 'redo' | 'selectAll' | 'zoomIn' | 'zoomOut' | 'fit' | 'fitSelection' | 'actualSize'
  | 'pixelGrid' | 'snap' | 'rulers' | 'guides' | 'layoutGrids' | 'comments' | 'hideUi'
  | 'rename' | 'duplicate' | 'group' | 'ungroup' | 'flex' | 'front' | 'back' | 'forward' | 'backward'
  | 'importUrl' | 'exportSelection';
export type DesktopMenuCommand = CanvasMenuCommand | 'newFile' | 'openFile' | 'recent' | 'workspace'
  | 'closeTab' | 'nextTab' | 'previousTab' | 'about' | 'settings' | 'shortcuts' | 'connectAgent' | 'report' | 'whatsNew';

export type DesktopMenuState =
  | { mode: 'workspace'; active: string | null; tabs: number; text: boolean; modal: boolean; recent: { file: string; name: string; parent: string | null }[] }
  | { mode: 'canvas'; file: string; available: CanvasMenuCommand[]; checked: CanvasMenuCommand[] }
  | { mode: 'stopped' };

// Published by electron/updates.mjs. picture is a data URL.
export type UpdateState = { status: 'unsupported' | 'idle' | 'checking' | 'current' | 'error' }
  | { status: 'ready'; version: string; headline: string; picture: string | null };

// The Electron preload's bridge; absent in a browser.
declare global {
  interface Window {
    chortDesktop?: {
      capture(): Promise<string>;
      restart(): void;
      crash(): Promise<{ log: string; system: SystemInfo }>;
      report(input: ReportInput): Promise<{ ref: string }>;
      checkForUpdates(): Promise<void>;
      installUpdate(): Promise<void>;
      onUpdateState?(handler: (state: UpdateState) => void): () => void;
      serverInfo(): Promise<{ port: number | null; defaultPort: number; url: string | null }>;
      chooseFolder?(): Promise<string | null>;
      menuState(state: DesktopMenuState): void;
      onFullScreen?(handler: (fullScreen: boolean) => void): () => void;
      onMenuCommand(handler: (command: DesktopMenuCommand, file?: string) => void): () => void;
      onBeforeClose?(handler: () => Promise<void> | void): () => void;
    };
  }
}
export {};
