import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import type { Actor } from '../src/shared/types.ts';
import { emptyDoc, migrate } from '../src/core/doc/migrate.ts';
import { applyOperation } from '../src/core/doc/ops.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { validate } from '../src/core/doc/validate.ts';
import { serialize } from '../src/core/doc/file.ts';
import { buildHandoff } from '../src/core/handoff.ts';
import { pixelDiffPng, summarizeDocDiff } from '../src/core/doc/diff.ts';
import { parseCssTokens } from '../src/core/sync.ts';
import { formatShadcnTokensCss, formatTailwindTokensCss, tailwindTokenMap } from '../src/shared/tokens.ts';
import { createTemplateDoc, importFromDoc, TEMPLATE_IDS } from '../src/core/templates.ts';
import { MIGRATE_PAPER_GUIDE, parsePaperExport } from '../src/core/migrate-paper.ts';

const human: Actor = { kind: 'human', id: 'local', name: 'You' };

function makePng(width: number, height: number, fill: (x: number, y: number) => [number, number, number, number]): Uint8Array {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const [r, g, b, a] = fill(x, y);
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = a;
    }
  }
  return new Uint8Array(PNG.sync.write(png));
}

describe('Wave 4A — Document Brief', () => {
  it('sets, trims, clears, validates, serializes, migrates, and restores brief', () => {
    const doc = emptyDoc();
    applyOperation(doc, { name: 'addPage', args: { name: 'Page 1' } });
    const parsed = parseOperation('setBrief', { brief: '  Minimal dark dashboard.  ' }, human);
    applyOperation(doc, parsed);
    expect(doc.brief).toBe('Minimal dark dashboard.');
    validate(doc);

    const saved = serialize(doc);
    expect(saved).toContain('"brief": "Minimal dark dashboard."');
    const loaded = migrate(JSON.parse(saved));
    expect(loaded.brief).toBe('Minimal dark dashboard.');

    const snapWithBrief = structuredClone(doc);
    applyOperation(doc, parseOperation('setBrief', { brief: '   ' }, human));
    expect(doc.brief).toBeUndefined();
    expect(serialize(doc)).not.toContain('"brief"');

    // restoreCheckpoint restores brief back
    applyOperation(doc, { name: 'restoreCheckpoint', args: { doc: snapWithBrief } });
    expect(doc.brief).toBe('Minimal dark dashboard.');

    // restoreCheckpoint clears brief when target has none
    const snapWithoutBrief = structuredClone(doc);
    delete snapWithoutBrief.brief;
    applyOperation(doc, { name: 'restoreCheckpoint', args: { doc: snapWithoutBrief } });
    expect(doc.brief).toBeUndefined();
  });

  it('rejects oversized or non-string brief in parse and validate', () => {
    expect(() => parseOperation('setBrief', { brief: 'x'.repeat(16_001) }, human)).toThrow();
    const doc = emptyDoc();
    doc.brief = 'x'.repeat(16_001);
    expect(() => validate(doc)).toThrow('Invalid brief');
    (doc as { brief?: unknown }).brief = 123;
    expect(() => validate(doc)).toThrow('Invalid brief');
  });

  it('includes doc.brief in HANDOFF.md and manifest.json when present', async () => {
    const doc = createTemplateDoc('landing');
    applyOperation(doc, { name: 'setBrief', args: { brief: 'Editorial monochrome landing page with 8px grid.' } });
    const boardId = Object.keys(doc.nodes).find(id => doc.nodes[id].name === 'Desktop Landing')!;
    const out = await buildHandoff({
      doc,
      nodeId: boardId,
      file: 'landing.chort',
      fileId: 'f1',
      rev: 3,
      jsx: '<div />',
      exportedAt: '2026-11-20T00:00:00Z',
      readAsset: async () => undefined,
      screenshot: 'skipped',
    });
    expect(out.files['HANDOFF.md']).toContain('## File brief\nEditorial monochrome landing page with 8px grid.');
    const manifest = JSON.parse(out.files['manifest.json'] as string);
    expect(manifest.brief).toBe('Editorial monochrome landing page with 8px grid.');

    // Omitted when brief is absent
    applyOperation(doc, { name: 'setBrief', args: { brief: '' } });
    const outNoBrief = await buildHandoff({
      doc,
      nodeId: boardId,
      file: 'landing.chort',
      fileId: 'f1',
      rev: 4,
      jsx: '<div />',
      exportedAt: '2026-11-20T00:00:00Z',
      readAsset: async () => undefined,
      screenshot: 'skipped',
    });
    expect(outNoBrief.files['HANDOFF.md']).not.toContain('## File brief');
    expect(JSON.parse(outNoBrief.files['manifest.json'] as string).brief).toBeUndefined();
  });
});

