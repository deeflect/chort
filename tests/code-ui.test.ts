import { expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { manifestSchema, type Board } from '../src/shared/code.ts';
import { isCodePath } from '../src/shared/document-path.ts';
import {
  directEdit,
  fitCamera,
  flowLayout,
  flows,
  guardHeightMetric,
  layout,
  measuredHeight,
  referenceOverlay,
  resolveBoardHeights,
  sameAnchor,
  snapBoardDrag,
  warmBoards,
  zoomAt,
  zoomCameraAt,
  type Pick,
} from '../src/web/app/code/model.ts';
import { snapMove } from '../src/web/app/editor/logic.ts';
import { buildOutlineTree, OutlineTree } from '../src/web/app/code/OutlineTree.tsx';
// store.ts builds the off-DOM canvas at import; the cards only need openTab.
vi.mock('../src/web/app/editor/right/styles/ColourPicker.tsx', () => ({ ColourPicker: () => null }));
vi.mock('../src/web/app/editor/state.ts', () => ({ run: async () => true }));
vi.mock('../src/web/app/store.ts', () => ({ client: { socket: { onMessage: () => {} }, onCommit: () => {} }, openTab: () => {}, getUi: () => ({ manualEditing: false }), useUi: () => ({ manualEditing: false }) }));
vi.mock('../src/web/app/ui/glyph/Glyph.tsx', () => ({ Glyph: () => null, LiveGlyph: ({ fallback }: { fallback?: unknown }) => fallback ?? null }));
import { SystemComponentCard } from '../src/web/app/code/SystemComponentCard.tsx';
import { SystemElementCard } from '../src/web/app/code/SystemElementCard.tsx';
import { isSpecimenMode } from '../src/web/app/code/SystemView.tsx';
import { astroElements } from '../src/web/app/code/astro-elements.ts';
import { systemIssueCount } from '../src/web/app/code/Inspector.tsx';
import { nextAgentEscape } from '../src/web/app/code/CodeEditor.tsx';

const board = (id: string, group?: string): Board => ({
  id,
  name: id,
  group,
  module: 'hero.tsx',
  export: 'Hero',
  viewports: [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ],
});
it('routes only Code bundles and lays out one switchable frame per board in its flow', () => {
  expect(['X.chort', 'F/X.chort-code', 'X.aiui'].map(isCodePath)).toEqual([false, true, false]);
  const boards = [board('a', 'Shop'), board('b', 'Shop'), board('c')];
  expect([...flows(boards)].map(([name, bs]) => [name, bs.length])).toEqual([
    ['Shop', 2],
    ['Boards', 1],
  ]);
  const rows = layout(boards, { a: '390' }, 0.5);
  expect(rows).toHaveLength(3);
  expect(rows[0].x).toBe(0);
  expect(rows[1].x).toBeGreaterThan(rows[0].x + rows[0].width);
  expect(rows[2].x).toBeGreaterThan(rows[1].x + rows[1].width);
  expect(rows[0].y).toBe(rows[1].y);
  const tall = {
    ...boards[0],
    viewports: [
      { width: 390, height: 640 },
      { width: 390, height: 844 },
    ],
  };
  expect(layout([tall], { a: '390×640' }, 1)[0].size.height).toBe(640);
  expect(layout([tall], { a: '390×844' }, 1)[0].size.height).toBe(844);
  expect(rows[0]).toMatchObject({ width: 195, height: 422, size: { width: 390, height: 844 } });
  expect(warmBoards(rows, { scale: 0.5, x: 0, y: 0 }, 240, 360, 'c')).toEqual(['c', 'a']);
  expect(warmBoards(rows, { scale: 0.3, x: 0, y: 0 }, 800, 360, null)).toEqual([]);
  expect(warmBoards(rows, { scale: 0.3, x: 0, y: 0 }, 800, 360, null, id => id !== 'a')).toEqual(['a']); // no picture yet
  expect(zoomAt({ x: 10, y: 10, scale: 1 }, 50, 50, 0.5)).toEqual({ x: 30, y: 30, scale: 0.5 });
});
it('opens guarded literal editing or a composer on the same repeated source instance', () => {
  const pick: Pick = {
    boardId: 'b',
    source: 'Hero.tsx:2:3',
    instanceHint: 2,
    rect: { x: 2, y: 1, width: 3, height: 4 },
    tokens: {},
    styles: {},
  };
  expect(directEdit(pick, { editable: true, text: 'Hi', hash: 'abc' })).toEqual({ kind: 'text', text: 'Hi', hash: 'abc', pick });
  expect(directEdit(pick, { editable: false, text: 'Hi' })).toEqual({ kind: 'comment', pick });
  expect(sameAnchor(pick, { ...pick, instanceHint: 1 })).toBe(false);
});

it('builds component-first outline trees, supports full-height board overrides, and validates system elements', () => {
  const tree = buildOutlineTree([
    { source: 'boards/overview.board.tsx:10:5', tag: 'div', label: 'div', depth: 0, instanceHint: 0 },
    { source: 'ui/Button.tsx:18:5', tag: 'button', label: 'Lock forecast', depth: 1, instanceHint: 0 },
    { source: 'ui/Button.tsx:19:7', tag: 'span', label: 'Lock forecast', depth: 2, instanceHint: 0 },
  ]);
  expect(tree).toHaveLength(1);
  expect(tree[0].children[0]).toMatchObject({ isComponent: true, label: 'Button' });
  expect(tree[0].children[0].children[0]).toMatchObject({ isComponent: false, label: 'Lock forecast' });

  const expanded = layout([board('a', 'Runway')], {}, 1, { a: 2200 });
  expect(expanded[0].size.height).toBe(2200);

  const ok = manifestSchema.parse({
    version: 1,
    boards: [board('overview', 'Runway')],
    system: { elements: [{ id: 'button', name: 'Button', module: 'system/elements.tsx', export: 'ButtonElement', source: 'ui/Button.tsx' }] },
  });
  expect(ok.system?.elements).toHaveLength(1);
  expect(() =>
    manifestSchema.parse({
      version: 1,
      boards: [board('overview', 'Runway')],
      system: {
        elements: [
          { id: 'dup', name: 'A', module: 'system/elements.tsx', export: 'A' },
          { id: 'dup', name: 'B', module: 'system/elements.tsx', export: 'B' },
        ],
      },
    }),
  ).toThrow(/Duplicate system element ID/);
});

it('lays out parent/subpage trees left-to-right, stacks variants and All-flows swimlanes, and guards expanded heights', () => {
  const shop: Board[] = [
    { ...board('home', 'Shop'), links: [{ to: 'cart', label: 'Bag' }] },
    { ...board('collection', 'Shop'), parent: 'home', via: 'Shop all' },
    { ...board('piece', 'Shop'), parent: 'collection', via: 'Open piece' },
    { ...board('about', 'Shop'), parent: 'home', via: 'About' },
    { ...board('cart', 'Checkout') },
  ];
  const parsed = manifestSchema.parse({ version: 1, boards: shop });
  expect(parsed.boards[1]).toMatchObject({ parent: 'home', via: 'Shop all' });

  const tree = flowLayout(shop.slice(0, 4), {}, 0.5, { collection: 2400 });
  const byId = new Map(tree.nodes.map((n) => [n.board.id, n]));
  expect(byId.get('home')!.depth).toBe(0);
  expect(byId.get('collection')!.depth).toBe(1);
  expect(byId.get('piece')!.depth).toBe(2);
  expect(byId.get('about')!.depth).toBe(1);
  // First child top-aligns with parent; second sibling sits below the tall first subtree without overlap.
  expect(byId.get('collection')!.y).toBe(byId.get('home')!.y);
  expect(byId.get('piece')!.y).toBe(byId.get('collection')!.y);
  expect(byId.get('about')!.y).toBeGreaterThan(byId.get('collection')!.y + byId.get('collection')!.height);
  expect(tree.edges.map((e) => [e.from, e.to, e.kind, e.label])).toEqual([
    ['home', 'collection', 'tree', 'Shop all'],
    ['collection', 'piece', 'tree', 'Open piece'],
    ['home', 'about', 'tree', 'About'],
  ]);

  // All-flows swimlanes stack groups vertically and preserve cross-lane links.
  const all = flowLayout(shop, {}, 0.5, {}, { lanes: true });
  expect(all.lanes.map((l) => [l.name, l.count])).toEqual([
    ['Shop', 4],
    ['Checkout', 1],
  ]);
  expect(all.lanes[1].y).toBeGreaterThan(all.lanes[0].y + all.lanes[0].height);
  expect(all.edges.some((e) => e.from === 'home' && e.to === 'cart' && e.kind === 'link' && !e.sameLane)).toBe(true);

  // Cycles never loop infinitely.
  const cyclic: Board[] = [
    { ...board('a', 'Loop'), parent: 'b' },
    { ...board('b', 'Loop'), parent: 'a' },
  ];
  expect(flowLayout(cyclic, {}, 0.5).nodes).toHaveLength(2);

  // Same-name variants stack vertically in one column while sibling screens flow horizontally.
  const variants: Board[] = [
    { ...board('h1', 'Explore'), name: 'Hero', variant: 'A' },
    { ...board('h2', 'Explore'), name: 'Hero', variant: 'B' },
    { ...board('p1', 'Explore'), name: 'Pricing' },
  ];
  const vNodes = flowLayout(variants, {}, 0.5).nodes;
  expect(vNodes[0].x).toBe(vNodes[1].x);
  expect(vNodes[1].y).toBeGreaterThan(vNodes[0].y);
  expect(vNodes[2].x).toBeGreaterThan(vNodes[0].x);

  // Default-expanded heights use metrics, fall back to matching-width thumb sizes, respect clipping, and block 100vh runaway loops.
  const heights = resolveBoardHeights(
    [board('a'), board('b'), board('c')],
    { b: '390' },
    { c: true },
    { a: { scrollWidth: 1440, scrollHeight: 2600 } },
    {
      a: { width: 1440, height: 1800 },
      b: { width: 1440, height: 3200 }, // mismatched width for 390 mobile view — ignored
      c: { width: 1440, height: 3200 }, // explicitly clipped — ignored
    },
  );
  expect(heights).toEqual({ a: 2600 });
  expect(guardHeightMetric(undefined, 900, 2400)).toBe(2400);
  expect(guardHeightMetric(2400, 900, 3900)).toBe(2400); // blocked 100vh runaway inflation
  expect(guardHeightMetric(2400, 900, 2650)).toBe(2650); // normal content growth allowed
  // A board with a 100vh section: the frame's growth is held once, and later edits still count by their real size.
  const first = measuredHeight(undefined, undefined, 900, { scrollHeight: 2400, frame: 900 });
  const grown = measuredHeight(first.seen, first.height, 900, { scrollHeight: 3900, frame: 2400 });
  expect([first.height, grown.height]).toEqual([2400, 2400]);
  expect(measuredHeight(grown.seen, grown.height, 900, { scrollHeight: 3910, frame: 2400 }).height).toBe(2410);
  // A plain board that an edit makes much taller is not mistaken for one.
  const plain = measuredHeight({ frame: 1100, extra: 0 }, 1100, 900, { scrollHeight: 1300, frame: 1100 });
  expect(plain.height).toBe(1300);

  const cam = fitCamera(shop, {}, {}, { width: 1200, height: 800 }, true);
  expect(cam.scale).toBeGreaterThanOrEqual(0.12);
  expect(cam.scale).toBeLessThanOrEqual(1);

  // Cross-group parent trees place sections to the right of Home (zero backward wires) with a shared orthogonal bus and drag offsets.
  const site: Board[] = [
    board('home', 'Core'),
    { ...board('about', 'Core'), parent: 'home', via: 'About' },
    { ...board('services', 'Services'), parent: 'home', via: 'Offers' },
    { ...board('sprint', 'Services'), parent: 'services', via: 'Build Sprint' },
  ];
  const arch = flowLayout(site, {}, 0.5, {}, { lanes: true, offsets: { about: { x: 20, y: 40 } } });
  const aNode = (id: string) => arch.nodes.find((n) => n.board.id === id)!;
  expect(aNode('home').depth).toBe(0);
  expect(aNode('services').depth).toBe(1);
  expect(aNode('sprint').depth).toBe(2);
  expect(aNode('services').x).toBeGreaterThan(aNode('home').x + aNode('home').width);
  expect(aNode('about').x).toBe(aNode('services').x + 10); // +20 * 0.5 scale offset
  expect(arch.edges.every((e) => e.x2 > e.x1 && typeof e.busX === 'number')).toBe(true);

  // Pointer-anchored zoom keeps the exact pixel under the cursor stationary across non-linear flow gaps.
  const cam0 = { x: 40, y: 28, scale: 0.4 };
  const beforeNodes = flowLayout(site, {}, cam0.scale, {}, { lanes: true }).nodes;
  const targetBefore = beforeNodes.find((n) => n.board.id === 'sprint')!;
  const u = 320, v = 180;
  const px = cam0.x + targetBefore.x + u * cam0.scale;
  const py = cam0.y + targetBefore.y + 36 + v * cam0.scale;
  const cam1 = zoomCameraAt(cam0, 0.9, site, {}, {}, { lanes: true }, { x: px, y: py });
  const afterNodes = flowLayout(site, {}, cam1.scale, {}, { lanes: true }).nodes;
  const targetAfter = afterNodes.find((n) => n.board.id === 'sprint')!;
  expect(cam1.x + targetAfter.x + u * cam1.scale).toBeCloseTo(px, 4);
  expect(cam1.y + targetAfter.y + 36 + v * cam1.scale).toBeCloseTo(py, 4);

  // Magnetic equal-spacing snap centers between two siblings and snaps boards to matching edges.
  const eq = snapMove(
    { x: 147, y: 10, width: 40, height: 40 },
    [
      { x: 0, y: 10, width: 100, height: 40 },
      { x: 240, y: 10, width: 100, height: 40 },
    ],
    7,
  );
  expect(eq.dx).toBe(3); // snaps x=147 -> 150 (50px gap on both sides)
  expect(eq.spacings).toHaveLength(2);
  const bSnap = snapBoardDrag('about', beforeNodes, { x: 0, y: 0 }, cam0.scale, 4, 0, false);
  expect(bSnap.offset.x).toBe(0); // magnetically snaps back to column alignment
  expect(bSnap.guides.length).toBeGreaterThan(0);
});

it('draws Canvas references at their own width and explains a viewport mismatch', () => {
  expect(referenceOverlay(undefined, 390, 0.5)).toEqual({ width: 195, note: undefined });
  expect(referenceOverlay(390, 390, 0.5)).toEqual({ width: 195, note: undefined });
  expect(referenceOverlay(1280, 390, 0.5)).toEqual({ width: 640, note: 'Reference is 1280px; this view is 390px' });
});

it('shows the Canvas origin pill on seeded system element and component cards', () => {
  const origin = { file: 'Concepts.chort', nodeId: 'n1', rev: 3, portId: 'cta', seeded: true };
  const noop = () => {};
  const shared = { file: 'App.chort-code', state: {} as never, boards: [], usedBy: [], selected: false, solo: false, running: false, onSelect: noop, onJumpBoard: noop, onToggleSolo: noop, register: noop, send: noop };
  const element = renderToStaticMarkup(createElement(SystemElementCard, { ...shared, element: { id: 'cta', name: 'CTA', module: 'ui/cta.tsx', export: 'Cta', origin }, activeState: 'rest', onCardState: noop }));
  const component = renderToStaticMarkup(createElement(SystemComponentCard, { ...shared, component: { id: 'nav', name: 'Nav', module: 'components/nav.tsx', export: 'Nav', origin }, globalState: 'rest' }));
  for (const html of [element, component]) expect(html).toContain('aria-label="Replay '); // System is a live view
  for (const html of [element, component]) expect(html).toMatch(/class="[^"]*code-origin-pill[^"]*is-seeded[^"]*"[^>]*>.*<span class="chip-label">Starter code<\/span>/);
  expect(renderToStaticMarkup(createElement(SystemElementCard, { ...shared, element: { id: 'plain', name: 'Plain', module: 'ui/plain.tsx', export: 'Plain' }, activeState: 'rest', onCardState: noop }))).not.toContain('code-origin-pill');
  // The declared height is a floor under what the frame reports; a source several elements share claims no boards.
  const card = (extra: object) => renderToStaticMarkup(createElement(SystemElementCard, { ...shared, usedBy: ['a'], boards: [{ id: 'a', name: 'A', viewports: [] }] as never, element: { id: 'plain', name: 'Plain', module: 'ui/plain.tsx', export: 'Plain', height: 112 }, activeState: 'rest', onCardState: noop, ...extra }));
  expect(card({})).toContain('min-height:112px');
  expect(card({})).toContain('code-usage-pill');
  expect(card({ contentHeight: 300, sharedSource: true })).toContain('min-height:300px');
  expect(card({ sharedSource: true })).not.toContain('code-usage-pill');
});

it('labels placeholder foundations and identifies the linked sheet without mixing themes', async () => {
  const { FoundationsBand } = await import('../src/web/app/code/FoundationsBand.tsx');
  const theme = { source: 'src/globals.css', tokens: [
    {group:'Colors',name:'--color-ink',value:'#123'},
    {group:'Colors',name:'--color-ink',value:'#fff',theme:'dark'},
  ] };
  const html = renderToStaticMarkup(createElement(FoundationsBand, { state: { theme } as never, open:true, onToggle:()=>{}, speed:1, reducedMotion:false }));
  expect(html).toContain('src/globals.css');
  expect(html).toContain('#123');
  expect(html).not.toContain('#fff');
  // Nothing but colours is declared, so type, spacing and motion say they are stand-ins.
  expect(html.match(/Example only\. No project tokens yet/g)).toHaveLength(3);
  expect(html).not.toContain('NaN%');
  expect(html).toContain('width:100%');
});

it('enters specimen mode only when shared Astro elements exist and no manual system items are declared', () => {
  const layoutOnly = {
    version: 1 as const,
    boards: [{ id: 'home', name: 'Home', module: 'src/pages/index.astro', export: 'default', viewports: [{ width: 1280, height: 800 }] }],
    shared: [{ key: 'layout', path: 'src/layouts/ChortLayout.astro', hash: 'h1', props: [], states: [], boards: ['home'] }],
  };
  const project = { file: 'Site.chort-code', folder: '/tmp/site', trusted: true, manifest: layoutOnly } as any;
  const empty = astroElements(project, [], {});
  expect(empty.families.size).toBe(0);
  expect(isSpecimenMode(empty.project?.manifest, empty.families, [], [])).toBe(false);

  const withShared = {
    ...layoutOnly,
    shared: [...layoutOnly.shared, { key: 'button', path: 'src/components/chort/Button.astro', hash: 'h2', props: [], states: [], boards: ['home'] }],
  };
  expect(isSpecimenMode(withShared, new Map(), [], [])).toBe(true);

  const manualElement = { id: 'btn', name: 'Button', module: 'system/elements.tsx', export: 'Button' };
  const withManual = { ...withShared, system: { elements: [manualElement] } };
  expect(isSpecimenMode(withManual, new Map(), [manualElement], [])).toBe(false);

  // Hand-authored Astro components discovered by the import graph also populate System (ui/ -> elements, shell/ -> grouped components).
  const discoveredUsage = {
    items: {},
    unregisteredRepeats: [],
    unusedItems: [],
    astroComponents: [
      { source: 'src/components/ui/Button.astro', kind: 'element' as const, usedBy: ['home'] },
      { source: 'src/components/shell/Header.astro', kind: 'component' as const, usedBy: ['home'] },
    ],
  };
  const mount = { id: 'home', url: 'http://127.0.0.1/__board/home', mountId: 'm1', frame: '/code-frame' };
  const outlines = {
    home: [
      { source: 'src/components/ui/Button.astro:12:1', tag: 'button', label: 'Save', depth: 1, instanceHint: 0, sample: { kind: 'button' as const, label: 'Save', variant: 'Primary', states: ['hover'] } },
      { source: 'src/components/shell/Header.astro:4:1', tag: 'header', label: 'Header', depth: 1, instanceHint: 0, sample: { kind: 'component' as const, label: 'Header', variant: '', states: [] } },
    ],
  };
  const authored = astroElements({ ...project, systemUsage: discoveredUsage }, [mount], outlines);
  expect(authored.project?.manifest.system?.elements).toMatchObject([{ name: 'Button', source: 'src/components/ui/Button.astro' }]);
  expect(authored.project?.manifest.system?.components).toMatchObject([{ name: 'Header', group: 'Shell', source: 'src/components/shell/Header.astro' }]);
  expect(isSpecimenMode(authored.project?.manifest, authored.families, authored.project?.manifest.system?.elements ?? [], authored.project?.manifest.system?.components ?? [], discoveredUsage)).toBe(true);
});

it('counts left System issues and right Check badge issues with one shared helper, and clears Agent Select pick before switching to Comment', () => {
  const usage = {
    items: {},
    unregisteredRepeats: [{ source: 'a.tsx', usedBy: ['b1', 'b2'], suggestedKind: 'element' as const }],
    unusedItems: ['x'],
    layerViolations: [{ file: 'a.tsx', target: 'b.tsx', rule: 'layer-violation' as const }],
    orphanModules: ['orphan.tsx'],
  };
  expect(systemIssueCount(usage, null)).toBe(4);
  expect(systemIssueCount(usage, { ok: false, rev: '1', scope: 'quick', boards: [], lint: [{ rule: 'raw', file: 'a.tsx', message: 'm' }, { rule: 'layer-violation', file: 'a.tsx', message: 'dup' }, { rule: 'orphan-module', file: 'orphan.tsx', message: 'dup' }] } as any)).toBe(5);
  expect(systemIssueCount(usage, { ok: true, rev: '1', scope: 'quick', boards: [], lint: [], coverage: { unregisteredRepeats: [], unusedItems: [], layerViolations: [], orphanModules: [] } } as any)).toBe(0);

  expect(nextAgentEscape({ manualEditing: false, tool: 'select', hasPick: true })).toBe('clear-pick');
  expect(nextAgentEscape({ manualEditing: false, tool: 'select', hasPick: false })).toBe('default-tool');
  expect(nextAgentEscape({ manualEditing: false, tool: 'hand', hasPick: true })).toBe('default-tool');
  expect(nextAgentEscape({ manualEditing: true, tool: 'select', hasPick: true })).toBe('default-tool');
});

it('explains a preview-only outline without suggesting inspection is in progress', () => {
  const render = (note: string, resolutions = {}) => renderToStaticMarkup(createElement(OutlineTree, {
    boards: [board('home')], active: 'home', outlines: {}, pick: null, select: () => {}, systemBySource: new Map(), note, resolutions,
  }));
  expect(render('Preview only')).toContain('Preview only');
  // The row names the size on show, not the first one.
  expect(render('')).not.toContain('>390<');
  expect(render('', { home: '390' })).toContain('>390<');
});
