import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, readFileSync, utimesSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { acquireWorkspaceLock } from '../electron/lock.mjs';

const lockChild = `
import { createInterface } from 'node:readline';
const { claimWorkspaceLock } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../src/core/main.ts')).href)});
let release;
console.log('ready');
for await (const line of createInterface({ input: process.stdin })) {
  if (line === 'go') {
    try { release = claimWorkspaceLock(process.argv[1]); console.log('acquired'); }
    catch (error) { console.log(/already using/.test(error.message) ? 'held' : 'error ' + error.message); }
  }
  if (line === 'release') { release?.(); release = undefined; console.log('released'); }
  if (line === 'exit') process.exit(0);
}
`;

function launchLockChild(workspace: string) {
  const proc = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', lockChild, workspace], {
    env: { ...process.env, VITEST: '' },
  });
  const lines: string[] = [];
  const waiters: (() => void)[] = [];
  let buffer = '';
  proc.stdout.on('data', chunk => {
    buffer += chunk;
    const parts = buffer.split('\n');
    buffer = parts.pop()!;
    lines.push(...parts);
    waiters.splice(0).forEach(fn => fn());
  });
  const next = () => new Promise<string>(resolve => {
    const take = () => (lines.length ? resolve(lines.shift()!) : waiters.push(take));
    take();
  });
  return { proc, next, send: (line: string) => proc.stdin.write(`${line}\n`) };
}

const exited = (proc: ChildProcessWithoutNullStreams) =>
  new Promise(resolve => (proc.exitCode !== null ? resolve(proc.exitCode) : proc.once('exit', resolve)));

describe('electron/lock.mjs stale .claim recovery and exhaustion', () => {
  it('recovers a stale .claim under multi-process contention without dual ownership or leftover files', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-stale-claim-'));
    const procs = [launchLockChild(workspace), launchLockChild(workspace), launchLockChild(workspace)];
    try {
      expect(await Promise.all(procs.map(p => p.next()))).toEqual(['ready', 'ready', 'ready']);
      for (let round = 0; round < 5; round++) {
        const gate = join(workspace, '.chort-open.claim');
        mkdirSync(gate, { recursive: true });
        const staleAt = new Date(Date.now() - 10_000);
        utimesSync(gate, staleAt, staleAt);
        procs.forEach(p => p.send('go'));
        const answers = await Promise.all(procs.map(p => p.next()));
        expect([...answers].sort()).toEqual(['acquired', 'held', 'held']);
        const owner = procs[answers.indexOf('acquired')];
        owner.send('release');
        expect(await owner.next()).toBe('released');
      }
      expect((await readdir(workspace)).filter(name => name.startsWith('.chort-open'))).toEqual([]);
    } finally {
      for (const p of procs) {
        if (p.proc.exitCode === null) {
          p.send('exit');
          await exited(p.proc);
        }
      }
      await rm(workspace, { recursive: true, force: true });
    }
  }, 30_000);

  it('never falls through unlocked when the gate cannot be claimed across all retries', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-claim-exhaust-'));
    const lock = join(workspace, '.chort-open');
    const gate = `${lock}.claim`;
    try {
      mkdirSync(gate);
      // Future mtime keeps the gate fresh for all 600 attempts so acquisition must exhaust and throw.
      const future = new Date(Date.now() + 60_000);
      utimesSync(gate, future, future);
      expect(() => acquireWorkspaceLock(lock, process.pid, 'chort')).toThrow(/Could not claim/);
      expect((await readdir(workspace)).includes('.chort-open')).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 20_000);
});