describe('Wave 4A — Document Diff & Pixel Diff Engine', () => {
  it('summarizes added, removed, changed nodes, tokens, pages, and brief', () => {
    const before = createTemplateDoc('landing');
    expect(summarizeDocDiff(before, before).summary).toBe('No changes');

    const after = structuredClone(before);
    const pageId = Object.keys(after.pages)[0];
    const heroId = Object.keys(after.nodes).find(id => after.nodes[id].name === 'Hero')!;
    const headlineId = Object.keys(after.nodes).find(id => after.nodes[id].name === 'Headline')!;
    const subcopyId = Object.keys(after.nodes).find(id => after.nodes[id].name === 'Subcopy')!;

    applyOperation(after, { name: 'setStyles', args: { ids: [heroId], set: [['padding', '64px']] } });
    applyOperation(after, { name: 'setText', args: { id: headlineId, text: 'Ship faster' } });
    applyOperation(after, { name: 'removeNodes', args: { ids: [subcopyId] } });
    applyOperation(after, { name: 'insertNodes', args: { parent: heroId, nodes: [{ type: 'text', name: 'Badge', styles: [], text: 'New' }] } });
    applyOperation(after, { name: 'setTokens', args: { set: { '--color-accent': '#2563EB', '--color-new': '#10B981' }, remove: ['--space-8'] } });
    applyOperation(after, { name: 'addPage', args: { name: 'Pricing' } });
    applyOperation(after, { name: 'updatePage', args: { id: pageId, background: '#111111' } });
    applyOperation(after, { name: 'setBrief', args: { brief: 'Updated direction' } });

    const diff = summarizeDocDiff(before, after);
    expect(diff.added).toHaveLength(1);
    expect(diff.added[0].name).toBe('Badge');
    expect(diff.removed.map(n => n.name)).toEqual(['Subcopy']);
    expect(diff.changed.find(c => c.id === heroId)?.fields).toContain('styles: padding');
    expect(diff.changed.find(c => c.id === headlineId)?.fields).toContain('text');
    expect(diff.tokens).toEqual({ added: ['--color-new'], updated: ['--color-accent'], removed: ['--space-8'] });
    expect(diff.pages).toEqual({ added: ['Pricing'], updated: ['Landing'], removed: [] });
    expect(diff.briefChanged).toBe(true);
    expect(diff.summary).toContain('1 added (Badge)');
    expect(diff.summary).toContain('1 removed (Subcopy)');
    expect(diff.summary).toContain('1 style changed (Hero)');
    expect(diff.summary).toContain('1 text edited (Headline)');
    expect(diff.summary).toContain('1 token updated (--color-accent)');
    expect(diff.summary).toContain('brief updated');
  });

  it('computes pixel diffs for identical, modified, and different-sized PNGs', () => {
    const red = makePng(10, 10, () => [255, 0, 0, 255]);
    const same = pixelDiffPng(red, red);
    expect(same.diffPixels).toBe(0);
    expect(same.totalPixels).toBe(100);
    expect(same.diffPct).toBe(0);
    expect(same.width).toBe(10);
    expect(same.height).toBe(10);
    expect(PNG.sync.read(Buffer.from(same.diffPng)).width).toBe(10);

    // Change left half (50 of 100 pixels) to blue
    const halfBlue = makePng(10, 10, (x) => (x < 5 ? [0, 0, 255, 255] : [255, 0, 0, 255]));
    const partial = pixelDiffPng(red, halfBlue);
    expect(partial.diffPixels).toBe(50);
    expect(partial.diffPct).toBe(50);

    // Mismatched dimensions: 10x10 vs 20x10 (padded to 20x10 = 200 pixels, extra 100 differ)
    const wider = makePng(20, 10, () => [255, 0, 0, 255]);
    const resized = pixelDiffPng(red, wider);
    expect(resized.width).toBe(20);
    expect(resized.height).toBe(10);
    expect(resized.totalPixels).toBe(200);
    expect(resized.diffPixels).toBe(100);
    expect(resized.diffPct).toBe(50);
  });
});

