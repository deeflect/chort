import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { astroFonts, BUNDLED_INTER } from '../src/core/code/astro-fonts.ts';
import { astroSource } from '../src/core/code/astro-source.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { validate } from '../src/core/doc/validate.ts';
import { buildByParent, inspectBoard } from '../src/core/handoff.ts';
import type { Doc } from '../src/shared/types.ts';

function draft() {
  const doc = emptyDoc();
  doc.nextId = 5;
  doc.pages.p1 = { id: 'p1', name: 'Home', order: 'a', background: '#fff' };
  doc.nodes.n1 = { id: 'n1', parent: 'p1', name: 'Board', type: 'frame', order: 'a', styles: [['width', '960px'], ['height', '640px']] };
  doc.nodes.n2 = { id: 'n2', parent: 'n1', name: 'Button', type: 'frame', order: 'a', component: true, tag: 'button', styles: [['font-family', 'Inter']] };
  doc.nodes.n3 = { id: 'n3', parent: 'n2', name: 'Label', type: 'text', order: 'a', tag: 'span', text: 'Save', styles: [] };
  return doc;
}

async function inspect(doc: Doc) {
  validate(doc);
  const result = await inspectBoard(doc, buildByParent(doc), 'n1', undefined, 'offline', async () => undefined, async () => 'catalogue');
  return [...result.fonts.values()];
}

it('ships the Inter italic file behind a hover rule only when that face is used', async () => {
  const doc = draft();
  doc.nodes.n3.states = { hover: [['font-style', 'italic']] };
  const output = astroSource(doc, 'n1', 'home', { n3: { text: 'Save' } });
  expect(output.shared.map(part => part.source).join('\n')).toMatch(/:hover,[^{]+\{\s*font-style: italic;/);
  const bundled = await astroFonts(await inspect(doc), undefined, process.cwd());
  const file = 'inter-latin-wght-italic.woff2';
  expect(bundled.files.has('public/fonts/' + file)).toBe(true);
  expect(bundled.files.get('public/fonts/' + file)).toEqual(await readFile(BUNDLED_INTER + '/' + file));
  expect(bundled.css).toMatch(/font-style: italic;[^}]+inter-latin-wght-italic\.woff2/);
  expect(bundled.missing).toEqual([]);

  doc.nodes.n3.states = { hover: [['color', 'red']] };
  const plain = await astroFonts(await inspect(doc), undefined, process.cwd());
  expect([...plain.files.keys()]).toEqual(['public/fonts/inter-latin-wght-normal.woff2', 'public/fonts/LICENSES.txt']);
});

const cache: NonNullable<Parameters<typeof astroFonts>[1]> = {
  info: async family => ({ family, source: 'catalogue', weights: [400, 700], styles: ['normal', 'italic'],
    license: { type: 'OFL-1.1', attribution: 'Example Authors' },
    files: [400, 700].map(weight => ({ weight, style: 'normal', subset: 'latin', url: '/fonts/' + weight + '.woff2' })) }),
  read: async () => Buffer.from('cached'),
};

it.each(['initial', 'normal'])('bundles the regular face when hover resets style and weight to %s', async reset => {
  const doc = draft();
  doc.nodes.n2.styles = [['font', 'italic 700 16px Inter']];
  doc.nodes.n3.states = { hover: [['font-style', reset], ['font-weight', reset]] };
  const output = astroSource(doc, 'n1', 'home', { n3: { text: 'Save' } });
  const source = output.shared.map(part => part.source).join('\n');
  expect(source).toContain('font-style: ' + reset + ';');
  expect(source).toContain('font-weight: ' + reset + ';');
  const used = await inspect(doc);
  const inter = await astroFonts(used, undefined, process.cwd());
  expect(inter.files.has('public/fonts/inter-latin-wght-normal.woff2')).toBe(true);
  expect(inter.files.has('public/fonts/inter-latin-wght-italic.woff2')).toBe(true);
  expect(inter.missing).toEqual([]);
  expect(used[0].weights).toEqual(['400', '700']);
});

it('ships both cached weights when only hover uses the initial weight', async () => {
  const doc = draft();
  doc.nodes.n2.styles = [['font', 'bold 16px Example']];
  doc.nodes.n3.states = { hover: [['font-weight', 'initial']] };
  const result = await astroFonts(await inspect(doc), cache);
  expect([...result.files.keys()]).toEqual(['public/fonts/400.woff2', 'public/fonts/700.woff2', 'public/fonts/LICENSES.txt']);
  expect(result.missing).toEqual([]);
});

it.each(['inherit', 'unset', 'revert', 'revert-layer'])('uses the parent face for %s on a label with its own base font', async reset => {
  const doc = draft();
  doc.nodes.n2.styles = [['font-style', 'italic'], ['font-weight', 'bold']];
  doc.nodes.n3.styles = [['font', '16px Inter']];
  doc.nodes.n3.states = { hover: [['font-style', reset], ['font-weight', reset]] };
  expect((await inspect(doc))[0].faces).toEqual([['400', 'normal'], ['700', 'italic']]);
});

it('matches inherited state declarations with the same state on text and keeps exact weight/style pairs', async () => {
  const doc = draft();
  doc.tokens['--emphasis'] = 'italic';
  doc.nodes.n2.styles = [['font-family', 'Example']];
  doc.nodes.n2.states = { hover: [['font-style', 'var(--emphasis)']] };
  doc.nodes.n3.states = { hover: [['font-weight', 'bold']] };
  const used = await inspect(doc);
  const result = await astroFonts(used, cache);
  expect(result.missing).toEqual(['Example 700 italic (not cached)']);
  expect([...result.files.keys()]).toEqual(['public/fonts/400.woff2', 'public/fonts/LICENSES.txt']);
  expect(result.substituted).toEqual([]);
});

it('respects child overrides and applies inherited custom states to inline runs', async () => {
  const doc = draft();
  doc.nodes.n2.states = { featured: [['font', 'italic 700 14px Other']] };
  doc.nodes.n3.styles = [['font-style', 'normal']];
  doc.nodes.n3.text = 'Save <span style="font-family: Accent">now</span>';
  const fonts = await inspect(doc);
  expect(fonts.find(f => f.family === 'Other')).toMatchObject({ styles: ['normal'], weights: ['700'] });
  expect(fonts.find(f => f.family === 'Accent')).toMatchObject({ styles: ['normal'], weights: ['400', '700'] });
  expect(fonts.find(f => f.family === 'Inter')).toMatchObject({ styles: ['normal'], weights: ['400'] });
});

it('keeps same-named states independent across nested components while inheriting their fonts', async () => {
  const doc = draft();
  doc.nodes.n2.states = { featured: [['font-style', 'italic']] };
  doc.nodes.n4 = { id: 'n4', parent: 'n2', name: 'Badge', type: 'frame', component: true, order: 'a', styles: [] };
  doc.nodes.n3.parent = 'n4';
  doc.nodes.n3.states = { featured: [['font-family', 'Headline']] };
  const fonts = await inspect(doc);
  expect(fonts.find(f => f.family === 'Inter')?.styles).toEqual(['normal', 'italic']);
  expect(fonts.find(f => f.family === 'Headline')?.styles).toEqual(['normal', 'italic']);
});
