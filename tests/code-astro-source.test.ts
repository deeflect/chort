import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { transform } from '@astrojs/compiler-rs';
import astro from '@astrojs/vite-plugin-astro';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import { borderBox } from '../src/core/code/astro-box.ts';
import { astroSource } from '../src/core/code/astro-source.ts';
import { withReviewBrowser } from '../src/core/worker/code-board.ts';
import type { Doc, Node } from '../src/shared/types.ts';

function draft(...children: Node[]): Doc {
  const root: Node = { id: 'root', type: 'frame', name: 'Menu', parent: 'page', order: 'a', theme: 'dark',
    styles: [['position', 'absolute'], ['top', '50px'], ['left', '70px'], ['width', '960px'], ['height', '600px'], ['background', 'var(--paper)']] };
  return { schema: 2, nextId: 20, pages: {}, dividers: {}, comments: {}, tokens: { '--paper': 'white' }, tokenMeta: {}, themes: { dark: { '--paper': 'black' } },
    nodes: Object.fromEntries([root, ...children].map(n => [n.id, n])) };
}
const layer = (id: string, fields: Partial<Node> = {}): Node =>
  ({ id, name: id, parent: 'root', order: id, type: 'frame', styles: [], ...fields });
const image = 'assets/' + 'a'.repeat(64) + '.png';

async function render(result: ReturnType<typeof astroSource>) {
  const root = await mkdtemp(join(process.cwd(), '.astro-source-'));
  try {
    for (const [file, source] of [['src/pages/index.astro', result.page], ['src/styles/chort/menu.css', ':root { --paper: white }'], ...result.files,
      ...result.shared.map(item => [item.path, item.source])]) {
      if (file.endsWith('.astro')) {
        const output = transform(source, { filename: file });
        expect(output.diagnostics, file).toEqual([]);
        expect(output.scripts).toEqual([]);
        expect(output.hydratedComponents).toEqual([]);
      }
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), source);
    }
    const server = await createServer({ root, configFile: false, envDir: false, plugins: [astro()], logLevel: 'silent',
      server: { middlewareMode: true, watch: null, hmr: false }, ssr: { noExternal: true }, optimizeDeps: { noDiscovery: true, include: [] } });
    try {
      const page = await server.ssrLoadModule('/src/pages/index.astro');
      const runtime = await server.ssrLoadModule('@astrojs/runtime');
      return await runtime.renderToString(page.default, { request: new Request('http://localhost/') }) as string;
    } finally { await server.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}

