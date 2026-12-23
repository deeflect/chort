import { useState } from 'react';
import { Box, FolderOpen, Terminal } from 'lucide-react';
import { Dialog, DialogBody, DialogFoot, DialogHead } from '../ui/Dialog.tsx';
import { Button } from '../ui/controls.tsx';
import type { ProjectState } from './useProject.ts';

// The footer's one control for a trusted Astro project: it names the current preview mode and opens the
// confirmation that switches it. Nothing is sent until the owner confirms.
export function ProjectMode({ state }: { state: ProjectState }) {
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const mode = state.project?.trusted ? state.project.projectMode : undefined;
  if (!mode) return null;
  const title = mode.project ? 'Return to static preview?' : 'Run this Astro project?';
  return (
    <>
      <Button
        aria-haspopup="dialog"
        aria-label={`Astro preview: ${mode.project ? 'project server' : 'static'}. Change`}
        title={mode.project ? 'Running this site’s own Astro dev server' : 'Static markup only. No project config, integrations or islands'}
        disabled={state.starting || switching}
        onClick={() => setOpen(true)}
      >
        {mode.project ? 'Project' : 'Static'}
      </Button>
      {open && (
        <Dialog label={title} size="sm" className="code-trust" onClose={() => setOpen(false)}>
          <DialogHead title={title} onClose={() => setOpen(false)} />
          <DialogBody>
            <p>
              {mode.project
                ? 'Chort stops this site’s Astro dev server and previews pages as static markup again: no project config, integrations, client islands or page scripts. Your files stay as they are.'
                : 'Chort starts this site’s own Astro dev server on 127.0.0.1. Its config, every integration and every Vite plugin it loads run with your account’s full access to files and network. This enables client islands and page scripts, and Astro writes its .astro cache in this folder.'}
            </p>
            <div className="code-trust-info">
              <FolderOpen size={14} />
              <span>{mode.root}</span>
              {!mode.project && (
                <>
                  <Terminal size={14} />
                  <span>{mode.config ?? 'Astro default config (no config file)'}</span>
                  {mode.packages.length > 0 && (
                    <>
                      <Box size={14} />
                      <span>{mode.packages.join(', ')}</span>
                    </>
                  )}
                </>
              )}
            </div>
          </DialogBody>
          <DialogFoot>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (switching) return;
                setOpen(false);
                setSwitching(true);
                void state.setProjectMode(!mode.project).finally(() => setSwitching(false));
              }}
            >
              {mode.project ? 'Use static preview' : 'Run project server'}
            </Button>
          </DialogFoot>
        </Dialog>
      )}
    </>
  );
}
