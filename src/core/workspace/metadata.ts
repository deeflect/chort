import { lstatSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DOCUMENT_SUFFIX, LEGACY_DOCUMENT_SUFFIX } from '../../shared/document-path.ts';

const marker = '*\n';
const entryAt = (path: string) => lstatSync(path, { throwIfNoEntry: false });

async function metadataKind(dir: string) {
  const entry = entryAt(dir);
  if (!entry) return 'missing';
  if (!entry.isDirectory()) return 'blocked';
  const state = entryAt(join(dir, 'state.json'));
  const fonts = entryAt(join(dir, 'fonts'));
  const ignore = entryAt(join(dir, '.gitignore'));
  if (state && !state.isFile() || fonts && !fonts.isDirectory() || ignore && !ignore.isFile()) return 'blocked';
  const hasMarker = ignore && await readFile(join(dir, '.gitignore'), 'utf8') === marker;
  let hasState = false;
  if (state) {
    try {
      const raw = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
      hasState = !!raw?.opened && !!raw?.agents;
    } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    if (!hasState) return 'blocked';
  }
  const fontFiles = fonts ? await readdir(join(dir, 'fonts'), { withFileTypes: true }) : [];
  const fontCacheFile = (entry: typeof fontFiles[number]) => entry.isFile() && /^(?:[a-z0-9-]+\.(?:woff2|json)|\.[\da-f-]+\.tmp)$/.test(entry.name);
  if (!hasState && !hasMarker && !fontFiles.some(fontCacheFile)) return 'blocked';
  const entries = await readdir(dir, { withFileTypes: true });
  if (entries.some(entry => entry.name !== 'state.json' && entry.name !== 'fonts' && !(entry.name === '.gitignore' && hasMarker) &&
    !(entry.isFile() && /^state-[\da-f-]+\.tmp$/.test(entry.name))) || fontFiles.some(entry => !fontCacheFile(entry))) return 'mixed';
  return 'owned';
}

export const workspaceMetadataDir = (root: string) => join(root, DOCUMENT_SUFFIX);

export async function upgradeWorkspaceMetadata(root: string) {
  const legacy = join(root, LEGACY_DOCUMENT_SUFFIX);
  const current = workspaceMetadataDir(root);
  const [legacyKind, currentKind] = await Promise.all([metadataKind(legacy), metadataKind(current)]);
  if (legacyKind === 'owned' && currentKind === 'missing') {
    await rename(legacy, current);
    return current;
  }
  if (legacyKind === 'owned' || legacyKind === 'mixed') {
    console.warn(`chort kept workspace metadata at ${legacy} because the directory contains extra files or ${current} is occupied`);
    return legacy;
  }
  if (legacyKind === 'blocked') console.warn(`chort left ${legacy} in place because it is unsafe or contains no chort metadata`);
  if (currentKind === 'owned' || currentKind === 'mixed') return current;
  const claim = async (dir: string) => {
    await mkdir(dir);
    await writeFile(join(dir, '.gitignore'), marker, { flag: 'wx' });
    return dir;
  };
  for (let i = 1; ; i++) {
    const fallback = join(root, i === 1 ? '.chort-state' : `.chort-state-${i}`);
    const kind = await metadataKind(fallback);
    if (kind === 'owned' || kind === 'mixed') return fallback;
    if (kind === 'missing') {
      if (currentKind === 'missing') return claim(current);
      console.warn(`chort is using ${fallback} for metadata because ${current} is occupied`);
      return claim(fallback);
    }
  }
}