it('compiles and renders ordered, typed Astro instances, scoped state rules and local assets without hydration', async () => {
  const cards = ['b', 'a'].flatMap(id => [
    layer(id, { name: 'Special ' + id, source: 'main', tag: 'button', styles: [['display', 'flex']], states: { pressed: [['opacity', '0.5']], focus: [['outline-color', 'red']] } }),
    layer(id + '1', { name: 'Label', parent: id, tag: 'span', type: 'text', text: 'raw', states: { hover: [['color', 'var(--paper)']] } }),
    layer(id + '2', { name: 'Photo', parent: id, type: 'image', src: image, alt: 'Photo ' + id, styles: [['width', '40px']] }),
  ]);
  const doc = draft(...cards, layer('main', { name: 'Dish card', component: true, parent: 'page' }),
    layer('heading', { type: 'text', tag: 'h1', text: 'raw', name: 'Heading', order: 'A' }));
  const sanitized = { a1: { text: 'Ramen' }, b1: { text: 'Curry &amp; rice' }, heading: { text: 'Today' } };
  const result = astroSource(doc, 'root', 'menu', sanitized);
  expect(astroSource(doc, 'root', 'menu', sanitized)).toEqual(result);
  expect(result.warnings).toEqual([expect.stringContaining('"Dish card" with overrides stay page components'),
    'Buttons with no action: "Special a", "Special b". Wire each one in source before publishing.']);
  expect(result.page).toContain('import "../styles/chort/menu.css"');
  const layout = result.shared.find(item => item.key === 'layout')!;
  expect(result.page).toContain('<Layout title={"Menu"}>');
  expect(layout.source).toContain('prefers-reduced-motion: reduce');
  expect(layout.source).toContain(':focus-visible');
  const files = Object.fromEntries(result.files);
  const card = files['src/components/chort/menu/DishCard.astro'], menu = files['src/components/chort/menu/Menu.astro'];
  expect(result.files).toHaveLength(2);
  expect(card).toContain('interface Props {\n  label: string;\n  photoSrc: string;\n  photoAlt: string;');
  expect(card).toContain('.dish-card:is(:hover, [data-state="hover"]) .label');
  expect(card).toContain('color: var(--paper);');
  expect(card.indexOf(':focus-visible')).toBeLessThan(card.indexOf(':active'));
  // Copies that do not mirror their main stay page-local; repeated calls become one typed list.
  expect(menu).toContain('import DishCard from "./DishCard.astro"');
  expect(menu).toContain('] satisfies ComponentProps<typeof DishCard>[];');
  expect(menu).toContain('  {dishCards.map((item) => (\n    <DishCard {...item} />\n  ))}');
  expect(menu).toContain('max-width: 100%');
  expect(menu).toContain('width: 960px');
  expect(menu).toContain('height: 600px');
  expect(menu).not.toMatch(/absolute|top:|left:/);
  const html = await render(result);
  expect(html).toMatch(/<main [^>]*data-theme="dark"[^>]*>\s*<h1[^>]*>Today<\/h1>/);
  expect(html).toMatch(/<button\b[^>]*>\s*<span[^>]*>Ramen<\/span>[\s\S]*Photo a[\s\S]*Curry &amp; rice[\s\S]*Photo b/);
  expect(html).toContain(`src="/${image}"`);
  expect(html).not.toMatch(/<script|astro-island|raw/);
});