describe('Wave 4A — CSS/Tailwind Token Parser', () => {
  it('parses :root, [data-theme], and Tailwind v4 @theme blocks with type inference', () => {
    const css = `
      /* Brand tokens */
      :root {
        --color-bg: #ffffff;
        --brand-ink: oklch(0.2 0.02 260);
        --text-primary: #111111;
        --font-sans: "Inter", system-ui, sans-serif;
        --radius-md: 8px;
        --space-4: 16px;
        --opacity-muted: 0.6;
        --alias-bg: var(--color-bg);
      }
      @theme inline {
        --text-lg: 1.125rem;
        --leading-tight: 1.25;
        --tracking-tight: -0.02em;
        --font-weight-bold: 700;
        --breakpoint-md: 48rem;
        --container-lg: 64rem;
      }
      [data-theme="dark"] {
        --color-surface: rgb(17, 17, 17);
      }
      .ignored {
        --not-root: #ff0000;
      }
    `;
    const result = parseCssTokens(css);
    expect(result.warnings).toEqual([]);
    const byName = Object.fromEntries(result.tokens.map(t => [t.name, t]));
    expect(byName['--color-bg']).toEqual({ name: '--color-bg', value: '#ffffff', type: 'color' });
    expect(byName['--brand-ink']).toEqual({ name: '--brand-ink', value: 'oklch(0.2 0.02 260)', type: 'color' });
    expect(byName['--text-primary']).toEqual({ name: '--text-primary', value: '#111111', type: 'color' });
    expect(byName['--font-sans']).toEqual({ name: '--font-sans', value: '"Inter", system-ui, sans-serif', type: 'fontFamily' });
    expect(byName['--radius-md']).toEqual({ name: '--radius-md', value: '8px', type: 'radius' });
    expect(byName['--space-4']).toEqual({ name: '--space-4', value: '16px', type: 'spacing' });
    expect(byName['--opacity-muted']).toEqual({ name: '--opacity-muted', value: '0.6', type: 'opacity' });
    expect(byName['--alias-bg']).toEqual({ name: '--alias-bg', value: 'var(--color-bg)', type: 'color' });
    expect(byName['--text-lg']).toEqual({ name: '--text-lg', value: '1.125rem', type: 'fontSize' });
    expect(byName['--leading-tight']).toEqual({ name: '--leading-tight', value: '1.25', type: 'lineHeight' });
    expect(byName['--tracking-tight']).toEqual({ name: '--tracking-tight', value: '-0.02em', type: 'letterSpacing' });
    expect(byName['--font-weight-bold']).toEqual({ name: '--font-weight-bold', value: '700', type: 'fontWeight' });
    expect(byName['--breakpoint-md']).toEqual({ name: '--breakpoint-md', value: '48rem', type: 'breakpoint' });
    expect(byName['--container-lg']).toEqual({ name: '--container-lg', value: '64rem', type: 'container' });
    expect(byName['--color-surface']).toEqual({ name: '--color-surface', value: 'rgb(17, 17, 17)', type: 'color' });
    expect(byName['--not-root']).toBeUndefined();
  });

  it('reports warnings for missing token blocks and duplicate tokens', () => {
    const none = parseCssTokens('.card { color: red; }');
    expect(none.tokens).toEqual([]);
    expect(none.warnings).toHaveLength(1);

    const dup = parseCssTokens(':root { --color-a: #111; } :root { --color-a: #222; } [data-theme="dark"] { --color-a: #eee; }');
    expect(dup.tokens).toEqual([{ name: '--color-a', value: '#222', type: 'color' }]);
    expect(dup.themes).toEqual({ dark: { '--color-a': '#eee' } });
    expect(dup.warnings.some(w => w.includes('Duplicate token'))).toBe(true);
  });

  it('parses shadcn globals.css tokens and formats shadcn Tailwind v4 :root + @theme inline CSS', () => {
    const imported = parseCssTokens(`
      :root {
        --background: oklch(1 0 0);
        --foreground: oklch(0.145 0 0);
        --primary: oklch(0.205 0 0);
        --border: oklch(0.922 0 0);
        --radius: 0.625rem;
      }
      @theme inline {
        --color-background: var(--background);
        --color-primary: var(--primary);
        --font-sans: "Inter", sans-serif;
      }
    `);
    const byName = Object.fromEntries(imported.tokens.map(t => [t.name, t]));
    expect(byName['--background']?.type).toBe('color');
    expect(byName['--border']?.type).toBe('color');
    expect(byName['--radius']?.type).toBe('radius');

    const entries: [string, string][] = [
      ...imported.tokens.map(t => [t.name, t.value] as [string, string]),
      ['--color-accent', '#0F62FE'],
      ['--text-hero', '56px'],
      ['--shadow-sm', '0 1px 2px rgba(0,0,0,0.05)'],
    ];
    const meta: Record<string, { type?: string }> = {
      ...Object.fromEntries(imported.tokens.filter(t => t.type).map(t => [t.name, { type: t.type }])),
      '--color-accent': { type: 'color' },
      '--text-hero': { type: 'fontSize' },
      '--shadow-sm': { type: 'shadow' },
    };
    const formatted = formatShadcnTokensCss(entries, meta);
    expect(formatted.css).toContain(':root {');
    expect(formatted.css).toContain('  --background: oklch(1 0 0);');
    expect(formatted.css).toContain('  --accent: #0F62FE;');
    expect(formatted.css).toContain('  --radius: 0.625rem;');
    expect(formatted.css).toContain('  --text-hero: 56px;');
    expect(formatted.css).toContain('@theme inline {');
    expect(formatted.css).toContain('  --color-background: var(--background);');
    expect(formatted.css).toContain('  --color-accent: var(--accent);');
    expect(formatted.css).toContain('  --radius-lg: var(--radius);');
    expect(formatted.css).not.toContain('--color-background: var(--color-background)');
    expect(formatted.css).toContain('@theme {\n  --font-sans: "Inter", sans-serif;\n  --shadow-sm: 0 1px 2px rgba(0,0,0,0.05);\n}');
    // Font size tokens stay out of @theme inline and @theme so cn() does not treat them as text-* colors.
    const themeInline = formatted.css.split('@theme inline {')[1]!.split('}')[0]!;
    expect(themeInline).not.toContain('--text-hero');
    expect(formatted.map.get('--color-accent')).toBe('--accent');
    expect(formatted.map.get('--color-background')).toBe('--background');

    // Distinct --brand + --color-brand never emits cyclic --color-brand: var(--color-brand), and --sidebar-width is not a color.
    const edge = formatShadcnTokensCss(
      [['--brand', '#111111'], ['--color-brand', '#222222'], ['--sidebar-width', '16rem'], ['--font-heading', 'var(--font-sans)']],
      { '--brand': { type: 'color' }, '--color-brand': { type: 'color' }, '--font-heading': { type: 'fontFamily' } },
    );
    expect(edge.css).toContain('  --brand: #111111;');
    expect(edge.css).toContain('  --color-brand: #222222;');
    expect(edge.css).not.toContain('--color-brand: var(--color-brand)');
    expect(edge.css).not.toContain('--color-sidebar-width');
    expect(edge.css).toContain('  --sidebar-width: 16rem;');
    expect(edge.css).toContain('@theme inline {\n  --color-brand: var(--brand);\n  --font-heading: var(--font-sans);\n}');

    // Avoids double-prefixing custom tokens while preserving Tailwind v4 built-in scales and avoiding collisions.
    const dedup = formatShadcnTokensCss(
      [
        ['--space-card', '24px'],
        ['--space-6', '32px'],
        ['--weight-400', '400'],
        ['--weight-bold', '700'],
        ['--line-height-body', '1.5'],
        ['--line-height-tight', '1.1'],
        ['--letter-spacing-display', '0.04em'],
        ['--gap', '12px'],
      ],
      {
        '--space-card': { type: 'spacing' },
        '--space-6': { type: 'spacing' },
        '--weight-400': { type: 'fontWeight' },
        '--weight-bold': { type: 'fontWeight' },
        '--line-height-body': { type: 'lineHeight' },
        '--line-height-tight': { type: 'lineHeight' },
        '--letter-spacing-display': { type: 'letterSpacing' },
        '--gap': { type: 'spacing' },
      },
    );
    expect(dedup.css).toContain('  --spacing-card: 24px;');
    expect(dedup.css).toContain('  --spacing-space-6: 32px;');
    expect(dedup.css).toContain('  --font-weight-400: 400;');
    expect(dedup.css).toContain('  --font-weight-weight-bold: 700;');
    expect(dedup.css).toContain('  --leading-body: 1.5;');
    expect(dedup.css).toContain('  --leading-line-height-tight: 1.1;');
    expect(dedup.css).toContain('  --tracking-display: 0.04em;');
    expect(dedup.css).toContain('  --spacing-gap: 12px;');
    expect(dedup.css).not.toContain('--spacing-space-card');
    expect(dedup.css).not.toContain('--font-weight-weight-400');

    // tailwindTokenMap and formatTailwindTokensCss agree on collisions (existing + peer collisions).
    const collisionEntries: [string, string][] = [
      ['--space-card', '16px'],
      ['--spacing-card', '4px'],
      ['--weight-heavy', '800'],
      ['--heavy', '900'],
    ];
    const collisionMeta = {
      '--space-card': { type: 'spacing' },
      '--spacing-card': { type: 'spacing' },
      '--weight-heavy': { type: 'fontWeight' },
      '--heavy': { type: 'fontWeight' },
    };
    const twCss = formatTailwindTokensCss(collisionEntries, collisionMeta);
    const sharedMap = tailwindTokenMap(collisionEntries.map(([n]) => n), collisionMeta);
    expect([...twCss.map.entries()]).toEqual([...sharedMap.entries()]);
    expect(sharedMap.get('--space-card')).toBe('--spacing-space-card');
    expect(sharedMap.get('--spacing-card')).toBe('--spacing-card');
    expect(new Set(sharedMap.values()).size).toBe(4);

    // Paired --text-* sub-tokens stay intact in :root and tailwindTokenMap, and --text-* var() color aliases classify as color.
    const textPairs = formatShadcnTokensCss(
      [
        ['--color-ink', '#111111'],
        ['--text-primary', 'var(--color-ink)'],
        ['--text-sm', '14px'],
        ['--text-sm--line-height', '20px'],
        ['--text-sm--letter-spacing', '0.01em'],
        ['--text-sm--font-weight', '600'],
      ],
      { '--text-sm--line-height': { type: 'lineHeight' } },
    );
    expect(textPairs.css).toContain('  --text-sm--line-height: 20px;');
    expect(textPairs.css).not.toContain('--leading-text-sm--line-height');
    expect(textPairs.css).not.toContain('--tracking-text-sm--letter-spacing');
    expect(textPairs.css).not.toContain('--font-weight-text-sm--font-weight');
    expect(textPairs.css).toContain('  --color-text-primary: var(--text-primary);');
    expect(tailwindTokenMap(['--text-sm--line-height'], { '--text-sm--line-height': { type: 'lineHeight' } }).get('--text-sm--line-height')).toBe('--text-sm--line-height');
  });
});

