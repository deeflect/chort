import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { lintManifest, lintProjectArchitecture, lintSource, splitLint } from '../src/core/code/check.ts';
import { analyzeSystemUsage } from '../src/core/code/graph.ts';
import { CheckRuns, DriftDetail } from '../src/web/app/code/CheckRuns.tsx';
vi.mock('../src/web/app/code/Panels.tsx', () => ({ ThreadCard: () => null }));
import { CheckTab } from '../src/web/app/code/InspectorExtras.tsx';

it('labels a linked Astro check by what ran and keeps setup details off the status line', () => {
  const check = (validation: string) => renderToStaticMarkup(createElement(CheckTab, { state: {
    project: { trusted: true, manifest: { linkedRoot: '/site', boards: [{ module: 'src/pages/index.astro' }] } },
    report: { rev: 'abc', scope: 'quick', boards: [], lint: [], validation },
  } as never }));
  expect(check('astro check')).toContain('>astro check<');
  expect(check('TS files only. Check the package')).toContain('>TS files only<');
});

it('keeps conventions strict in starters and leaves correctness checks blocking in linked projects', () => {
  const problems = lintSource('src/settings.tsx', 'export const Demo = () => <div onClick={save} style={{color:"#222"}}>Save</div>');
  expect(splitLint(problems, false)).toEqual({ lint: problems, conventions: [] });
  const linked = splitLint(problems, true);
  expect(linked.conventions.map(issue => issue.rule)).toEqual(['raw-color', 'arbitrary-css-utility']);
  expect(linked.lint.map(issue => issue.rule)).toEqual(['clickable-non-button']);
});

it('ties each failure and advisory to the replay that produced it, keeping reference failures visible', () => {
  const output = renderToStaticMarkup(createElement(CheckRuns, {
    file: 'Example.chort-code', rev: 'abc', id: 'profile', openTarget: vi.fn(), invalidate: vi.fn(),
    item: {
      skippedStates: ['saving'],
      runs: [
        { width: 1200, height: 900, errors: 0, findings: 1 },
        { width: 390, height: 700, state: 'open', errors: 1, findings: 1 },
      ],
      errors: ['Reference missing', 'Popover failed'],
      findings: [{ rule: 'contrast', detail: 'Caption', heuristic: true }, { rule: 'overflow', detail: 'Menu' }],
    },
  })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  expect(output).toMatch(/Blocking · Reference missing.*Default · 1200×900.*Advisory · contrast.*open · 390×700.*Blocking · Popover failed.*Blocking · overflow.*Skipped states · saving/);
  expect(output).not.toContain('Copy task');
});

it.each([[0, 'Advisory'], [10, 'Advisory'], [15, 'Blocking'], [25, 'Blocking']] as const)(
  'offers the exact Draft pair and a required reason for %s%% drift', (diffPct, severity) => {
    const drift = { diffPct, fingerprint: 'a'.repeat(64), worstRegion: { x: 12, y: 9, width: 20, height: 30 } };
    const runs = renderToStaticMarkup(createElement(CheckRuns, {
      file: 'Example.chort-code', rev: 'abc', id: 'profile', openTarget: vi.fn(), invalidate: vi.fn(),
      item: { portDrift: drift, errors: [], findings: [], skippedStates: [], runs: [
        { width: 960, height: 640, errors: 0, findings: 0, reference: true },
        { width: 390, height: 640, errors: 0, findings: 0 },
      ] },
    }));
    expect(runs.match(/Review difference/g)).toHaveLength(1);
    expect(runs).not.toContain('<img');
    const images = { draft: 'draft.png', implementation: 'actual.png', draftCrop: 'draft-crop.png', implementationCrop: 'actual-crop.png' };
    const render = (accepted?: string) => renderToStaticMarkup(createElement(DriftDetail, {
      drift: { ...drift, accepted }, images, open: vi.fn(), accept: vi.fn(),
    }));
    const html = render();
    expect(html).toContain(severity);
    expect(html).toContain('At 15% or more');
    expect(html).toContain('20×30 at 12, 9');
    for (const src of Object.values(images)) expect(html).toContain('src="' + src + '"');
    expect(html).toMatch(/<textarea[^>]*required/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*><span>Accept this difference/);
    const accepted = render('Intentional layout');
    expect(accepted).toContain('Accepted · Intentional layout');
    expect(accepted).not.toContain('Accept this difference');
  },
);

it('enforces design-system lint, architecture, and import graph rules on .astro projects', async () => {
  const astroIssues = lintSource(
    'src/components/ui/Action.astro',
    `---\nconst { label } = Astro.props;\n---\n<button class="btn"><svg /></button>\n<style>\n.btn { color: #123456; background: rgb(from var(--foreground) r g b / 0.1); }\n</style>\n`,
    ':focus-visible { outline: 2px solid var(--foreground); }\n',
  );
  expect(astroIssues.map(i => i.rule)).toEqual(['raw-color', 'unlabeled-icon-button', 'missing-ui-states']);

  // A button wrapping a labeled component (<Tile label=... />) is not an unlabeled icon button.
  expect(lintSource('src/components/charts/Numbers.astro', '<button type="button"><Tile label="Visits" /></button>').map(i => i.rule)).toEqual([]);

  // Flow named "System" duplicates Chort's built-in System view.
  const manifest = {
    version: 1 as const,
    boards: [{ id: 'foundations', name: 'Foundations', module: 'src/pages/system/foundations.astro', export: 'default', group: 'System', viewports: [{ width: 1440, height: 900 }] }],
  };
  expect(lintManifest(manifest).map(i => i.rule)).toContain('system-flow-name');

  const files = new Map<string, string>([
    ['src/components/ui/Button.astro', '<button class="btn"><slot /></button>'],
    ['src/pages/index.astro', '<main><button class="raw">Go</button></main>'],
  ]);
  expect(lintProjectArchitecture(files, manifest, new Set()).map(i => i.rule)).toContain('raw-control-in-board');

  const dir = await realpath(await mkdtemp(join(tmpdir(), 'chort-astro-graph-')));
  try {
    await mkdir(join(dir, 'src/components/ui'), { recursive: true });
    await mkdir(join(dir, 'src/components/shell'), { recursive: true });
    await mkdir(join(dir, 'src/pages'), { recursive: true });
    await writeFile(join(dir, 'src/components/ui/Button.astro'), '---\nimport Header from "../shell/Header.astro";\n---\n<Header /><button><slot /></button>\n');
    await writeFile(join(dir, 'src/components/shell/Header.astro'), '<header>Nav</header>\n');
    await writeFile(join(dir, 'src/components/ui/Unused.astro'), '<span>unused</span>\n');
    await writeFile(join(dir, 'src/pages/index.astro'), '---\nimport Button from "../components/ui/Button.astro";\n---\n<Button>Go</Button>\n');
    const usage = await analyzeSystemUsage(dir, {
      version: 1,
      boards: [{ id: 'home', name: 'Home', module: 'src/pages/index.astro', export: 'default', viewports: [{ width: 1280, height: 800 }] }],
    });
    expect(usage.astroComponents).toEqual([
      { source: 'src/components/shell/Header.astro', kind: 'component', usedBy: ['home'] },
      { source: 'src/components/ui/Button.astro', kind: 'element', usedBy: ['home'] },
    ]);
    expect(usage.layerViolations).toEqual([
      { file: 'src/components/ui/Button.astro', target: 'src/components/shell/Header.astro', rule: 'layer-violation' },
    ]);
    expect(usage.orphanModules).toEqual(['src/components/ui/Unused.astro']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
