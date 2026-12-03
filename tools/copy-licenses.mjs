import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const notices = [
  ['@fontsource-variable/inter', 'LICENSE', 'Inter-LICENSE.txt'],
  ['@fontsource-variable/jetbrains-mono', 'LICENSE', 'JetBrainsMono-LICENSE.txt'],
  ['react', 'LICENSE', 'react-LICENSE.txt'],
  ['react-dom', 'LICENSE', 'react-dom-LICENSE.txt'],
  ['scheduler', 'LICENSE', 'scheduler-LICENSE.txt'],
  ['lucide-react', 'LICENSE', 'lucide-react-LICENSE.txt'],
  ['dompurify', 'LICENSE', 'dompurify-LICENSE.txt'],
  ['dompurify', 'LICENSE-MPL', 'dompurify-LICENSE-MPL.txt'],
  ['fractional-indexing', 'LICENSE', 'fractional-indexing-LICENSE.txt'],
  ['mutative', 'LICENSE', 'mutative-LICENSE.txt'],
];

mkdirSync('dist/licenses', { recursive: true });
for (const [pkg, license, name] of notices) cpSync(join('node_modules', pkg, license), join('dist/licenses', name));