describe('ReportDialog and CodeTrustDialog browser regressions', () => {
  let vite: ViteDevServer;
  let browser: Awaited<ReturnType<typeof launchBrowser>>;
  let baseUrl: string;

  beforeAll(async () => {
    const harnessPlugin = {
      name: 'maintain-test-harness',
      resolveId(id: string) {
        if (id === '/__maintain_harness.tsx') return '\0maintain-harness.tsx';
      },
      load(id: string) {
        if (id !== '\0maintain-harness.tsx') return;
        return [
          "export { createElement } from 'react';",
          "export { createRoot } from 'react-dom/client';",
          "export { ReportDialog } from '/app/ui/report/ReportDialog.tsx';",
          "export { CodeTrustDialog } from '/app/code/CodeEditor.tsx';",
        ].join('\n');
      },
    };
    vite = await createServer({ plugins: [harnessPlugin], server: { host: '127.0.0.1', port: 0 } });
    await vite.listen();
    baseUrl = `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}`;
    browser = await launchBrowser();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
  });

  it('validates ReportDialog fields client-side, sets aria-busy while sending, and surfaces rejection messages', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${baseUrl}/worker.html`);
      const res = await page.evaluate(async () => {
        const { createElement, createRoot, ReportDialog } = await (new Function('return import("/__maintain_harness.tsx")'))();

        const host = document.createElement('div');
        document.body.append(host);
        const root = createRoot(host);

        const tick = () => new Promise(r => setTimeout(r, 30));
        const setInput = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };

        let sendCalls = 0;
        let nextResult: (() => Promise<{ ref: string }>) = () => Promise.resolve({ ref: 'ok' });
        const send = () => {
          sendCalls++;
          return nextResult();
        };

        root.render(createElement(ReportDialog, { send, onClose: () => {} }));
        await tick();

        const area = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What happened"]')!;
        const email = document.querySelector<HTMLInputElement>('input[aria-label="Email"]')!;
        const maxLengths = { text: area.maxLength, email: email.maxLength };

        // 1. Invalid email fails client validation without calling send()
        setInput(area, 'Canvas clipped the border');
        setInput(email, 'not-an-email');
        await tick();
        document.querySelector<HTMLButtonElement>('.report-primary')!.click();
        await tick();
        const badEmailError = document.querySelector('[role="alert"] .report-note')?.textContent ?? '';
        const callsAfterBadEmail = sendCalls;

        // 2. Description > 5000 chars fails client validation without calling send()
        setInput(email, 'dev@example.com');
        setInput(area, 'a'.repeat(5001));
        await tick();
        document.querySelector<HTMLButtonElement>('.report-primary')!.click();
        await tick();
        const tooLongError = document.querySelector('[role="alert"] .report-note')?.textContent ?? '';
        const callsAfterTooLong = sendCalls;

        // 3. Valid input disables send button with aria-busy while pending, then surfaces actual rejection message
        let rejectSend!: (err: unknown) => void;
        nextResult = () => new Promise((_, reject) => { rejectSend = reject; });
        setInput(area, 'Valid bug report');
        await tick();
        document.querySelector<HTMLButtonElement>('.report-primary')!.click();
        await tick();
        const sendingBtn = document.querySelector<HTMLButtonElement>('.report-primary')!;
        const whileSending = { disabled: sendingBtn.disabled, ariaBusy: sendingBtn.getAttribute('aria-busy'), text: sendingBtn.textContent };

        rejectSend(new Error('Rate limit exceeded'));
        await tick();
        const customRejection = document.querySelector('[role="alert"] .report-note')?.textContent ?? '';

        // 4. Empty rejection falls back to offline message
        nextResult = () => Promise.reject(new Error(''));
        document.querySelector<HTMLButtonElement>('.report-primary')!.click();
        await tick();
        const fallbackRejection = document.querySelector('[role="alert"] .report-note')?.textContent ?? '';

        root.unmount();
        host.remove();
        return { maxLengths, badEmailError, callsAfterBadEmail, tooLongError, callsAfterTooLong, whileSending, customRejection, fallbackRejection };
      });

      expect(res.maxLengths).toEqual({ text: 5000, email: 200 });
      expect(res.badEmailError).toBe('Invalid email');
      expect(res.callsAfterBadEmail).toBe(0);
      expect(res.tooLongError).toBe('Describe the bug in 1 to 5000 characters');
      expect(res.callsAfterTooLong).toBe(0);
      expect(res.whileSending).toEqual({ disabled: true, ariaBusy: 'true', text: 'Sending' });
      expect(res.customRejection).toBe('Rate limit exceeded');
      expect(res.fallbackRejection).toBe("Couldn't reach chort.design");
    } finally {
      await page.close();
    }
  });

  it('locks CodeTrustDialog controls and dismissal while trust() is pending', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${baseUrl}/worker.html`);
      const res = await page.evaluate(async () => {
        const { createElement, createRoot, CodeTrustDialog } = await (new Function('return import("/__maintain_harness.tsx")'))();

        const host = document.createElement('div');
        document.body.append(host);
        const root = createRoot(host);
        const tick = () => new Promise(r => setTimeout(r, 30));

        let closeCount = 0;
        let trustCalls = 0;
        let settleTrust!: () => void;
        const onTrust = () => {
          trustCalls++;
          return new Promise<void>(resolve => { settleTrust = resolve; });
        };

        root.render(createElement(CodeTrustDialog, {
          file: 'Demo.chort-code',
          project: { folder: '/tmp/demo', packages: 4, manifest: { boards: [{ module: 'src/home.tsx' }] } },
          onClose: () => { closeCount++; },
          onTrust,
        }));
        await tick();

        const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('.code-trust .dialog-foot button')];
        const previewBtn = () => buttons()[0];
        const trustBtn = () => buttons()[1];
        const closeBtn = () => document.querySelector<HTMLButtonElement>('.code-trust .dialog-head button[aria-label="Close"]')!;
        const dialog = () => document.querySelector<HTMLElement>('.code-trust[role="dialog"]')!;
        const scrim = () => document.querySelector<HTMLElement>('.dialog-scrim')!;

        trustBtn().click();
        await tick();

        const busyState = {
          trustText: trustBtn().textContent,
          trustDisabled: trustBtn().disabled,
          trustAriaBusy: trustBtn().getAttribute('aria-busy'),
          previewDisabled: previewBtn().disabled,
          closeDisabled: closeBtn().disabled,
        };

        // Attempt every dismissal path while trust() is pending
        closeBtn().click();
        previewBtn().click();
        scrim().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        trustBtn().click();
        await tick();
        const duringPending = { closeCount, trustCalls };

        // Once trust() settles, controls unlock and dismissal works again
        settleTrust();
        await tick();
        const afterSettle = {
          trustText: trustBtn().textContent,
          trustDisabled: trustBtn().disabled,
          trustAriaBusy: trustBtn().getAttribute('aria-busy'),
          previewDisabled: previewBtn().disabled,
          closeDisabled: closeBtn().disabled,
        };
        dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await tick();

        root.unmount();
        host.remove();
        return { busyState, duringPending, afterSettle, closeCountAfterEscape: closeCount };
      });

      expect(res.busyState).toEqual({
        trustText: 'Trusting…',
        trustDisabled: true,
        trustAriaBusy: 'true',
        previewDisabled: true,
        closeDisabled: true,
      });
      expect(res.duringPending).toEqual({ closeCount: 0, trustCalls: 1 });
      expect(res.afterSettle).toEqual({
        trustText: 'Trust and run',
        trustDisabled: false,
        trustAriaBusy: 'false',
        previewDisabled: false,
        closeDisabled: false,
      });
      expect(res.closeCountAfterEscape).toBe(1);
    } finally {
      await page.close();
    }
  });
});

describe('tools/publish-opensource.sh', () => {
  it('installs site dependencies and invokes the locked site wrangler binary instead of unpinned npx', () => {
    const script = readFileSync('tools/publish-opensource.sh', 'utf8');
    expect(script).not.toMatch(/\bnpx\s+wrangler\b/);
    expect(script).toContain('npm --prefix site ci');
    expect(script).toContain('./site/node_modules/.bin/wrangler deploy -c site/wrangler.jsonc');
  });
});
