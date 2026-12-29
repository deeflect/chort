#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { json } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const help = `chort files
chort wait [FILE] [--timeout SEC] [--since ISO] [--any-edit] [--pick] [--screenshot]
chort comments FILE [--status open|resolved|all]
chort tokens FILE [--format json|css|tailwind|shadcn] [--out PATH]
chort screenshot FILE NODE_ID [--format png|webp|jpg] [--scale N] [--state NAME] [--theme NAME] [--out PATH]
chort export FILE NODE_ID [--format png|jpg|webp|pdf|svg] [--scale N] [--state NAME] [--theme NAME] [--out PATH]
chort code init NAME
chort code promote SOURCE.chort [--framework astro|react] [--preview | --expect ID] [--to TARGET.chort-code] [--node ID] [--mode board|element|component|pin] [--board BOARD_ID] [--name NAME]
chort code origin ID [--done|--refresh|--unlink|--diff [--offset N]|--request INDEX[,INDEX] --review TOKEN|--accept-drift FINGERPRINT --note REASON] [--file FILE]
  (no flag prints status; --diff only reads; --request posts the picked changes; --refresh replaces the reference, never source)
chort code to-canvas BOARD_ID [--to TARGET.chort] [--name NAME] [--file FILE]
chort code trust|boards|comments|status|stop|restart [FILE]
  (trust approves React projects; Astro static preview and Project mode are approved in the Chort UI)
chort code link REPO [--file FILE]
chort code capture BOARD|SYSTEM_ID [--state NAME] [--width PX] [--height PX] [--full-page] [--format png|webp] [--steps JSON] [--matrix]
chort code check [BOARD|SYSTEM_ID] [--final] [--state NAME] [--width PX] [--height PX] [--steps JSON]
chort code finish [FILE|BOARD_ID] [--board BOARD_ID] [--file FILE]
chort code impact SOURCE [--baseline|--compare] [--file FILE] [--json]
  (project-relative source, e.g. ui/Button.tsx. Reads scope by default. Save a baseline before editing, then compare.
   Changes are informational. Incomplete comparisons exit 1.)
