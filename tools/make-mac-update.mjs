// Stage a Squirrel.Mac ZIP and static feed from the signed, notarized release app.
import { MAX_PICTURE_BYTES, release, releaseNotes } from '../electron/updates.mjs';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The picture on the update card, read by electron/updates.mjs from the release's assets. A picture left from another release is removed.
export function stageUpdatePicture(picture, output) {
  const target = join(output, 'update.jpg');
  rmSync(target, { force: true });
  if (!existsSync(picture)) return false;
  const bytes = readFileSync(picture);
  if (bytes.length > MAX_PICTURE_BYTES) throw Error(`${picture} is over ${MAX_PICTURE_BYTES} bytes, so the app would not show it`);
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) throw Error(`${picture} is not a JPEG`);
  writeFileSync(target, bytes);
  return true;
}

async function main() {
  const [appArg, outputArg] = process.argv.slice(2);
  if (!appArg || !outputArg) throw Error('Usage: node tools/make-mac-update.mjs <notarized-chort.app> <output-dir>');
  const appPath = resolve(appArg);
  const output = resolve(outputArg);
  if (basename(appPath) !== 'chort.app' || !statSync(appPath).isDirectory()) throw Error('Expected a chort.app directory');
  const plist = join(appPath, 'Contents', 'Info.plist');
  const field = name => execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${name}`, plist], { encoding: 'utf8' }).trim();
  if (field('CFBundleIdentifier') !== 'design.chort.app') throw Error('Unexpected app bundle identifier');
  const version = field('CFBundleShortVersionString');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error(`Unexpected app version: ${version}`);
  if (version !== release.version) throw Error('Release notes do not match the packaged version');
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
  execFileSync('xcrun', ['stapler', 'validate', appPath], { stdio: 'inherit' });

  mkdirSync(output, { recursive: true });
  const zipName = `chort-${version}-mac-arm64.zip`;
  const zipPath = join(output, zipName);
  if (existsSync(zipPath)) throw Error(`Refusing to replace ${zipPath}`);
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, zipPath], { stdio: 'inherit' });

  const hash = createHash('sha256');
  for await (const chunk of createReadStream(zipPath)) hash.update(chunk);
  const updateTo = {
    version,
    pub_date: new Date().toISOString(),
    name: version,
    notes: releaseNotes,
    url: `https://github.com/deeflect/chort/releases/download/v${version}/${zipName}`,
    sha256: hash.digest('hex'),
    size: statSync(zipPath).size,
  };
  const feed = { currentRelease: version, releases: [{ version, updateTo }] };
  writeFileSync(join(output, 'mac-arm64.json'), `${JSON.stringify(feed, null, 2)}\n`);
  if (!stageUpdatePicture(fileURLToPath(new URL(`../src/shared/release-art/${version}.jpg`, import.meta.url)), output)) {
    console.warn(`No src/shared/release-art/${version}.jpg: the update card will show text only`);
  }
  console.log(`Staged ${zipPath} and ${join(output, 'mac-arm64.json')}`);
}

if (import.meta.main) await main();