it('keeps template syntax inert in text, rich markup, SVG and attributes through a real Astro render', async () => {
  const attack = '"}\n---\n{throw Error("executed")} ` ${boom}';
  const doc = draft(layer('a', { type: 'text', tag: 'p' }), layer('b', { type: 'text' }),
    layer('c', { type: 'svg', styles: [['width', '24px'], ['height', '24px']] }),
    layer('d', { type: 'text', tag: 'input', placeholder: attack + '"><script>' }),
    layer('e', { styles: [['background', `url('${image}') center/cover`]] }),
    ...['f', 'g'].flatMap(id => [layer(id, { name: 'Row' }), layer(id + '1', { type: 'text', name: 'Cell', parent: id })]));
  doc.nodes.root.name = '</title><script>boom</script>' + attack;
  const result = astroSource(doc, 'root', 'menu', { a: { text: attack }, b: { text: '<b>{boom}</b><br><span style="color:red">A &amp; B</span>' },
    c: { svg: '<svg viewBox="0 0 24 24"><title>{boom}</title><path fill="currentColor" d="M0 0L10 10"/></svg>' }, f1: { text: attack }, g1: { text: '$14 \u2028' } });
  const menu = result.files.at(-1)![1];
  expect(menu).toMatch(/^const rows = \[$/m);
  expect(menu).toContain(`url("/${image}")`);
  expect(menu).toContain('.c > svg');
  const html = await render(result);
  expect(html).toContain('&#123;boom&#125;');
  expect(html).toContain('A &amp; B');
  expect(html).toContain('throw Error');
  expect(html).toContain('$14');
  expect(html).toContain('&lt;/title&gt;&lt;script&gt;boom&lt;/script&gt;');
  // Astro escapes quotes in attribute values, leaving angle brackets inside the quoted value.
  expect(html).toMatch(/placeholder="[^"]*&quot;><script>"/);
  expect(html.replace(/placeholder="[^"]*"/, '')).not.toContain('<script>');
});

it('extracts matching sibling structures and keeps overrides, picked states and inherited themes distinct', () => {
  const doc = draft(...['a', 'b', 'c'].flatMap(id => [
    layer(id, { name: 'Feature', tag: 'article', styles: [['color', id === 'c' ? 'blue' : 'red']] }),
    layer(id + '1', { type: 'text', name: 'Title', parent: id }),
  ]));
  const result = astroSource(doc, 'root', 'menu', { a1: { text: 'Alpha' }, b1: { text: 'Beta' }, c1: { text: 'Gamma' } });
  expect(result.files).toHaveLength(2);
  expect(result.files[1][1]).toContain('const features = [{ title: "Alpha" }, { title: "Beta" }] satisfies ComponentProps<typeof Feature>[];');
  expect(result.files[1][1]).toContain('color: blue');
  doc.nodes.a.component = true;
  doc.nodes.a.state = 'pressed';
  doc.nodes.a1.states = { pressed: [['color', 'green']] };
  const picked = astroSource(doc, 'a', 'menu', { a1: { text: 'Alpha' } }), selected = picked.files[0][1];
  expect(picked.page).toContain('<Feature title={"Alpha"} state={"pressed"} />');
  expect(selected).toContain('state?: "pressed";');
  expect(selected).toContain('data-theme="dark" data-state={state}');
  expect(selected).toContain('.feature:is(:active, [data-state="pressed"]) .title {\n    color: green;');
  const label = astroSource(doc, 'a1', 'menu', { a1: { text: 'Alpha' } }).files[0][1];
  expect(label).toContain('data-theme="dark"');
  expect(label).toContain('color: green');
});

it('keeps native video controls and reports static fallbacks without scripting', async () => {
  const doc = draft(layer('a', { type: 'video', src: '/' + image.replace('png', 'mp4'), video: { muted: true, loop: true, autoplay: true } }),
    layer('b', { shader: { kind: 'mesh', colors: ['#ffffff', '#000000'], scale: 1, speed: 1 } }), layer('c', { tag: 'a' }));
  const result = astroSource(doc, 'root', 'menu', {});
  expect(result.warnings).toHaveLength(3);
  const html = await render(result);
  expect(html).toContain('linear-gradient(');
  expect(html).toMatch(/<video [^>]*controls[^>]*muted[^>]*loop/);
  expect(html).not.toMatch(/autoplay|<script/);
});

it('stops on unsafe template, CSS, markup and asset inputs before returning files', () => {
  const generate = (fields: Partial<Node>, text?: string, svg?: string) =>
    astroSource(draft(layer('a', fields)), 'root', 'menu', { a: { text, svg } });
  expect(() => astroSource(draft(), 'root', '../bad', {})).toThrow();
  for (const tag of ['script', 'Component', 'style', 'slot', 'p onload="boom"']) expect(() => generate({ tag })).toThrow(/tag/);
  for (const value of ['red; } body { color: red', '</style><script>', 'url(https://example.org/x)', 'url( /assets/../file )',
    'url(var(--unsafe))', 'u\\72l(evil)', 'image-set("file" 2x)', 'red/*', 'foo)', '"bad', '${boom}', 'red\n---']) {
    expect(() => generate({ styles: [['color', value]] }), value).toThrow();
    expect(() => generate({ states: { hover: [['color', value]] } }), value).toThrow();
  }
  expect(() => generate({ styles: [['x:</style>', 'red']] })).toThrow();
  expect(() => generate({ states: { '"]{}': [] } })).toThrow();
  for (const src of ['https://example.org/pic', 'assets/../../file', 'javascript:boom()', '//' + image]) expect(() => generate({ type: 'image', src })).toThrow();
  for (const text of [undefined, '<script>bad()</script>', '<span onload="bad">hi</span>', '<b>{boom}</b><Foo />', '<span style="color:red; background:url(evil)">x</span>'])
    expect(() => generate({ type: 'text' }, text)).toThrow();
  for (const svg of [undefined, '<svg onload="boom" />', '<svg><foreignObject /></svg>', '<svg><path fill="url(https://example.org)" /></svg>', '<svg><g {...boom}/></svg>'])
    expect(() => generate({ type: 'svg' }, undefined, svg)).toThrow();
});

it('keeps plain MCP text edits as typed props of one shared component on every page, and styled text as markup', async () => {
  // set_text_content stores plain edits as a bare <span>, with $ and & encoded by the sanitizer.
  const fare = (id: string, parent: string, over: boolean, source?: [string, string]): Node[] => [
    layer(id, { name: 'Fare', parent, ...source ? { source: 'fare' } : { component: true }, styles: [['display', 'flex']] }),
    layer(id + 'l', { name: 'Adult', type: 'text', tag: 'span', text: 'Adult', parent: id, ...source && { source: source[0], ...over && { over: ['@text'] } } }),
    layer(id + 'p', { name: '$18', type: 'text', tag: 'span', text: '<span>$21</span>', parent: id, ...source && { source: source[1], ...over && { over: ['@text'] } } }),
  ];
  const main = fare('fare', 'page', false), from: [string, string] = ['farel', 'farep'];
  const doc = draft(...main, ...fare('a', 'root', true, from), ...fare('b', 'root', true, from),
    layer('gate', { name: 'Gate' }), layer('g1', { name: 'Boarding', type: 'text', tag: 'span', text: 'Boarding', parent: 'gate' }),
    layer('g2', { name: 'Gate 6', type: 'text', tag: 'span', text: 'Gate 6', parent: 'gate' }),
    layer('drinks', { name: 'Drinks', parent: 'page' }), ...fare('c', 'drinks', false, from), ...fare('d', 'drinks', true, from));
  const sanitized = { farel: { text: 'Adult' }, farep: { text: '<span>$21</span>' }, al: { text: '<span>Youth</span>' }, ap: { text: '<span>&#36;9</span>' },
    bl: { text: '<span>Kids &amp; teens</span>' }, bp: { text: '<span>$5</span>' }, g1: { text: 'Boarding' }, g2: { text: 'Gate 6' },
    cl: { text: 'Adult' }, cp: { text: '<span>$21</span>' }, dl: { text: 'Senior' }, dp: { text: '<span style="color: red">$7</span>' } };
  const menu = astroSource(doc, 'root', 'menu', sanitized, undefined, { origin: 'Tickets.chort' });
  const drinks = astroSource(doc, 'drinks', 'drinks', sanitized, undefined, { origin: 'Tickets.chort' });
  const shared = (result: typeof menu) => result.shared.find(item => item.name === 'Fare')!;
  expect(menu.warnings).toEqual([]);
  expect(menu.files.map(([path]) => path)).toEqual(['src/components/chort/menu/Menu.astro']);
  expect(shared(menu).props).toEqual(['label', 'price']);
  expect(shared(drinks).source).toBe(shared(menu).source);
  expect(shared(menu).source).toContain('<span>{label}</span>\n  <span>{price}</span>');
  const page = menu.files[0][1];
  expect(page).toContain('const fares = [\n  { label: "Youth", price: "$9" },\n  { label: "Kids & teens", price: "$5" },\n] satisfies ComponentProps<typeof Fare>[];');
  expect(page).toContain('<span>{gateLabel}</span>\n    <span>{gateValue}</span>');
  // Styled text is intentional markup, so only that instance becomes a page component.
  expect(drinks.files.map(([path]) => path)).toEqual(['src/components/chort/drinks/Fare2.astro', 'src/components/chort/drinks/Drinks.astro']);
  expect(drinks.files[0][1]).toContain('<span style="color: red">&#36;7</span>');
  expect(drinks.files[1][1]).toContain('<Fare label={"Adult"} price={"$21"} />');
  expect(drinks.warnings).toEqual([expect.stringContaining('"Fare" with overrides stay page components')]);
  const html = await render(menu);
  expect(html).toMatch(/>Youth<\/span>\s*<span[^>]*>\$9<\/span>[\s\S]*>Kids &amp; teens<\/span>\s*<span[^>]*>\$5<\/span>/);
  expect(html).not.toMatch(/<span>(Youth|\$)/);
});

it('lays out padded boards, repeated children, buttons and icons in a browser as the Draft does, at desktop and phone widths', async () => {
  const doc = draft(layer('wrap', { name: 'Frame', styles: [['display', 'flex'], ['gap', '8px'], ['padding', '12px']] }),
    ...['a', 'b'].flatMap(id => [layer(id, { name: 'Frame', parent: 'wrap', styles: [['flex', '1'], ['padding', '4px']] }),
      layer(id + '1', { type: 'text', name: id, text: id, parent: id })]),
    layer('go', { name: 'Trip details', tag: 'button', styles: [['display', 'flex'], ['align-items', 'center'], ['gap', '6px'], ['font-size', '20px']] }),
    layer('go1', { type: 'text', name: 'Trip details', text: 'Trip details', parent: 'go' }),
    layer('go2', { type: 'svg', name: 'SVG', parent: 'go' }));
  doc.nodes.root.styles = [['width', '720px'], ['height', '200px'], ['padding', '32px'], ['border', '2px solid black'], ['display', 'flex'], ['flex-direction', 'column'], ['gap', '8px']];
  const svg = '<svg width="14" height="14" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" stroke="currentColor" fill="none"/></svg>';
  const result = astroSource(doc, 'root', 'menu', { a1: { text: 'Alpha' }, b1: { text: 'Beta' }, go1: { text: 'Trip details' }, go2: { svg } });
  const menu = result.files.at(-1)![1];
  expect(menu).toContain('width: 788px;\n    height: 268px;');
  expect(menu).toContain('box-sizing: border-box;');
  expect(menu).toContain('<div class="frame-2">');
  const html = await render(result);
  expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>)[\s\S])*<div/);
  await withReviewBrowser(async browser => {
    const tab = await browser.newPage();
    for (const width of [1280, 390]) {
      await tab.setViewport({ width, height: 600 });
      await tab.setContent(html);
      const layout = await tab.evaluate(() => {
        const box = (el: Element) => el.getBoundingClientRect();
        const main = document.querySelector('main')!, cards = [...document.querySelectorAll('main > div > div')];
        const icon = document.querySelector('button svg')!.parentElement!;
        return { page: document.documentElement.scrollWidth, main: [box(main).width, box(main).height],
          cards: cards.map(card => getComputedStyle(card).padding), icon: box(icon).height };
      });
      // The board keeps its Draft outer size where it fits and never scrolls sideways on a phone.
      expect(layout.main).toEqual([width === 1280 ? 788 : 390, 268]);
      expect(layout.page).toBe(width);
      // The page's own wrapper rules never reach the repeated child component's root.
      expect(layout.cards).toEqual(['4px', '4px']);
      // In a flex button the icon is a block, as on the Draft canvas, not text sitting on a baseline.
      expect(layout.icon).toBe(14);
    }
  });
}, 60_000);