describe('Wave 4A — Starter Templates & Cross-File Import', () => {
  it('creates valid documents for every template ID', () => {
    expect(TEMPLATE_IDS).toEqual(['blank', 'landing', 'dashboard', 'mobile']);
    for (const id of TEMPLATE_IDS) {
      const doc = createTemplateDoc(id);
      expect(() => validate(doc)).not.toThrow();
    }

    const blank = createTemplateDoc('blank');
    expect(Object.values(blank.pages)[0].name).toBe('Page 1');
    expect(Object.keys(blank.nodes)).toHaveLength(0);

    const landing = createTemplateDoc('landing');
    expect(Object.values(landing.pages)[0].name).toBe('Landing');
    expect(landing.tokens['--color-accent']).toBeDefined();
    expect(Object.values(landing.nodes).some(n => n.name === 'Desktop Landing' && n.styles.some(([k, v]) => k === 'width' && v === '1440px'))).toBe(true);

    const dashboard = createTemplateDoc('dashboard');
    expect(Object.values(dashboard.pages)[0].name).toBe('App');
    expect(Object.values(dashboard.nodes).some(n => n.name === 'Sidebar')).toBe(true);
    expect(Object.values(dashboard.nodes).some(n => n.name === 'Main')).toBe(true);

    const mobile = createTemplateDoc('mobile');
    expect(Object.values(mobile.pages)[0].name).toBe('Mobile');
    expect(Object.values(mobile.nodes).some(n => n.name === 'Home Screen' && n.styles.some(([k, v]) => k === 'width' && v === '390px'))).toBe(true);
  });

  it('imports tokens and component mains across documents cleanly', () => {
    const source = createTemplateDoc('landing');
    const sourcePage = Object.keys(source.pages)[0];
    const res = applyOperation(source, {
      name: 'insertNodes',
      args: {
        parent: sourcePage,
        nodes: [{
          type: 'frame',
          name: 'Primary Button',
          styles: [['width', '160px'], ['height', '40px'], ['background', 'var(--color-accent)']],
          children: [{ type: 'text', name: 'Label', styles: [['color', '#fff']], text: 'Click' }],
        }],
      },
    });
    const compId = res.created[0];
    applyOperation(source, { name: 'createComponent', args: { id: compId } });
    applyOperation(source, { name: 'setComponentProperty', args: { id: res.created[1], name: 'Caption' } });
    applyOperation(source, { name: 'setStyles', args: { ids: [compId], set: [['opacity', '0.8']], state: 'hover' } });

    const target = createTemplateDoc('blank');
    applyOperation(target, { name: 'addPage', args: { name: 'Components' } });
    applyOperation(target, { name: 'setTokens', args: { set: { '--color-accent': '#FF0000' } } });

    // Without overwriteTokens: skips existing --color-accent, imports the rest + component onto "Components" page
    const imported = importFromDoc(target, source, { tokens: true, components: true, overwriteTokens: false });
    expect(imported.tokensSkipped).toBe(1);
    expect(imported.tokensImported).toBe(Object.keys(source.tokens).length - 1);
    expect(imported.componentsImported).toBe(1);

    for (const op of imported.operations) applyOperation(target, op);
    validate(target);
    expect(target.tokens['--color-accent']).toBe('#FF0000');
    const componentsPage = Object.values(target.pages).find(p => p.name === 'Components')!;
    const importedMain = Object.values(target.nodes).find(n => n.parent === componentsPage.id && n.name === 'Primary Button')!;
    expect(importedMain.component).toBe(true);
    expect(Object.values(target.nodes).find(n => n.parent === importedMain.id)?.propertyName).toBe('Caption');
    expect(importedMain.source).toBeUndefined();
    expect(importedMain.states?.hover).toEqual([['opacity', '0.8']]);

    // With overwriteTokens: replaces --color-accent
    const overwrite = importFromDoc(target, source, { tokens: true, overwriteTokens: true });
    expect(overwrite.tokensSkipped).toBe(0);
    expect(overwrite.tokensImported).toBe(Object.keys(source.tokens).length);
    for (const op of overwrite.operations) applyOperation(target, op);
    expect(target.tokens['--color-accent']).toBe(source.tokens['--color-accent']);
  });

  it('merges source.themes without clobbering target overrides and preserves node.theme on imported components', () => {
    const source = createTemplateDoc('landing');
    applyOperation(source, {
      name: 'setTokens',
      args: {
        themes: {
          dark: { '--color-bg': '#09090B', '--color-text': '#FAFAFA' },
          brand: { '--color-accent': '#7C3AED' },
        },
      },
    });
    const sourcePage = Object.keys(source.pages)[0];
    const [compId] = applyOperation(source, {
      name: 'insertNodes',
      args: {
        parent: sourcePage,
        nodes: [{
          type: 'frame',
          name: 'Dark Card',
          theme: 'dark',
          styles: [['width', '200px'], ['height', '100px']],
        }],
      },
    }).created;
    applyOperation(source, { name: 'createComponent', args: { id: compId } });

    const target = createTemplateDoc('blank');
    applyOperation(target, {
      name: 'setTokens',
      args: {
        set: { '--color-bg': '#FFFFFF' },
        themes: { dark: { '--color-bg': '#111111' } },
      },
    });

    const merged = importFromDoc(target, source, { tokens: true, components: true, overwriteTokens: false });
    for (const op of merged.operations) applyOperation(target, op);
    validate(target);
    // Keeps existing target dark override for --color-bg, merges new --color-text and brand theme.
    expect(target.themes?.dark?.['--color-bg']).toBe('#111111');
    expect(target.themes?.dark?.['--color-text']).toBe('#FAFAFA');
    expect(target.themes?.brand?.['--color-accent']).toBe('#7C3AED');
    const importedCard = Object.values(target.nodes).find(n => n.name === 'Dark Card')!;
    expect(importedCard.theme).toBe('dark');

    // overwriteTokens: true replaces existing target dark override too.
    const overwritten = importFromDoc(target, source, { tokens: true, overwriteTokens: true });
    for (const op of overwritten.operations) applyOperation(target, op);
    expect(target.themes?.dark?.['--color-bg']).toBe('#09090B');
  });
});

