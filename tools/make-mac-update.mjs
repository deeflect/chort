// Stage a Squirrel.Mac ZIP and static feed from the signed, notarized release app.
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';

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
  url: `https://github.com/deeflect/chort/releases/download/v${version}/${zipName}`,
  sha256: hash.digest('hex'),
  size: statSync(zipPath).size,
};
const feed = { currentRelease: version, releases: [{ version, updateTo }] };
writeFileSync(join(output, 'mac-arm64.json'), `${JSON.stringify(feed, null, 2)}\n`);
console.log(`Staged ${zipPath} and ${join(output, 'mac-arm64.json')}`);