it('folds board padding and borders into its sizes only when every value is certain', () => {
  expect(borderBox([['width', '720px'], ['height', '50%'], ['padding-inline', '1rem 8px'], ['border-top', 'thin solid red'], ['max-width', 'none']]))
    .toEqual([['width', 'calc(720px + 1rem + 8px)'], ['height', 'calc(50% + 1px)'], ['padding-inline', '1rem 8px'], ['border-top', 'thin solid red'], ['max-width', 'none'], ['box-sizing', 'border-box']]);
  expect(borderBox([['width', '100px'], ['border', '4px dashed red'], ['border-left-style', 'none']])).toContainEqual(['width', '104px']);
  for (const styles of [[['width', '10px'], ['border', '2px']], [['width', '10px']], [['width', '10px'], ['padding', '4px'], ['box-sizing', 'border-box']],
    [['height', '10px'], ['padding', '5% 0']], [['width', '10px'], ['border', 'var(--line)']], [['width', '10px'], ['padding', 'inherit']],
    [['width', '10px !important'], ['padding', '4px']], [['width', '10px'], ['padding', '4px !important']], [['width', '10px'], ['padding-foo', '4px']]] as [string, string][][])
    expect(borderBox(styles)).toEqual(styles);
  expect(borderBox([['width', '10px'], ['padding', '4px']], [['padding', '8px']])).toEqual([['width', '10px'], ['padding', '4px']]);
});