describe('Wave 4A — Clean-Room Paper Migration', () => {
  it('converts Paper JSX exports to clean HTML, strips boilerplate, extracts tokens, and flags assets', () => {
    const jsx = `
      <style>{\`:root { --color-accent: #111827; --radius-md: 8px; }\`}</style>
      export default function Hero() {
        return (
          <div layer-name="Hero" className="flex flex-col" style={{ all: "unset", display: "block", fontSize: 16, backgroundColor: "#fff", opacity: 0.9, backgroundImage: "url(paper-asset:abc123)" }}>
            <img data-name="Banner" src={"paper-gen://hero-01"} alt={"Banner"} />
            <p style={{ all: "unset", display: "block", color: "var(--color-accent)" }}>{"Hello Paper"}</p>
          </div>
        );
      }
    `;
    const res = parsePaperExport(jsx);
    expect(res.kind).toBe('jsx');
    expect(res.tokens).toEqual({ '--color-accent': '#111827', '--radius-md': '8px' });
    expect(res.html).toContain('layer-name="Hero"');
    expect(res.html).toContain('data-name="Banner"');
    expect(res.html).toContain('style="font-size:16px;background-color:#fff;opacity:0.9;background-image:none"');
    expect(res.html).toContain('style="color:var(--color-accent)"');
    expect(res.html).toContain('>Hello Paper</p>');
    expect(res.html).not.toContain('all:unset');
    expect(res.html).not.toContain('className');
    expect(res.html).not.toContain('paper-asset:');
    expect(res.html).not.toContain('paper-gen://');
    expect(res.warnings.some(w => w.includes('className'))).toBe(true);
    expect(res.warnings.some(w => w.includes('paper-asset:abc123'))).toBe(true);
    expect(res.warnings.some(w => w.includes('paper-gen://hero-01'))).toBe(true);
  });

  it('keeps escaped quotes and trailing backslashes in JSX strings', () => {
    const jsx = String.raw`<div id={"n1"} title={'it\'s <'}   dangerouslySetInnerHTML={{ __html: "<b>\"yes\"</b>" }} data-b="2"/><p>{"A & B\\"}</p>`;
    expect(parsePaperExport(jsx).html).toBe(String.raw`<div id="n1" title="it's &lt;" data-b="2"><b>"yes"</b></div><p>A &amp; B\</p>`);
  });

  it('leaves unterminated JSX strings alone after a long run of escapes', () => {
    for (const prefix of ['<div dangerouslySetInnerHTML={{ __html: "', '<div a={"', '<div>{"']) {
      const jsx = prefix + '\\'.repeat(50000) + '!';
      expect(parsePaperExport(jsx).html).toBe(jsx);
    }
  });

  it('parses Paper JSON backups defensively and warns on unsupported node kinds or bad JSON', () => {
    const json = JSON.stringify({
      theme: { tokens: { '--color-bg': '#0A0A0A', accent: '#2563EB' } },
      pages: [
        {
          name: 'Marketing',
          children: [
            {
              type: 'artboard',
              name: 'Desktop',
              style: { width: 1440, backgroundColor: 'var(--color-bg)' },
              children: [
                { type: 'text', name: 'Title', text: 'Welcome', style: { fontSize: 32 } },
                { type: 'image', name: 'HeroImg', src: 'paper-asset:img99' },
                { type: 'webgl-shader', name: 'Glow', style: { width: 200 } },
              ],
            },
          ],
        },
      ],
    });
    const res = parsePaperExport(json);
    expect(res.kind).toBe('json');
    expect(res.tokens).toEqual({ '--color-bg': '#0A0A0A', '--accent': '#2563EB' });
    expect(res.pages).toHaveLength(1);
    expect(res.pages[0].name).toBe('Marketing');
    expect(res.pages[0].html).toContain('data-name="Desktop"');
    expect(res.pages[0].html).toContain('width:1440px');
    expect(res.pages[0].html).toContain('>Welcome</div>');
    expect(res.pages[0].html).not.toContain('paper-asset:img99');
    expect(res.warnings.some(w => w.includes('webgl-shader'))).toBe(true);
    expect(res.warnings.some(w => w.includes('paper-asset:img99'))).toBe(true);

    const invalid = parsePaperExport('{ broken json');
    expect(invalid.kind).toBe('json');
    expect(invalid.pages).toEqual([]);
    expect(invalid.warnings[0]).toContain('Invalid JSON');
  });

  it('exports a concise MIGRATE_PAPER_GUIDE', () => {
    expect(MIGRATE_PAPER_GUIDE).toContain('get_jsx');
    expect(MIGRATE_PAPER_GUIDE).toContain('get_fill_image');
    expect(MIGRATE_PAPER_GUIDE).toContain('set_tokens');
    expect(MIGRATE_PAPER_GUIDE.split('\n').length).toBeLessThanOrEqual(30);
  });
});
