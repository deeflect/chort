import { expect, it, vi } from 'vitest';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { createApplication } from '../src/core/main.ts';
import { createFonts } from '../src/core/fonts.ts';
import { faceWeight, localFamilies } from '../src/shared/font-family.ts';
import { BUNDLED_INTER, astroFonts, portableFamily } from '../src/core/code/astro-fonts.ts';
import { workspaceMetadataDir } from '../src/core/workspace/metadata.ts';
import type { PromotePlan } from '../src/shared/code.ts';

async function freePort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return port;
}

// QA North Pier: rich text and hidden nodes reported "Arial fell back to ;" while plain text with the same family passed.
it('reads rendered fonts through rich text and never reports an empty fallback', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'chort-font-fallback-'));
  let app: Awaited<ReturnType<typeof createApplication>> | undefined;
  try {
    app = await createApplication({ workspace, port: await freePort() });
    const file = (await app.files.create('Fonts')).file;
    const entry = await app.open.get(file);
    const page = Object.keys(entry.store.snapshot().pages)[0];
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    const board = (await entry.store.commit(human, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '400px'], ['height', '400px'], ['background-color', '#fff']] }] } })).created[0];
    const text = (name: string, family: string, html: string, extra: [string, string][] = []) => ({ type: 'text' as const, name, text: html, styles: [['font-family', family], ['font-size', '16px'], ['color', '#000'], ...extra] as [string, string][] });
    const [plain, rich, missing, override] = (await entry.store.commit(human, crypto.randomUUID(), { name: 'insertNodes', args: { parent: board, nodes: [
      text('Plain', 'Arial', 'Week pass'),
      text('Rich', 'Arial', '<span>Week pass</span>'),
      text('Missing', 'chort Missing Family', '<span>Fallback</span>'),
      text('Override', 'chort Missing Family', '<span style="font-family: Arial">Inline</span>'),
    ] } })).created;
    const fontIssues = async () => (await app!.workers.get(file)!.check(board)).issues.filter(issue => issue.rule === 'missing-font');
    const issues = await fontIssues();
    const of = (id: string, list = issues) => list.filter(issue => issue.nodeId === id).map(issue => ({ message: issue.message, status: issue.status }));
    for (const issue of issues) expect(issue.message, JSON.stringify(issue)).not.toMatch(/fell back to\s*;/);
    // The same family renders the same way whether or not the text sits in a span.
    expect(of(rich)).toEqual(of(plain));
    expect(of(missing)).toEqual([{ message: expect.stringMatching(/^chort Missing Family fell back to \S/), status: undefined }]);
    // Only the family that paints text is verified; the node's own family paints nothing here.
    expect(of(override)).toEqual(of(plain));
    // A family switch checked straight away must read the new layout, not the previous family.
    for (const family of ['chort Missing Family', 'Arial', 'chort Missing Family']) {
      await app.registry.call('update_styles', { fileId: file, updates: [{ nodeIds: [plain], styles: { 'font-family': family } }] }, 'Codex');
      const after = of(plain, await fontIssues());
      if (family === 'Arial') expect(after).toEqual(of(rich));
      else expect(after).toEqual([{ message: expect.stringMatching(/^chort Missing Family fell back to \S/), status: undefined }]);
    }
  } finally { await app?.close(); await rm(workspace, { recursive: true, force: true }); }
}, 30000);

it('reads local face weights from their names', () => {
  expect(['Thin', 'ExtraLight', 'Light', 'Regular', 'Italic', 'Medium', 'SemiBold Italic', 'Demi Bold', 'Bold', 'ExtraBold', 'Black', 'Heavy', 'W 350'].map(faceWeight))
    .toEqual([100, 200, 300, 400, 400, 500, 600, 600, 700, 800, 900, 900, 400]);
  expect(localFamilies([{ family: 'Inter', style: 'Bold' }, { family: 'Inter', style: 'Regular' }, { family: 'Inter', style: 'Bold Italic' }]))
    .toEqual([{ family: 'Inter', weights: [400, 700], styles: ['Bold', 'Regular', 'Bold Italic'] }]);
});

it('gives every generated font-family a generic fallback of the same kind', () => {
  const out = (value: string, categories = new Map<string, string>()) => portableFamily(value, categories, { '--font-sans': 'DM Sans', '--font-book': 'Fraunces' });
  expect(out('var(--font-sans)')).toBe('var(--font-sans), sans-serif');
  expect(out('var(--font-book)', new Map([['fraunces', 'serif']]))).toBe('var(--font-book), serif');
  expect(out('Inter !important')).toBe('Inter, sans-serif !important');
  expect(out('Arial')).toBe('Arial, sans-serif');
  expect(out('"Instrument Serif"')).toBe('"Instrument Serif", serif');
  expect(out('Georgia')).toBe('Georgia, serif');
  expect(out('JetBrains Mono')).toBe('JetBrains Mono, monospace');
  expect(out('Lobster', new Map([['lobster', 'display']]))).toBe('Lobster, sans-serif');
  expect(out('Caveat', new Map([['caveat', 'handwriting']]))).toBe('Caveat, cursive');
  for (const kept of ['Inter, sans-serif', 'var(--font-display)', 'inherit', 'system-ui']) expect(out(kept)).toBe(kept);
});