it('reflows a fixed board-sized flex wrapper without clipping its contents or changing the desktop split', async () => {
  const doc = draft(
    layer('shell', { styles: [['width','720px'], ['height','480px'], ['padding','32px'], ['box-sizing','border-box'], ['display','flex']] }),
    layer('ticket', { parent:'shell', styles: [['width','656px'], ['height','416px'], ['display','flex'], ['overflow','hidden']] }),
    layer('stub', { order:'a', parent:'ticket', styles: [['width','120px'], ['padding','16px'], ['display','flex'], ['flex-direction','column']] }),
    layer('panel', { parent:'ticket', styles: [['flex','1'], ['display','flex'], ['flex-direction','column'], ['padding','28px']] }),
    layer('row', { parent:'panel', styles: [['display','flex'], ['gap','12px']] }),
    ...['a','b','c'].map(id => layer(id, { parent:'row', type:'text', text:id, styles: [['min-width','100px'], ['height','150px']] })),
    layer('end', { order:'z', parent:'panel', type:'text', text:'Board', styles: [['margin-top','auto']] }));
  doc.nodes.root.styles = [['width','720px'], ['height','480px']];
  const html = await render(astroSource(doc, 'root', 'menu', {a:{text:'Time'}, b:{text:'Vessel'}, c:{text:'Class'}, end:{text:'Board'}}));
  await withReviewBrowser(async browser => {
    const tab = await browser.newPage();
    await tab.setContent(html);
    for (const width of [720, 390, 320]) {
      await tab.setViewport({width, height:480});
      const layout = await tab.evaluate(() => {
        const ticket = document.querySelector('main > div > div')!, [stub, panel] = ticket.children;
        return { width: document.documentElement.scrollWidth, left: panel.getBoundingClientRect().left,
          clipped: ticket.scrollHeight > ticket.clientHeight || ticket.scrollWidth > ticket.clientWidth,
          stub: stub.getBoundingClientRect().width };
      });
      expect(layout.width).toBe(width);
      expect(layout.clipped).toBe(false);
      if (width === 720) expect(layout).toMatchObject({left:184, stub:152});
    }
  });
}, 60_000);