chort code resolve THREAD [--note TEXT] [--file FILE]
chort xcode sync [PROJECT] [--to FILE.chort] [--page NAME] [--platform ios|macos|both] [--scheme NAME] [--destination TITLE] [--source FILE.swift]... [--scale N] [--prune] [--dry-run]
chort xcode sync --from DIR [--to FILE.chort] [--page NAME] [--scale N] [--prune]
Use --file for a workspace-relative or absolute project path, or run inside a .chort-code folder.
JSON is compact when piped or with --json. CHORT_PORT selects the local daemon (default 4117).
Exit code 6 means chort wait timed out.`;

let jsonOutput = false;
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: 'string' }, width: { type: 'string' }, height: { type: 'string' },
      state: { type: 'string' }, theme: { type: 'string' }, steps: { type: 'string' },
      format: { type: 'string' }, scale: { type: 'string' }, out: { type: 'string' },
      status: { type: 'string' }, timeout: { type: 'string' }, since: { type: 'string' }, note: { type: 'string' },
      preview: { type: 'boolean' }, expect: { type: 'string' }, framework: { type: 'string' }, to: { type: 'string' }, node: { type: 'string', multiple: true }, mode: { type: 'string' },
      board: { type: 'string' }, name: { type: 'string' },
      final: { type: 'boolean' }, offset: { type: 'string' }, 'accept-drift': { type: 'string' }, request: { type: 'string' }, review: { type: 'string' },
      done: { type: 'boolean' }, refresh: { type: 'boolean' }, unlink: { type: 'boolean' }, diff: { type: 'boolean' },
      baseline: { type: 'boolean' }, compare: { type: 'boolean' },
      pick: { type: 'boolean' }, screenshot: { type: 'boolean' }, matrix: { type: 'boolean' },
      'any-edit': { type: 'boolean' }, 'full-page': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      from: { type: 'string' }, page: { type: 'string' }, platform: { type: 'string' }, scheme: { type: 'string' },
      destination: { type: 'string' }, source: { type: 'string', multiple: true }, prune: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
    },
  });
  jsonOutput = Boolean(values.json);
  const [group, arg1, arg2, ...rest] = positionals;
  if (values.help || !group) { console.log(help); }
  else {
    if ((values.preview || values.expect !== undefined) && (group !== 'code' || arg1 !== 'promote')) throw Error('--preview and --expect require code promote');
    if ((values.baseline || values.compare) && (group !== 'code' || arg1 !== 'impact')) throw Error('--baseline and --compare require code impact');
    const port = Number(process.env.CHORT_PORT ?? 4117);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid CHORT_PORT');
    const base = 'http://127.0.0.1:' + port + '/api/';
    const indent = values.json || !process.stdout.isTTY ? undefined : 2;
    const print = (value) => console.log(JSON.stringify(value, null, indent));
    async function post(path, body, raw = false) {
      let response;
      try {
        response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      } catch (error) {
        throw Error(`Chort is not running on 127.0.0.1:${port}. Start Chort and try again.`, { cause: error });
      }
      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Daemon request failed' }));
        throw Error(err.error ?? 'Daemon request failed');
      }
      return raw ? new Uint8Array(await response.arrayBuffer()) : response.json();
    }
    let cachedWorkspace;
    async function workspacePath() {
      if (!cachedWorkspace) {
        const { workspace } = await post('info.get', {});
        cachedWorkspace = await realpath(workspace.path);
      }
      return cachedWorkspace;
    }
    async function normalizeFile(input) {
      if (!input) return input;
      const trimmed = input.replace(/\/+$/, '');
      if (isAbsolute(trimmed) || trimmed.startsWith('./') || trimmed.startsWith('../')) {
        const ws = await workspacePath();
        const full = resolve(trimmed);
        const abs = await realpath(full).catch(async () => join(await realpath(dirname(full)).catch(() => dirname(full)), basename(full)));
        const rel = relative(ws, abs);
        if (!rel || isAbsolute(rel) || rel.split(sep).includes('..')) throw Error(`File "${input}" is outside workspace "${ws}"`);
        return rel.split(sep).join('/');
      }
      return trimmed;
    }
    if (group === 'files') {
      if (arg1) throw Error(help);
      print(await post('files.list', {}));
    } else if (group === 'wait') {
      if (arg2) throw Error(help);
      const timeoutSec = values.timeout === undefined ? 1800 : Number(values.timeout);
      if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) throw Error('Invalid --timeout');
      const file = await normalizeFile(values.file ?? arg1);
      // A single request keeps edit and selection listeners active past fetch's 300 s headers deadline.
      const body = JSON.stringify({ file, timeoutMs: Math.round(timeoutSec * 1000), since: values.since, anyEdit: values['any-edit'], includePick: values.pick, screenshot: values.screenshot });
      const response = await new Promise((resolve, reject) => {
        request(base + 'wait', { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, resolve)
          .on('error', reject).end(body);
      });
      const res = await json(response);
      if (response.statusCode !== 200) throw Error(res.error ?? 'Daemon request failed');
      print(res);
      if (res.timedOut) process.exitCode = 6;
    } else if (group === 'comments') {
      const file = await normalizeFile(values.file ?? arg1);
      if (!file || arg2) throw Error('Usage: chort comments FILE [--status open|resolved|all]');
      print(await post('comments.list', { file, ...(values.status ? { status: values.status } : {}) }));
    } else if (group === 'tokens') {
      const file = await normalizeFile(values.file ?? arg1);
      if (!file || arg2) throw Error('Usage: chort tokens FILE [--format json|css|tailwind|shadcn] [--out PATH]');
      const format = values.format ?? 'json';
      const res = await post('tokens.get', { file, format });
      const output = format === 'json' ? JSON.stringify(res, null, values.out && !values.json ? 2 : indent) + '\n' : res.css + '\n';
      if (values.out) {
        const target = resolve(values.out);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, output, 'utf8');
        print({ path: target, format });
      } else process.stdout.write(output);
    } else if (group === 'screenshot' || group === 'export') {
      const file = await normalizeFile(values.file ?? arg1);
      const nodeId = values.file ? arg1 : arg2;
      if (!file || !nodeId || rest.length) throw Error(`Usage: chort ${group} FILE NODE_ID [--format ...] [--scale N] [--state NAME] [--theme NAME] [--out PATH]`);
      const format = values.format ?? 'png';
      const scale = values.scale === undefined ? 1 : Number(values.scale);
      if (!Number.isFinite(scale) || scale <= 0 || scale > 4) throw Error('Invalid --scale');
      const bytes = await post('export', { file, nodeId, format, scale, ...(values.state ? { state: values.state } : {}), ...(values.theme ? { theme: values.theme } : {}) }, true);
      const target = resolve(values.out ?? `chort-${nodeId}.${format}`);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      print({ path: target, file, nodeId, format, scale, bytes: bytes.byteLength });
    } else if (group === 'code') {
      const command = arg1, arg = arg2;
      if (!['init', 'promote', 'origin', 'to-canvas', 'trust', 'boards', 'link', 'capture', 'check', 'finish', 'impact', 'comments', 'resolve', 'status', 'stop', 'restart'].includes(command) || rest.length) throw Error(help);
      if (command === 'promote') {
        if (values.preview && values.expect !== undefined) throw Error('Use --preview or --expect, not both');
        const sourceFile = await normalizeFile(arg);
        if (!sourceFile) throw Error('Expected source .chort file');
        const targetFile = await normalizeFile(values.to);
        if (!targetFile && (values.mode || values.board)) throw Error('--mode and --board require --to TARGET.chort-code');
        if (targetFile && values.name) throw Error('--name applies only when creating a new Code project (omit --to)');
        const body = {
          sourceFile, ...(values.framework && { framework: values.framework }),
          ...(values.node?.length ? { nodeIds: values.node } : {}),
          ...(targetFile ? { target: { file: targetFile, ...(values.mode ? { mode: values.mode } : {}), ...(values.board ? { targetBoardId: values.board } : {}) } } : {}),
          ...(values.name ? { name: values.name } : {}),
        };
        print(await post(values.preview ? 'code/promote-preview' : 'code/promote', { ...body, expect: values.expect }));
      } else {
        if (command === 'link' && !arg) throw Error('Expected repo path');
        if (command === 'impact') {
          if (!arg || arg.split('/').some(part => !part || part.startsWith('.') || /[\\:]/.test(part))) throw Error('Expected project-relative SOURCE, e.g. ui/Button.tsx');
          if (values.baseline && values.compare) throw Error('Pass only one of --baseline or --compare');
          const invalid = Object.keys(values).find(key => !['file', 'json', 'baseline', 'compare'].includes(key));
          if (invalid) throw Error(`Unexpected --${invalid} for code impact`);
        }
        if ((command === 'origin' || command === 'to-canvas') && !arg) throw Error(`Expected ${command === 'origin' ? 'id' : 'boardId'}`);
        const finishFileArg = command === 'finish' && arg && /\.chort-code\/?$/.test(arg);
        let file = await normalizeFile(values.file ?? (['trust', 'boards', 'comments', 'status', 'stop', 'restart'].includes(command) || finishFileArg ? arg : undefined));
        if (!file && command !== 'init' && (command !== 'boards' || process.cwd().includes('.chort-code'))) {
          const ws = await workspacePath();
          let dir = await realpath(process.cwd());
          while (!basename(dir).endsWith('.chort-code') && dirname(dir) !== dir) dir = dirname(dir);
          const path = relative(ws, dir);
          if (!basename(dir).endsWith('.chort-code') || isAbsolute(path) || path.split(sep).includes('..')) throw Error('Pass --file FILE');
          file = path.split(sep).join('/');
        }
        let finishBoardId = command === 'finish' ? (values.board ?? (!finishFileArg ? arg : undefined)) : undefined;
        if (command === 'finish' && !finishBoardId) {
          const layout = await post('code/boards', { file, compact: true });
          if (Array.isArray(layout) || layout.boards?.length !== 1) throw Error('Pass BOARD_ID or --board BOARD_ID from `chort code boards` for this project.');
          finishBoardId = layout.boards[0].id;
        }
        const originFlags = [values.done && 'clear-seeded', values.refresh && 'refresh', values.unlink && 'unlink', values.diff && 'diff', values.request !== undefined && 'request', values['accept-drift'] !== undefined && 'accept-drift'].filter(Boolean);
        if (command === 'origin' && originFlags.length > 1) throw Error('Pass only one origin action');
        if (command === 'origin' && values.offset !== undefined && (!values.diff || !/^\d+$/.test(values.offset))) throw Error('--offset requires --diff and a nonnegative integer');
        if (command === 'origin' && values.request !== undefined && (!/^\d+(,\d+)*$/.test(values.request) || !values.review)) throw Error('--request needs comma-separated change indexes from --diff and its --review token');
        // Bare `origin ID` used to mark the item ported; it now only reads, and says so below while the item is still Starter code.
        const originAction = originFlags[0] || 'status';
        const targetCanvas = command === 'to-canvas' ? await normalizeFile(values.to) : undefined;
        const body = {
          file,
          ...(command === 'init' && { name: arg?.replace(/\.chort-code$/, '') }),
          ...(command === 'origin' && { id: arg, action: originAction,
            ...(values.offset !== undefined && { offset: Number(values.offset) }),
            ...(values.request !== undefined && { changes: values.request.split(',').map(Number), review: values.review }),
            ...(values['accept-drift'] !== undefined && { accept: { fingerprint: values['accept-drift'], reason: values.note } }),
          }),
          ...(command === 'to-canvas' && { boardId: arg, ...(targetCanvas ? { targetFile: targetCanvas } : {}), ...(values.name ? { name: values.name } : {}) }),
          ...(command === 'resolve' && { id: arg, note: values.note }),
          ...(command === 'link' && { root: resolve(arg ?? '.') }),
          ...(command === 'impact' && { source: arg, baseline: values.baseline }),
          ...(command === 'finish' && { boardId: finishBoardId }),
          ...(['capture', 'check'].includes(command) && {
            boardId: arg, state: values.state,
            ...(command === 'check' && values.final && { final: true }),
            width: values.width && Number(values.width), height: values.height && Number(values.height),
            steps: values.steps && JSON.parse(values.steps), format: values.format,
            ...(command === 'capture' && values['full-page'] ? { fullPage: true } : {}),
            ...(command === 'capture' && values.matrix ? { matrix: true } : {}),
          }),
        };
        const action = command === 'init' ? 'create' : values.baseline || values.compare ? 'compare' : command;
        const result = await post('code/' + action, body);
        if (values.compare) {
          const { baseline, report } = result;
          if (baseline.source !== arg) throw Error(`Saved baseline is for ${baseline.source}, not ${arg}`);
          if (!report?.shots.length || report.shots.length !== baseline.replays) throw Error('Incomplete comparison. Run --compare again.');
          report.shots = report.shots.map(({ before, after, error, ...shot }) => error !== undefined
            ? { ...shot, status: 'uncompared', error: error.slice(0, 500) }
            : { ...shot, status: shot.diffPixels > 0 ? 'changed' : 'unchanged' });
          result.changed = report.shots.filter(s => s.status === 'changed').length;
          result.uncompared = baseline.skipped + report.shots.filter(s => s.status === 'uncompared').length;
          result.ok = result.uncompared === 0;
          if (!result.ok) process.exitCode = 1;
        }
        print(result);
        if ((command === 'check' || command === 'finish') && !result.ok) process.exitCode = 1;
        if (command === 'origin' && originAction === 'status' && result.origin?.seeded) {
          console.error(`Nothing changed: "${arg}" is still Starter code. Run \`chort code origin ${arg} --done\` to mark it ported.`);
          process.exitCode = 1;
        }
      }
    } else if (group === 'xcode') {
      if (arg1 !== 'sync' || rest.length) throw Error('Usage: chort xcode sync [PROJECT | --from DIR] [--to FILE.chort] [--page NAME] [--platform ios|macos|both] [--scheme NAME] [--destination TITLE] [--source FILE.swift] [--scale N] [--prune] [--dry-run]');
      if (values.from && arg2) throw Error('Pass either a PROJECT path or --from DIR, not both');
      if (values.platform && !['ios', 'macos', 'both'].includes(values.platform)) throw Error('--platform must be ios, macos, or both');
      if (values.platform === 'both' && values.destination) throw Error('Use --platform both without --destination');
      const explicitScale = values.scale === undefined ? undefined : Number(values.scale);
      if (explicitScale !== undefined && (!Number.isFinite(explicitScale) || explicitScale <= 0 || explicitScale > 4)) throw Error('Invalid --scale');
      const IMAGE_MIMES = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
      const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
      const MAX_STDERR_CHARS = 16_384;
      const resolveRpcTimeoutMs = () => {
        if (values.timeout !== undefined) {
          const sec = Number(values.timeout);
          if (!Number.isFinite(sec) || sec <= 0) throw Error('Invalid --timeout');
          return Math.max(1, Math.round(sec * 1000));
        }
        if (process.env.CHORT_XCODE_TIMEOUT_MS !== undefined) {
          const ms = Number(process.env.CHORT_XCODE_TIMEOUT_MS);
          if (!Number.isFinite(ms) || ms <= 0) throw Error('Invalid CHORT_XCODE_TIMEOUT_MS');
          return Math.max(1, Math.round(ms));
        }
        if (process.env.CHORT_XCODE_TIMEOUT !== undefined) {
          const sec = Number(process.env.CHORT_XCODE_TIMEOUT);
          if (!Number.isFinite(sec) || sec <= 0) throw Error('Invalid CHORT_XCODE_TIMEOUT');
          return Math.max(1, Math.round(sec * 1000));
        }
        return 30_000;
      };
      const rpcTimeoutMs = resolveRpcTimeoutMs();
      const detectImageMime = (bytes) => {
        if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
          && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
        if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
          && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
        if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
        return null;
      };
      const readDims = (bytes) => {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
          && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52) {
          const width = view.getUint32(16, false), height = view.getUint32(20, false);
          return width > 0 && height > 0 ? { width, height } : null;
        }
        if (bytes.length >= 30 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
          && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
          const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
          if (chunk === 'VP8X') return { width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) };
          if (chunk === 'VP8L' && bytes[20] === 0x2f) { const bits = view.getUint32(21, true); return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }; }
          if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
        }
        if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
          let offset = 2;
          while (offset + 9 <= bytes.length) {
            while (offset < bytes.length && bytes[offset] === 0xff) offset++;
            if (offset >= bytes.length) break;
            const marker = bytes[offset++];
            if (marker === 0xd9 || marker === 0xda) break;
            if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
            if (offset + 2 > bytes.length) break;
            const len = view.getUint16(offset, false);
            if (len < 2 || offset + len > bytes.length) break;
            if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
              if (offset + 7 > bytes.length) break;
              return { height: view.getUint16(offset + 3, false), width: view.getUint16(offset + 5, false) };
            }
            offset += len;
          }
        }
        return null;
      };
      const inferScale = (deviceName) => {
        if (explicitScale !== undefined) return explicitScale;
        if (!deviceName) return 2;
        if (/\b(?:Mac|iPad|iPhone SE|iPhone XR|iPhone 11(?!\s*Pro))\b/i.test(deviceName)) return 2;
        if (/\biPhone\b/i.test(deviceName)) return 3;
        return 2;
      };
      const ensureTargetFile = async (fallbackName) => {
        const rawTarget = values.to ?? values.file ?? `${fallbackName}.chort`;
        const target = await normalizeFile(rawTarget);
        const wanted = target.endsWith('.chort') ? target : `${target}.chort`;
        const list = await post('files.list', {});
        const found = list.find(item => item.file === wanted || item.file.toLowerCase() === wanted.toLowerCase());
        if (found) return found.file;
        const created = await post('files.create', { name: wanted.replace(/\.chort$/, '') });
        return created.file;
      };
      const uploadAsset = async (file, bytes, mime) => {
        const url = `http://127.0.0.1:${port}/files/${encodeURIComponent(file)}/assets`;
        const response = await fetch(url, { method: 'POST', headers: { 'content-type': mime }, body: bytes });
        if (!response.ok) {
          const err = await response.json().catch(() => ({ error: 'Asset upload failed' }));
          throw Error(err.error ?? 'Asset upload failed');
        }
        return response.json();
      };
      const countPreviews = (source) => {
        // Strip block and line comments without disturbing #Preview("Title") string literals.
        const clean = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
        const matches = [...clean.matchAll(/(?:^|\n)\s*#Preview\b|\bstruct\s+\w+\s*:\s*[^{]*\bPreviewProvider\b/g)];
        return Math.max(1, matches.length);
      };
      if (values.from) {
        const dir = resolve(values.from);
        const walkImages = async (current) => {
          const entries = await readdir(current, { withFileTypes: true });
          const out = [];
          for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (entry.name.startsWith('.')) continue;
            const full = join(current, entry.name);
            if (entry.isDirectory()) out.push(...await walkImages(full));
            else if (Object.hasOwn(IMAGE_MIMES, extname(entry.name).toLowerCase())) out.push(full);
          }
          return out;
        };
        const images = await walkImages(dir);
        if (!images.length) throw Error(`No PNG, WebP, or JPEG images found in ${dir}`);
        const staged = [];
        const seenKeys = new Map();
        for (const full of images) {
          const ext = extname(full).toLowerCase();
          const rel = relative(dir, full).split(sep).join('/');
          const info = await lstat(full);
          if (!info.isFile()) throw Error(`Unsupported non-regular file in export directory: ${rel}`);
          if (info.size <= 0 || info.size > MAX_IMAGE_BYTES) throw Error(`Image "${rel}" must be between 1 B and 10 MB`);
          const stem = rel.slice(0, -ext.length);
          const sidecar = await readFile(full.slice(0, -ext.length) + '.json', 'utf8').then(t => JSON.parse(t)).catch(() => null);
          const group = typeof sidecar?.group === 'string' && sidecar.group ? sidecar.group : undefined;
          const display = typeof sidecar?.display_name === 'string' && sidecar.display_name ? sidecar.display_name : undefined;
          const line = typeof sidecar?.context?.preview?.line === 'number' ? sidecar.context.preview.line : undefined;
          const device = typeof sidecar?.context?.simulator?.device_name === 'string' ? sidecar.context.simulator.device_name : undefined;
          const scheme = typeof sidecar?.context?.preview?.preferred_color_scheme === 'string' ? sidecar.context.preview.preferred_color_scheme : undefined;
          const fileBase = group ? basename(group).replace(/\.swift$/i, '') : basename(stem);
          const rawName = (display && display !== fileBase ? `${fileBase} · ${display}` : (display ?? fileBase)).trim();
          const key = (group ? `${group}::${display ?? stem}` : stem).trim();
          if (!key || key.length > 300 || /[\r\n\]]/.test(key)) throw Error(`Invalid screen key "${key}" for ${rel}`);
          if (!rawName || rawName.length > 200) throw Error(`Invalid screen name for ${rel}`);
          if (seenKeys.has(key)) throw Error(`Duplicate screen key: ${key} (${seenKeys.get(key)} and ${rel})`);
          seenKeys.set(key, rel);
          const bytes = await readFile(full);
          const mime = detectImageMime(bytes);
          if (!mime || bytes.byteLength <= 0 || bytes.byteLength > MAX_IMAGE_BYTES) throw Error(`Invalid or unsupported image file: ${rel}`);
          const dims = readDims(bytes);
          const noteLines = [];
          if (group) noteLines.push(`Source: ${group}${line ? `:${line}` : ''}`);
          const detail = [device, scheme].filter(Boolean).join(', ');
          if (display || detail) noteLines.push(`Preview: ${display ?? fileBase}${detail ? ` (${detail})` : ''}`);
          staged.push({ full, rel, ext, key, name: rawName, device, bytes, mime, dims, note: noteLines.length ? noteLines.join('\n') : undefined });
        }
        const targetFile = await ensureTargetFile(basename(dir) || 'Screens');
        const screens = [];
        for (const item of staged) {
          const scale = inferScale(item.device);
          const width = item.dims ? Math.max(1, Math.round(item.dims.width / scale)) : 390;
          const height = item.dims ? Math.max(1, Math.round(item.dims.height / scale)) : 844;
          const uploaded = await uploadAsset(targetFile, item.bytes, item.mime);
          screens.push({ key: item.key, name: item.name, src: uploaded.url, width, height, ...(item.note ? { note: item.note } : {}) });
        }
        print(await post('screens.sync', { file: targetFile, ...(values.page ? { page: values.page } : {}), ...(values.prune ? { prune: true } : {}), screens }));
      } else {
        const resolveXcodeProject = async (input) => {
          const candidate = resolve(input ?? process.cwd());
          const info = await stat(candidate).catch(() => null);
          if (!info) throw Error(`Xcode project not found: ${candidate}`);
          if (/\.(?:xcworkspace|xcodeproj)$/i.test(candidate)) return candidate;
          if (!info.isDirectory()) throw Error(`Expected an .xcworkspace, .xcodeproj, or folder: ${candidate}`);
          const entries = await readdir(candidate);
          const ws = entries.find(e => e.endsWith('.xcworkspace'));
          if (ws) return join(candidate, ws);
          const proj = entries.find(e => e.endsWith('.xcodeproj'));
          if (proj) return join(candidate, proj);
          throw Error(`No .xcworkspace or .xcodeproj found in ${candidate}. Pass a project path or use --from DIR.`);
        };
        const projectPath = await resolveXcodeProject(arg2);
        const projectName = basename(projectPath).replace(/\.(?:xcworkspace|xcodeproj)$/i, '');
        const bridgeCmd = process.env.CHORT_XCODE_BRIDGE;
        const child = bridgeCmd
          ? spawn(process.execPath, [bridgeCmd], { stdio: ['pipe', 'pipe', 'pipe'] })
          : spawn('xcrun', ['mcpbridge'], { stdio: ['pipe', 'pipe', 'pipe'] });
        let nextId = 1, stdoutBuf = '', stderrText = '', exitError = null, bridgeTimedOut = false;
        const pending = new Map();
        child.stdin.on('error', () => {});
        child.stderr.on('data', chunk => {
          stderrText += chunk.toString();
          if (stderrText.length > MAX_STDERR_CHARS) stderrText = stderrText.slice(-MAX_STDERR_CHARS);
        });
        child.stdout.on('data', chunk => {
          stdoutBuf += chunk.toString();
          const lines = stdoutBuf.split('\n');
          stdoutBuf = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            let msg;
            try { msg = JSON.parse(line); } catch { continue; }
            if (msg.id !== undefined && pending.has(msg.id)) {
              const { resolve: ok, reject: fail } = pending.get(msg.id);
              pending.delete(msg.id);
              if (msg.error) fail(Error(msg.error.message ?? JSON.stringify(msg.error)));
              else ok(msg.result);
            }
          }
        });
        child.on('error', (err) => {
          exitError ??= err;
          for (const { reject } of pending.values()) reject(exitError);
          pending.clear();
        });
        child.on('exit', (code, sig) => {
          exitError ??= Error(`Xcode MCP bridge exited (${code ?? sig ?? 'signal'})${stderrText.trim() ? `: ${stderrText.trim()}` : ''}`);
          for (const { reject } of pending.values()) reject(exitError);
          pending.clear();
        });
        const rpc = (method, params, timeoutMs = rpcTimeoutMs) => new Promise((ok, fail) => {
          if (exitError) { fail(exitError); return; }
          if (child.stdin.destroyed || !child.stdin.writable) {
            fail(Error(`Xcode MCP bridge stdin closed${stderrText.trim() ? `: ${stderrText.trim()}` : ''}`));
            return;
          }
          const id = nextId++;
          const timer = setTimeout(() => {
            if (!pending.delete(id)) return;
            bridgeTimedOut = true;
            fail(Error(`Xcode MCP bridge timed out after ${timeoutMs}ms (${method})`));
          }, timeoutMs);
          timer.unref?.();
          pending.set(id, {
            resolve: (val) => { clearTimeout(timer); ok(val); },
            reject: (err) => { clearTimeout(timer); fail(err); },
          });
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', (err) => {
            if (err && exitError && pending.has(id)) {
              const entry = pending.get(id);
              pending.delete(id);
              entry.reject(exitError);
            }
          });
        });
        const callXcode = async (name, args, timeoutMs) => {
          const res = await rpc('tools/call', { name, arguments: args }, timeoutMs);
          const text = res?.content?.find?.(c => c.type === 'text')?.text;
          if (res?.isError) throw Error(text || `Xcode tool ${name} failed`);
          if (res?.structuredContent && typeof res.structuredContent === 'object') return res.structuredContent;
          if (text) { try { return JSON.parse(text); } catch { return { message: text }; } }
          return res ?? {};
        };
        let workspaceId;
        try {
          await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'chort-cli', version: '1.0' } });
          if (!exitError && !child.stdin.destroyed && child.stdin.writable) {
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          }
          const opened = await callXcode('XcodeOpenWorkspace', { path: projectPath });
          workspaceId = opened.workspaceIdentifier;
          if (!workspaceId) throw Error('Xcode did not return a workspaceIdentifier');
          if (values.scheme) await callXcode('XcodeSwitchScheme', { workspaceIdentifier: workspaceId, schemeName: values.scheme });
          const grep = await callXcode('XcodeGrep', { workspaceIdentifier: workspaceId, pattern: '#Preview|PreviewProvider', type: 'swift', outputMode: 'filesWithMatches' });
          let previewFiles = (Array.isArray(grep.results) ? grep.results : []).filter(p => typeof p === 'string' && /\.swift$/i.test(p));
          if (values.source?.length) {
            const wanted = values.source.map(s => s.replace(/^\.?\//, ''));
            previewFiles = previewFiles.filter(p => wanted.some(w => p === w || p.endsWith('/' + w) || basename(p) === w));
          } else {
            previewFiles = previewFiles.filter(p => !/(?:^|\/)(?:Tests|UITests|.*Tests)\//.test(p));
          }
          previewFiles.sort();
          const discovered = [];
          for (const filePath of previewFiles) {
            const readRes = await callXcode('XcodeRead', { workspaceIdentifier: workspaceId, filePath }).catch(() => null);
            const raw = typeof readRes?.content === 'string' ? readRes.content.replace(/^\s*\d+(?:\t|→)/gm, '') : '';
            const count = raw ? countPreviews(raw) : 1;
            discovered.push({ filePath, count });
          }
          if (values['dry-run']) {
            print({ project: projectPath, workspaceId, activeScheme: opened.activeScheme, activeRunDestination: opened.activeRunDestination, files: discovered });
          } else {
            if (!discovered.length) throw Error(`No SwiftUI #Preview or PreviewProvider files found in ${projectName}`);
            const targetFile = await ensureTargetFile(projectName);
            const runs = [];
            if (values.destination) {
              runs.push({ label: values.page, destination: values.destination });
            } else if (values.platform) {
              const destInfo = await callXcode('XcodeListRunDestinations', { workspaceIdentifier: workspaceId });
              const eligible = (destInfo.destinations ?? []).filter(d => d.isEligible && !d.isGenericDevice);
              const pickPlatform = (kind) => {
                if (kind === 'macos') {
                  return eligible.find(d => d.platformIdentifier === 'com.apple.platform.macosx' && d.isActive)
                    ?? eligible.find(d => d.platformIdentifier === 'com.apple.platform.macosx');
                }
                const ios = eligible.filter(d => d.platformIdentifier === 'com.apple.platform.iphonesimulator');
                return ios.find(d => d.isActive) ?? ios.find(d => /iPhone/i.test(d.displayTitle)) ?? ios[0];
              };
              const platforms = values.platform === 'both' ? ['ios', 'macos'] : [values.platform];
              for (const kind of platforms) {
                const match = pickPlatform(kind);
                if (!match) throw Error(`No eligible ${kind} run destination found for ${projectName}`);
                runs.push({ label: values.page && platforms.length === 1 ? values.page : (kind === 'ios' ? 'iOS' : 'macOS'), destination: match.displayTitle });
              }
            } else {
              runs.push({ label: values.page, destination: undefined });
            }
            const pageResults = [];
            for (const run of runs) {
              if (run.destination) {
                await callXcode('XcodeSwitchRunDestination', { workspaceIdentifier: workspaceId, displayTitle: run.destination });
              }
              const screens = [];
              const errors = [];
              for (const item of discovered) {
                for (let idx = 0; idx < item.count; idx++) {
                  let rendered;
                  try {
                    rendered = await callXcode('RenderPreview', { workspaceIdentifier: workspaceId, sourceFilePath: item.filePath, previewDefinitionIndexInFile: idx });
                  } catch (error) {
                    if (bridgeTimedOut || exitError) throw error;
                    errors.push({ file: item.filePath, index: idx, error: error.message });
                    continue;
                  }
                  if (typeof rendered.previewSnapshotPath !== 'string' || !rendered.previewSnapshotPath.trim()) {
                    const msg = rendered.errors?.map(e => e.message).join('; ') || 'No preview snapshot returned';
                    errors.push({ file: item.filePath, index: idx, error: msg });
                    continue;
                  }
                  let bytes, mime, dims;
                  try {
                    const snapPath = rendered.previewSnapshotPath;
                    const snapInfo = await lstat(snapPath);
                    if (!snapInfo.isFile()) throw Error('Preview snapshot is not a regular file');
                    if (snapInfo.size <= 0 || snapInfo.size > MAX_IMAGE_BYTES) throw Error(`Preview snapshot size (${snapInfo.size} B) is outside allowed 1 B..10 MB range`);
                    bytes = await readFile(snapPath);
                    if (bytes.byteLength <= 0 || bytes.byteLength > MAX_IMAGE_BYTES) throw Error('Preview snapshot size out of range');
                    mime = detectImageMime(bytes);
                    dims = mime ? readDims(bytes) : null;
                    if (!mime || !dims) throw Error('Preview snapshot is not a valid PNG, WebP, or JPEG image');
                  } catch (error) {
                    errors.push({ file: item.filePath, index: idx, error: error.message });
                    continue;
                  }
                  const deviceName = rendered.renderedDestination?.deviceModelName;
                  const platformName = rendered.renderedDestination?.platformName;
                  const scale = inferScale(deviceName);
                  const width = Math.max(1, Math.round(dims.width / scale));
                  const height = Math.max(1, Math.round(dims.height / scale));
                  const uploaded = await uploadAsset(targetFile, bytes, mime);
                  const fileBase = basename(item.filePath).replace(/\.swift$/i, '');
                  const display = rendered.displayName || (item.count > 1 ? `#${idx + 1}` : fileBase);
                  const name = display === fileBase ? fileBase : `${fileBase} · ${display}`;
                  const lineSuffix = typeof rendered.sourceLineNumber === 'number' ? `:${rendered.sourceLineNumber}` : '';
                  const destSuffix = [deviceName, platformName].filter(Boolean).join(' · ');
                  const note = `Source: ${item.filePath}${lineSuffix}\nPreview: ${display}${destSuffix ? ` (${destSuffix})` : ''}`;
                  screens.push({ key: `${item.filePath}#${idx}`, name, src: uploaded.url, width, height, note });
                }
              }
              if (!screens.length && errors.length) {
                throw Error(`All Xcode previews failed: ${errors.map(e => `${e.file}#${e.index}: ${e.error}`).join('; ')}`);
              }
              const synced = await post('screens.sync', {
                file: targetFile,
                ...(run.label ? { page: run.label } : {}),
                ...(values.prune && !values.source?.length ? { prune: true } : {}),
                screens,
              });
              pageResults.push({ ...synced, ...(run.destination ? { destination: run.destination } : {}), ...(errors.length ? { errors } : {}) });
            }
            print(pageResults.length === 1 ? pageResults[0] : { file: targetFile, pages: pageResults });
          }
        } finally {
          if (workspaceId && !bridgeTimedOut && !exitError && child.exitCode === null) {
            await callXcode('XcodeCloseWorkspace', { workspaceIdentifier: workspaceId }, Math.min(rpcTimeoutMs, 3_000)).catch(err => {
              if (!jsonOutput) console.error(`Warning: XcodeCloseWorkspace failed: ${err instanceof Error ? err.message : String(err)}`);
            });
          }
          child.kill();
        }
      }
    } else {
      throw Error(help);
    }
  }
} catch (error) {
  console.error(jsonOutput ? JSON.stringify({ ok: false, error: error.message }) : error.message);
  process.exitCode = 1;
}