it('self-hosts only cached files of redistributable fonts and never downloads', async () => {
  const bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32]);
  const file = (weight: number, style = 'normal', subset = 'latin') => ({ weight, style, subset, url: `/fonts/open-${subset}-${weight}-${style}.woff2` });
  const read = async (name: string) => { if (!/^open-latin-(?:400|700)-normal\.woff2$/.test(name)) throw Error('not cached: ' + name); return bytes; };
  const info = async (family: string) => {
    if (family === 'Open') return { family, source: 'catalogue' as const, weights: [400, 700], styles: ['normal'], category: 'sans-serif', license: { type: 'OFL-1.1', url: 'https://openfontlicense.org', attribution: 'Copyright Open Authors' }, files: [file(400, 'normal', 'cyrillic'), file(400), file(700)] };
    if (family === 'Closed') return { family, source: 'catalogue' as const, weights: [400], styles: ['normal'], license: { type: 'Commercial' }, files: [file(400)] };
    if (family === 'Arial') return { family, source: 'local' as const, weights: [400], styles: ['Regular'], files: [] };
    throw Error('Unknown font family: ' + family);
  };
  const result = await astroFonts([
    { family: 'Open', weights: ['400', '600'], styles: ['normal'], source: 'catalogue' },
    { family: 'Closed', weights: ['400'], styles: ['normal'], source: 'catalogue' },
    { family: 'Arial', weights: ['400'], styles: ['normal'], source: 'local' },
    { family: 'Nowhere', weights: ['400'], styles: ['normal'] },
    { family: 'sans-serif', weights: ['400'], styles: ['normal'] },
  ], { info, read } as any);
  expect([...result.files.keys()]).toEqual(['public/fonts/open-latin-400-normal.woff2', 'public/fonts/open-latin-700-normal.woff2', 'public/fonts/LICENSES.txt']);
  expect(result.css.match(/url\("([^"]+)"\)/g)).toEqual(['url("/fonts/open-latin-400-normal.woff2")', 'url("/fonts/open-latin-700-normal.woff2")']);
  expect(new TextDecoder().decode(result.files.get('public/fonts/LICENSES.txt'))).toContain('Open: OFL-1.1 (https://openfontlicense.org). Copyright Open Authors');
  expect(result.missing).toEqual(['Closed (licence Commercial)', 'Arial (installed on this computer only)', 'Nowhere']);
  expect(result.substituted).toEqual(['Open 600 uses the cached 700 file']);
});