it('ports an explicit collapsed body as a native disclosure, including an initially closed instance', async () => {
  const doc = draft(layer('info', { name:'Details toggle', component:true, tag:'div', styles:[['display','flex'], ['flex-direction','column'], ['gap','8px']], states:{collapsed:[['gap','0px']]} }),
    layer('label', { parent:'info', tag:'span', type:'text', text:'Trip details' }),
    layer('value', { parent:'info', tag:'span', type:'text', text:'Board early', states:{collapsed:[['display','none']]} }));
  const generate = () => astroSource(doc, 'root', 'menu', {label:{text:'Trip details'}, value:{text:'Board early'}});
  // A working disclosure is not reported as an inert control, whatever its name.
  expect(generate().warnings).toEqual([]);
  const open = await render(generate());
  doc.nodes.info.state = 'collapsed';
  const closed = await render(generate());
  await withReviewBrowser(async browser => {
    const tab = await browser.newPage();
    for (const html of [open, closed]) {
      await tab.setContent(html);
      expect(await tab.$('details > summary')).toBeTruthy();
      const visible = () => tab.evaluate(() => document.querySelector('details > span')!.checkVisibility());
      expect(await visible()).toBe(html === open);
      await tab.click('summary');
      expect(await visible()).toBe(html !== open);
      await tab.keyboard.press('Enter');
      expect(await visible()).toBe(html === open);
    }
  });
  delete doc.nodes.value.states;
  expect(generate().shared[0].source).not.toContain('<details');
}, 60_000);

