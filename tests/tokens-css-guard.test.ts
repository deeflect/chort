import { afterEach, describe, expect, test } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgents } from '../src/core/agents.ts';
import { createApi } from '../src/core/api.ts';
import { createAssets } from '../src/core/assets.ts';
import { createEvents } from '../src/core/events.ts';
import { createExporter } from '../src/core/export.ts';
import { createFocus } from '../src/core/focus.ts';
import { createFonts } from '../src/core/fonts.ts';
import { createToolRegistry } from '../src/core/tools/registry.ts';
import { createTurns } from '../src/core/turns.ts';
import { createWorkerManager } from '../src/core/worker/bridge.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import type { Doc } from '../src/shared/types.ts';

type WorkerPage = NonNullable<ReturnType<ReturnType<typeof createWorkerManager>['get']>>;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setupWorkspace() {
  const root = await mkdtemp(join(tmpdir(), 'chort-tokens-css-guard-'));
  const events = createEvents();
  const state = createWorkspaceState(root);
  await state.load();
  const files = createFiles({ root, events, state });
  const open = createOpenDocuments({ files, state, events });
  const focus = createFocus();
  const turns = createTurns({ events, doc: file => open.current(file) });
  const agents = createAgents({ events, state });
  const assets = createAssets({ root });
  const fonts = createFonts({ root });
  const workerStub = {} as WorkerPage;
  const workers = {
    ...createWorkerManager({ baseUrl: 'http://127.0.0.1:0' }),
    get: () => workerStub,
  };
  const exporter = createExporter({
    capture: async () => ({ bytes: Uint8Array.from([137, 80, 78, 71]), mime: 'image/png' }),
  });
  const registry = createToolRegistry({
    files,
    open,
    focus,
    turns,
    agents,
    workers,
    assets,
    fonts,
    exporter,
  });
  const api = createApi({ root, port: 0, files, open, agents, events, assets, turns });

  cleanups.push(async () => {
    turns.close();
    await open.close();
    await rm(root, { recursive: true, force: true });
  });

  return { root, files, open, registry, api };
}

async function writeTamperedTokens(
  root: string,
  file: string,
  tokens: Record<string, string>,
  themes?: Record<string, Record<string, string>>,
) {
  const docPath = join(root, file, 'doc.json');
  const doc = JSON.parse(await readFile(docPath, 'utf8')) as Doc;
  doc.tokens = tokens;
  if (themes) doc.themes = themes;
  await writeFile(docPath, JSON.stringify(doc));
}

describe('CSS token injection guards for MCP get_tokens and HTTP API tokens.get', () => {
  test('strips unsafe token names and values while preserving valid CSS custom properties', async () => {
    const h = await setupWorkspace();
    const created = await h.files.create('TamperedTokens');
    const localAsset = `url(assets/${'a'.repeat(64)}.png)`;

    await writeTamperedTokens(
      h.root,
      created.file,
      {
        '--color-primary': '#303ee8',
        '--font-sans': '"Inter", sans-serif',
        '--radius-md': '8px',
        '--hero-bg': localAsset,
        '--bad; } body { color: red': '#ff0000',
        '--bad:red': '#00ff00',
        '--bad\nname': '#0000ff',
        '--inject-close': '#fff; }; body{color:red} /*',
        '--inject-import': '@import "https://evil.test/a.css"',
        '--inject-js-url': 'url(javascript:alert(1))',
        '--inject-style-tag': '#fff</style><script>alert(1)</script>',
        '--inject-newline': '#fff\nbody { display: none }',
        '--inject-remote-url': 'url(https://evil.test/track.png)',
      },
      {
        dark: {
          '--color-primary': '#93c5fd',
          '--inject-close': '#000; }; body{color:red} /*',
          '--inject-js-url': 'url(javascript:alert(2))',
        },
      },
    );

    const mcpResult = await h.registry.call(
      'get_tokens',
      { fileId: created.file, format: 'css' },
      'TestAgent',
    );
    const apiResult = await h.api('tokens.get', { file: created.file, format: 'css' });
    const apiCss = (apiResult.body as { css: string }).css;

    for (const css of [mcpResult.text, apiCss]) {
      expect(css).toContain(':root {');
      expect(css).toContain('  --color-primary: #303ee8;');
      expect(css).toContain('  --font-sans: "Inter", sans-serif;');
      expect(css).toContain('  --radius-md: 8px;');
      expect(css).toContain(`  --hero-bg: ${localAsset};`);
      expect(css).toContain('[data-theme="dark"] {');
      expect(css).toContain('  --color-primary: #93c5fd;');

      expect(css).not.toContain('body{color:red}');
      expect(css).not.toContain('body { color: red');
      expect(css).not.toContain('--bad:red');
      expect(css).not.toContain('--bad');
      expect(css).not.toContain('@import');
      expect(css).not.toContain('javascript:');
      expect(css).not.toContain('</style>');
      expect(css).not.toContain('<script>');
      expect(css).not.toContain('display: none');
      expect(css).not.toContain('evil.test');
      expect(css).not.toContain('--inject-');
    }
  });

  test('emits an empty :root block when all stored tokens are unsafe', async () => {
    const h = await setupWorkspace();
    const created = await h.files.create('AllUnsafeTokens');

    await writeTamperedTokens(h.root, created.file, {
      '--inject-close': '}; body{color:red} /*',
      '--inject-import': '@import url("https://evil.test/x.css")',
      '--inject-js': 'url(javascript:alert(1))',
      '--inject-tag': '</style><img src=x onerror=alert(1)>',
      '--inject-nl': 'red\ncolor: green',
    });

    const mcpCss = (
      await h.registry.call('get_tokens', { fileId: created.file, format: 'css' }, 'TestAgent')
    ).text;
    const apiCss = ((await h.api('tokens.get', { file: created.file, format: 'css' })).body as { css: string }).css;

    expect(mcpCss).toBe(':root {\n\n}');
    expect(apiCss).toBe(':root {\n\n}');
  });
});