it('reads real cached Fontsource files offline and names every face it cannot embed as drawn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chort-font-cache-'));
  try {
    const cache = join(workspaceMetadataDir(root), 'fonts');
    await mkdir(cache, { recursive: true });
    const url = (weight: number, style: string) => ({ url: { woff2: `https://cdn.jsdelivr.net/fontsource/fonts/instrument-serif@5.3.0/latin-${weight}-${style}.woff2` } });
    const entry = { id: 'instrument-serif', family: 'Instrument Serif', weights: [400, 700], styles: ['normal', 'italic'], defSubset: 'latin', category: 'serif', license: 'OFL-1.1' };
    await writeFile(join(cache, 'catalogue.json'), JSON.stringify([entry]));
    await writeFile(join(cache, 'instrument-serif.json'), JSON.stringify({ ...entry, variants: { 400: { normal: { latin: url(400, 'normal') }, italic: { latin: url(400, 'italic') } }, 700: { normal: { latin: url(700, 'normal') } } } }));
    await copyFile(new URL('../src/web/assets/fixture-fonts/instrument-serif-latin-400-normal.woff2', import.meta.url), join(cache, 'instrument-serif-latin-400-normal.woff2'));
    const offline = (async () => { throw Error('network used'); }) as unknown as typeof fetch;
    const fonts = createFonts({ root, fetch: offline, localFonts: async () => [{ family: 'Georgia' }] });
    const used = (weights: string[], styles: string[]) => [{ family: 'Instrument Serif', weights, styles, source: 'catalogue' }];
    const bold = await astroFonts(used(['700'], ['normal']), fonts);
    expect([...bold.files.keys()]).toEqual(['public/fonts/instrument-serif-latin-400-normal.woff2', 'public/fonts/LICENSES.txt']);
    expect(bold.css).toContain('font-weight: 400;');
    expect(bold.substituted).toEqual(['Instrument Serif 700 uses the cached 400 file']);
    expect(bold.missing).toEqual([]);
    const italic = await astroFonts(used(['400'], ['italic']), fonts);
    expect(italic.files.size).toBe(0);
    expect(italic.missing).toEqual(['Instrument Serif (no cached files)']);
    const both = await astroFonts(used(['400'], ['normal', 'italic']), fonts);
    expect(both.missing).toEqual(['Instrument Serif 400 italic (not cached)']);
    // Inter comes from the app's own bundle without asking the cache, which knows nothing of it here.
    const inter = await astroFonts([{ family: 'Inter', weights: ['300', '800'], styles: ['normal'] }], fonts, fileURLToPath(new URL('..', import.meta.url)));
    expect([...inter.files.keys()]).toEqual(['public/fonts/inter-latin-wght-normal.woff2', 'public/fonts/LICENSES.txt']);
    expect(inter.css).toContain('font-weight: 100 900;');
    expect([inter.missing, inter.substituted]).toEqual([[], []]);
    expect(new TextDecoder().decode(inter.files.get('public/fonts/LICENSES.txt'))).toContain('Inter: OFL-1.1 (https://openfontlicense.org). Copyright 2016 The Inter Project Authors');
    // Without the bundle Inter is an ordinary family: here neither cached nor known, so it is reported.
    expect((await astroFonts([{ family: 'Inter', weights: ['400'], styles: ['normal'] }], fonts, root)).missing).toEqual(['Inter']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('packages the bundled Inter files for the desktop app', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const entry = pkg.build.extraResources.find((resource: { from: string }) => resource.from === BUNDLED_INTER);
  expect(entry).toEqual({ from: BUNDLED_INTER, to: BUNDLED_INTER, filter: ['inter-latin-wght-normal.woff2', 'inter-latin-wght-italic.woff2'] });
  for (const name of entry.filter) await expect(readFile(new URL(`../${BUNDLED_INTER}/${name}`, import.meta.url))).resolves.toBeTruthy();
});

// QA North Pier: generated Astro wrote bare "font-family: Arial", so a site without Arial rendered Times, and fonts were left to the agent.
it('creates a new Astro project with self-hosted cached fonts and generic fallbacks', async () => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'chort-astro-fonts-')));
  let app: Awaited<ReturnType<typeof createApplication>> | undefined;
  try {
    app = await createApplication({ workspace, port: await freePort() });
    // Seed the font cache as the Draft leaves it, so nothing is fetched.
    const cache = join(workspaceMetadataDir(workspace), 'fonts');
    await mkdir(cache, { recursive: true });
    const entry = { id: 'instrument-serif', family: 'Instrument Serif', weights: [400], styles: ['normal'], defSubset: 'latin', category: 'serif', license: 'OFL-1.1' };
    await writeFile(join(cache, 'catalogue.json'), JSON.stringify([entry]));
    await writeFile(join(cache, 'instrument-serif.json'), JSON.stringify({ ...entry, license: 'OFL-1.1',
      variants: { 400: { normal: { latin: { url: { woff2: 'https://cdn.jsdelivr.net/fontsource/fonts/instrument-serif@5.3.0/latin-400-normal.woff2' } } } } } }));
    const fixture = new URL('../src/web/assets/fixture-fonts/instrument-serif-latin-400-normal.woff2', import.meta.url);
    await copyFile(fixture, join(cache, 'instrument-serif-latin-400-normal.woff2'));
    const canvas = (await app.files.create('Fonts')).file;
    const doc = await app.open.get(canvas);
    const page = Object.keys(doc.store.snapshot().pages)[0];
    const [board] = (await doc.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'seed', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Ticket', styles: [['width', '400px'], ['height', '200px'], ['font-family', 'Arial'], ['display', 'flex'], ['flex-direction', 'column']],
      children: [{ type: 'text', name: 'Title', tag: 'h1', styles: [['font-family', 'Instrument Serif'], ['font-size', '32px']], text: 'Harbor Island' }, { type: 'text', name: 'Fare', tag: 'p', styles: [['font-size', '16px']], text: 'Adult $21' },
        // Inter is not in the font cache: the app's own bundled variable Inter covers every weight and italic.
        { type: 'text', name: 'Note', tag: 'p', styles: [['font-family', 'Inter'], ['font-weight', '600'], ['font-size', '14px']], text: 'Departs <em style="font-style: italic">hourly</em>' },
        // No italic Instrument Serif file is cached: it is named, never silently swapped for the upright one.
        { type: 'text', name: 'Kicker', tag: 'p', styles: [['font-family', 'Instrument Serif'], ['font-style', 'italic'], ['font-size', '14px']], text: 'Ferry' }] }] } })).created;
    const args = { sourceFile: canvas, nodeIds: [board], framework: 'astro', name: 'Fonts' };
    // The first listing of installed fonts can take seconds on a busy machine; the plan names them, so its id changes once they are known.
    await vi.waitFor(async () => expect((await app!.api('fonts.list', {})).body).toContainEqual(expect.objectContaining({ source: 'local' })), { timeout: 30_000, interval: 250 });
    const plan = (await app.api('code/promote-preview', args)).body as PromotePlan;
    expect(plan.assets).toContainEqual({ path: 'public/fonts/instrument-serif-latin-400-normal.woff2', bytes: expect.any(Number), state: 'copy' });
    expect(plan.assets).toContainEqual({ path: 'public/fonts/inter-latin-wght-normal.woff2', bytes: expect.any(Number), state: 'copy' });
    expect(plan.assets).toContainEqual({ path: 'public/fonts/inter-latin-wght-italic.woff2', bytes: expect.any(Number), state: 'copy' });
    expect(plan.warnings.find(warning => warning.startsWith('Fonts not embedded'))).toMatch(/^Fonts not embedded: Arial(?: \(installed on this computer only\))?, Instrument Serif 400 italic \(not cached\)\. Load them in the site; each falls back to a generic family\.$/); // Arial depends on the machine
    expect(plan.warnings.join('\n')).not.toMatch(/\bInter\b/);
    const cached = join(cache, 'instrument-serif-latin-400-normal.woff2');
    const changed = await readFile(fixture);
    changed[changed.length - 1] ^= 1;
    await writeFile(cached, changed);
    const revised = (await app.api('code/promote-preview', args)).body as PromotePlan;
    expect(revised.assets).toEqual(plan.assets);
    expect(revised.id).not.toBe(plan.id);
    await copyFile(fixture, cached);
    const { file } = (await app.api('code/promote', { ...args, expect: plan.id })).body as { file: string };
    const read = (path: string) => readFile(join(workspace, file, path));
    expect(await read('public/fonts/instrument-serif-latin-400-normal.woff2')).toEqual(await readFile(fixture));
    const notices = (await read('public/fonts/LICENSES.txt')).toString();
    expect(notices).toMatch(/Instrument Serif: OFL-1.1.*Copyright/i);
    expect(notices).toContain('Inter: OFL-1.1 (https://openfontlicense.org). Copyright 2016 The Inter Project Authors');
    expect(notices).toContain('SIL OPEN FONT LICENSE Version 1.1');
    for (const style of ['normal', 'italic']) expect(await read(`public/fonts/inter-latin-wght-${style}.woff2`)).toEqual(await readFile(new URL(`../node_modules/@fontsource-variable/inter/files/inter-latin-wght-${style}.woff2`, import.meta.url)));
    const tokens = (await read('src/styles/tokens.css')).toString();
    expect(tokens).toContain('font-family: "Inter";\n  font-style: italic;\n  font-weight: 100 900;');
    expect((await read('src/styles/tokens.css')).toString()).toMatch(/^@font-face \{\n  font-family: "Instrument Serif";[^}]*src: url\("\/fonts\/instrument-serif-latin-400-normal\.woff2"\) format\("woff2"\);\n\}/);
    const component = (await read('src/components/chort/ticket/Ticket.astro')).toString();
    const families = [...component.matchAll(/font-family:\s*([^;]+);/g)].map(match => match[1].replace(/\s+/g, ' '));
    expect(families).toEqual(['Arial, sans-serif', 'Instrument Serif, serif', 'Inter, sans-serif', 'Instrument Serif, serif']);
  } finally { await app?.close(); await rm(workspace, { recursive: true, force: true }); }
}, 60000);

// QA North Pier: get_font_family_info said "Unknown font family: Arial" when the browser could not list installed fonts.
it('says a family is unconfirmed rather than unknown when installed fonts cannot be listed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chort-font-info-'));
  try {
    const catalogue = async () => new Response(JSON.stringify([{ id: 'inter', family: 'Inter', weights: [400], styles: ['normal'], defSubset: 'latin' }]));
    await expect(createFonts({ root, fetch: catalogue as typeof fetch }).info('Arial')).rejects.toThrow(/^Unknown font family: Arial \(installed fonts could not be listed/);
    await expect(createFonts({ root, fetch: catalogue as typeof fetch, localFonts: async () => [{ family: 'Georgia' }] }).info('Arial')).rejects.toThrow(/^Unknown font family: Arial$/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