it('uses scoped specificity for hover and preserves priority when a Draft base declaration requires it', async () => {
  const doc = draft(layer('card', { component:true, tag:'button', styles:[['color','red'], ['background','red !important']],
    states: {hover: [['color','blue'], ['background-color','blue']]}, type:'text', text:'Check'}));
  const result = astroSource(doc, 'root', 'menu', {card:{text:'Check'}});
  const source = result.shared.find(part => part.name === 'Card')!.source;
  expect(source).toContain('color: blue;');
  expect(source).toContain('background-color: blue !important;');
  const html = await render(result);
  await withReviewBrowser(async browser => {
    const tab = await browser.newPage();
    await tab.setContent(html);
    await tab.hover('button');
    expect(await tab.$eval('button', el => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]))
      .toEqual(['rgb(0, 0, 255)', 'rgb(0, 0, 255)']);
  });
}, 60_000);

it('flags a rounded action row with a trailing icon without inventing a destination or hidden content', () => {
  const row = (id: string, name: string, spread: string) => [
    layer(id, { name, styles: [['display', 'flex'], ['justify-content', spread], ['align-items', 'center'],
      ['border-radius', '24px'], ['background-color', 'var(--paper)']] }),
    layer(id + '1', { parent: id, type: 'text', tag: 'span', text: name }),
    layer(id + '2', { parent: id, type: 'svg', svg: '<svg viewBox="0 0 10 10"></svg>' }),
  ];
  const doc = draft(...row('a', 'Trip details', 'space-between'), ...row('b', 'Verified', 'center'));
  const result = astroSource(doc, 'root', 'menu', doc.nodes);
  expect(result.warnings).toEqual([expect.stringContaining('"Trip details"')]);
  expect(result.warnings.join(' ')).not.toContain('Verified');
  expect(result.files.flat().join(' ')).not.toMatch(/<(details|button|a)\b/);
});

it('keeps native disclosures, links and buttons valid, with phrasing-only content, and names inert controls', async () => {
  const icon = (id: string, fields: Partial<Node>, text: Partial<Node>) => [
    layer(id, { name: 'Icon', styles: [['display', 'flex'], ['gap', '2px']], ...fields }),
    layer(id + '1', { parent: id, type: 'text', tag: 'span', text: 'i', ...text })];
  const doc = draft(...icon('icon', { component: true, parent: 'page' }, {}),
    ...icon('block', { source: 'icon', order: 'a' }, { source: 'icon1' }),
    layer('go', { tag: 'button', name: 'Go', order: 'b' }), ...icon('gi', { source: 'icon', parent: 'go' }, { source: 'icon1' }),
    layer('more', { tag: 'details', name: 'More', order: 'c' }), layer('sum', { parent: 'more', tag: 'summary', name: 'Summary', order: 'a' }),
    layer('sum1', { parent: 'sum', type: 'text', tag: 'span', text: 'More', order: 'a' }),
    layer('sum2', { parent: 'sum', name: 'Chevron', order: 'b', styles: [['width', '8px'], ['height', '8px'], ['background', 'red']] }),
    layer('body', { parent: 'more', type: 'text', tag: 'p', text: 'Hidden', order: 'b' }),
    layer('empty', { tag: 'details', name: 'Empty', order: 'd' }), layer('empty1', { parent: 'empty', type: 'text', tag: 'summary', text: 'Empty' }),
    layer('home', { tag: 'a', name: 'Home', order: 'e' }), layer('home1', { parent: 'home', type: 'text', text: 'Home' }),
    layer('cta', { name: 'Buy CTA', order: 'f' }), layer('cta1', { parent: 'cta', name: 'Inner button' }),
    layer('card', { name: 'Card', order: 'g', styles: [['cursor', 'pointer']] }),
    layer('plain', { name: 'Fare', order: 'h', states: { hover: [['color', 'red']] } }));
  const text = Object.fromEntries(Object.values(doc.nodes).filter(node => node.type === 'text').map(node => [node.id, { text: node.text! }]));
  const result = astroSource(doc, 'root', 'menu', text, undefined, { origin: 'Pier.chort' });
  expect(result.warnings).toEqual([
    'Buttons with no action: "Go". Wire each one in source before publishing.',
    'Links with no destination: "Home". Add an href before publishing.',
    'Disclosures with no hidden content: "Empty". Add content after the summary in the Draft.',
    'Plain elements styled or named as controls: "Buy CTA", "Card". Make each a button or link in the Draft, or add its behavior in source.',
  ]);
  // A main used inside a button gets its own phrasing-only file; its block use elsewhere keeps the div.
  const icons = result.shared.filter(item => item.key.startsWith('Pier.chort#icon'));
  expect(icons.map(item => [item.key, item.name])).toEqual([['Pier.chort#icon', 'Icon'], ['Pier.chort#icon#inline', 'Icon2']]);
  expect(icons[0].source).toMatch(/^<div class:list/m);
  expect(icons[1].source).toMatch(/^<span class:list/m);
  const html = await render(result);
  for (const tag of ['button', 'summary']) expect(html, tag).not.toMatch(new RegExp(`<${tag}[^>]*>(?:(?!</${tag}>)[\\s\\S])*<div`));
  expect(html).toMatch(/<details[^>]*>\s*<summary[^>]*>[\s\S]*<\/summary>\s*<p[^>]*>Hidden<\/p>\s*<\/details>/);
  await withReviewBrowser(async browser => {
    const tab = await browser.newPage();
    await tab.setContent(html);
    const state = () => tab.evaluate(() => {
      const chevron = document.querySelector('summary > span:last-child')!.getBoundingClientRect();
      return { body: [...document.querySelectorAll('details p')].map(p => p.checkVisibility()), chevron: [chevron.width, chevron.height],
        icon: getComputedStyle(document.querySelector('button > span')!).display };
    });
    expect(await state()).toEqual({ body: [false], chevron: [8, 8], icon: 'flex' });
    await tab.click('details summary');
    expect((await state()).body).toEqual([true]);
  });
}, 60_000);

