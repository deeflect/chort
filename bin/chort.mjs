#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const help = `chort files
chort wait [FILE] [--timeout SEC] [--since ISO] [--any-edit] [--pick] [--screenshot]
chort comments FILE [--status open|resolved|all]
chort tokens FILE [--format json|css|tailwind|shadcn] [--out PATH]
chort screenshot FILE NODE_ID [--format png|webp|jpg] [--scale N] [--state NAME] [--theme NAME] [--out PATH]
chort export FILE NODE_ID [--format png|jpg|webp|pdf|svg] [--scale N] [--state NAME] [--theme NAME] [--out PATH]
chort code init NAME
chort code promote SOURCE.chort [--to TARGET.chort-code] [--node ID] [--mode board|element|component|pin] [--board BOARD_ID] [--name NAME]
chort code origin ID [--done|--refresh|--unlink|--diff] [--file FILE]
chort code to-canvas BOARD_ID [--to TARGET.chort] [--name NAME] [--file FILE]
chort code trust|boards|comments|status|stop|restart [FILE]
chort code link REPO [--file FILE]
chort code capture BOARD|SYSTEM_ID [--state NAME] [--width PX] [--height PX] [--full-page] [--format png|webp] [--steps JSON] [--matrix]
chort code check [BOARD|SYSTEM_ID] [--state NAME] [--width PX] [--height PX] [--steps JSON]
chort code resolve THREAD [--note TEXT] [--file FILE]
Use --file for a workspace-relative or absolute project path, or run inside a .chort-code folder.
--json prints compact JSON. CHORT_PORT selects the local daemon (default 4117).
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
      to: { type: 'string' }, node: { type: 'string', multiple: true }, mode: { type: 'string' },
      board: { type: 'string' }, name: { type: 'string' },
      done: { type: 'boolean' }, refresh: { type: 'boolean' }, unlink: { type: 'boolean' }, diff: { type: 'boolean' },
      pick: { type: 'boolean' }, screenshot: { type: 'boolean' }, matrix: { type: 'boolean' },
      'any-edit': { type: 'boolean' }, 'full-page': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  jsonOutput = Boolean(values.json);
  const [group, arg1, arg2, ...rest] = positionals;
  if (values.help || !group) { console.log(help); }
  else {
    const port = Number(process.env.CHORT_PORT ?? 4117);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid CHORT_PORT');
    const base = 'http://127.0.0.1:' + port + '/api/';
    const print = (value) => console.log(JSON.stringify(value, null, values.json ? undefined : 2));
    async function post(path, body, raw = false) {
      const response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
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
      const res = await post('wait', { ...(file ? { file } : {}), timeoutMs: Math.round(timeoutSec * 1000), ...(values.since ? { since: values.since } : {}), ...(values['any-edit'] ? { anyEdit: true } : {}), ...(values.pick ? { includePick: true } : {}), ...(values.screenshot ? { screenshot: true } : {}) });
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
      const output = format === 'json' ? JSON.stringify(res, null, values.json ? undefined : 2) + '\n' : res.css + '\n';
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
      if (!['init', 'promote', 'origin', 'to-canvas', 'trust', 'boards', 'link', 'capture', 'check', 'comments', 'resolve', 'status', 'stop', 'restart'].includes(command) || rest.length) throw Error(help);
      if (command === 'promote') {
        const sourceFile = await normalizeFile(arg);
        if (!sourceFile) throw Error('Expected source .chort file');
        const targetFile = await normalizeFile(values.to);
        if (!targetFile && (values.mode || values.board)) throw Error('--mode and --board require --to TARGET.chort-code');
        if (targetFile && values.name) throw Error('--name applies only when creating a new Code project (omit --to)');
        const body = {
          sourceFile,
          ...(values.node?.length ? { nodeIds: values.node } : {}),
          ...(targetFile ? { target: { file: targetFile, ...(values.mode ? { mode: values.mode } : {}), ...(values.board ? { targetBoardId: values.board } : {}) } } : {}),
          ...(values.name ? { name: values.name } : {}),
        };
        print(await post('code/promote', body));
      } else {
        if (command === 'link' && !arg) throw Error('Expected repo path');
        if ((command === 'origin' || command === 'to-canvas') && !arg) throw Error(`Expected ${command === 'origin' ? 'id' : 'boardId'}`);
        let file = await normalizeFile(values.file ?? (['trust', 'boards', 'comments', 'status', 'stop', 'restart'].includes(command) ? arg : undefined));
        if (!file && command !== 'init' && (command !== 'boards' || process.cwd().includes('.chort-code'))) {
          const ws = await workspacePath();
          let dir = await realpath(process.cwd());
          while (!basename(dir).endsWith('.chort-code') && dirname(dir) !== dir) dir = dirname(dir);
          const path = relative(ws, dir);
          if (!basename(dir).endsWith('.chort-code') || isAbsolute(path) || path.split(sep).includes('..')) throw Error('Pass --file FILE');
          file = path.split(sep).join('/');
        }
        const originFlags = [values.done && 'clear-seeded', values.refresh && 'refresh', values.unlink && 'unlink', values.diff && 'diff'].filter(Boolean);
        if (command === 'origin' && originFlags.length > 1) throw Error('Pass only one of --done, --refresh, --unlink, or --diff');
        const originAction = originFlags[0] || 'clear-seeded';
        const targetCanvas = command === 'to-canvas' ? await normalizeFile(values.to) : undefined;
        const body = {
          file,
          ...(command === 'init' && { name: arg?.replace(/\.chort-code$/, '') }),
          ...(command === 'origin' && { id: arg, action: originAction }),
          ...(command === 'to-canvas' && { boardId: arg, ...(targetCanvas ? { targetFile: targetCanvas } : {}), ...(values.name ? { name: values.name } : {}) }),
          ...(command === 'resolve' && { id: arg, note: values.note }),
          ...(command === 'link' && { root: resolve(arg ?? '.') }),
          ...(['capture', 'check'].includes(command) && {
            boardId: arg, state: values.state,
            width: values.width && Number(values.width), height: values.height && Number(values.height),
            steps: values.steps && JSON.parse(values.steps), format: values.format,
            ...(command === 'capture' && values['full-page'] ? { fullPage: true } : {}),
            ...(command === 'capture' && values.matrix ? { matrix: true } : {}),
          }),
        };
        const result = await post('code/' + (command === 'init' ? 'create' : command), body);
        print(result);
        if (command === 'check' && !result.ok) process.exitCode = 1;
      }
    } else {
      throw Error(help);
    }
  }
} catch (error) {
  console.error(jsonOutput ? JSON.stringify({ ok: false, error: error.message }) : error.message);
  process.exitCode = 1;
}
