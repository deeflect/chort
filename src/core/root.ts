import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Where the app's own files (dist/, skills/, package.json) live; a packaged shell passes root or CHORT_ROOT.
export const appRoot = (root?: string) => resolve(root ?? process.env.CHORT_ROOT ?? process.env.AIUI_ROOT ?? fileURLToPath(new URL('../..', import.meta.url)));