it('keeps shared component input placeholder props aligned when one instance overrides @placeholder and another omits it', async () => {
  const make = (firstPlaceholder?: string, secondPlaceholder?: string) => {
    const doc = draft(
      layer('field', { component: true, name: 'SearchBox', order: 'a' }),
      layer('inp', { parent: 'field', type: 'text', tag: 'input', name: 'Query', order: 'a' }),
      layer('lbl', { parent: 'field', type: 'text', tag: 'span', name: 'Hint', text: 'Default', order: 'b' }),
      layer('a', { source: 'field', name: 'First', order: 'b' }),
      layer('a_inp', { parent: 'a', source: 'inp', type: 'text', tag: 'input', name: 'Query', ...(firstPlaceholder !== undefined ? { placeholder: firstPlaceholder, over: ['@placeholder'] } : {}), order: 'a' }),
      layer('a_lbl', { parent: 'a', source: 'lbl', type: 'text', tag: 'span', name: 'Hint', text: 'Hint A', over: ['@text'], order: 'b' }),
      layer('b', { source: 'field', name: 'Second', order: 'c' }),
      layer('b_inp', { parent: 'b', source: 'inp', type: 'text', tag: 'input', name: 'Query', ...(secondPlaceholder !== undefined ? { placeholder: secondPlaceholder, over: ['@placeholder'] } : {}), order: 'a' }),
      layer('b_lbl', { parent: 'b', source: 'lbl', type: 'text', tag: 'span', name: 'Hint', text: 'Hint B', over: ['@text'], order: 'b' }),
    );
    const text = Object.fromEntries(Object.values(doc.nodes).filter(n => n.type === 'text' && n.tag !== 'input').map(n => [n.id, { text: n.text ?? '' }]));
    return astroSource(doc, 'root', 'menu', text, undefined, { origin: 'Search.chort' });
  };
  for (const [first, second] of [['Search…', undefined], [undefined, 'Search…']] as const) {
    const result = make(first, second);
    const html = await render(result);
    expect(html).toContain('placeholder="Search…"');
    expect(html).toContain('>Hint A<');
    expect(html).toContain('>Hint B<');
  }
});
