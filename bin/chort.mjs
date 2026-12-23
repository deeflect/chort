#!/usr/bin/env node
import { request } from 'node:http';
import { json } from 'node:stream/consumers';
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
    } else {
      throw Error(help);
    }
  }
} catch (error) {
  console.error(jsonOutput ? JSON.stringify({ ok: false, error: error.message }) : error.message);
  process.exitCode = 1;
}
