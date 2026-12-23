import { expect, test, vi } from 'vitest';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { bindTokens, systemIssues, tokenKind } from '../src/shared/system.ts';
import { tokenGroup } from '../src/shared/tokens.ts';
import { check, createColorNormalizer } from '../src/web/worker/check.ts';
import type { Doc, Node, Style } from '../src/shared/types.ts';

function board(tokens: Record<string, [string, string?]>, nodes: Record<string, Style[]>) {
  const doc: Doc = emptyDoc();
  for (const [name, [value, type]] of Object.entries(tokens)) { doc.tokens[name] = value; if (type) doc.tokenMeta[name] = { type }; }
  doc.nodes.b = { id: 'b', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [] };
  Object.entries(nodes).forEach(([id, styles], i) => { doc.nodes[id] = { id, type: 'frame', name: id.toUpperCase(), parent: 'b', order: `b${i}`, styles }; });
  return doc;
}
const run = (doc: Doc) => systemIssues(doc, 'b', Object.values(doc.nodes));
const rules = (doc: Doc, rule: string) => run(doc).filter(issue => issue.rule === rule);

test('a kind is judged only once two tokens of it exist, by meta type or name prefix', () => {
  const one = board({ '--space-2': ['8px', 'spacing'] }, { a: [['padding', '10px']] });
  expect(rules(one, 'off-token')).toEqual([]);
  const two = board({ '--space-2': ['8px', 'spacing'], '--space-4': ['16px', 'spacing'] }, { a: [['padding', '10px']] });
  expect(rules(two, 'off-token')).toEqual([{ rule: 'off-token', nodeId: 'a', message: 'A spacing off-token: padding 10px → no token; nearest var(--space-2) is 8px, use it or add a token' }]);
  const prefixed = board({ '--radius-s': ['4px'], '--radius-m': ['8px'] }, { a: [['border-radius', '8px']] });
  expect(rules(prefixed, 'off-token')[0].message).toBe('A radius off-token: border-radius 8px → write var(--radius-m)');
  const fonts = board({ '--font-body': ['14px'], '--font-title': ['24px'] }, { a: [['font-size', '13px'], ['font-family', 'Inter']] });
  expect(rules(fonts, 'off-token').map(issue => issue.message)).toEqual(['A font size off-token: font-size 13px → no token; nearest var(--font-body) is 14px, use it or add a token']);
});

test('every governed kind is judged against its own tokens', () => {
  const doc = board({
    '--s1': ['4px', 'spacing'], '--s2': ['8px', 'spacing'], '--r1': ['4px', 'radius'], '--r2': ['12px', 'radius'],
    '--t1': ['14px', 'fontSize'], '--t2': ['20px', 'fontSize'], '--f1': ['Inter, sans-serif', 'fontFamily'], '--f2': ['"IBM Plex Mono", monospace', 'fontFamily'],
    '--w1': ['400', 'fontWeight'], '--w2': ['600', 'fontWeight'], '--l1': ['1.2', 'lineHeight'], '--l2': ['1.5', 'lineHeight'], '--k1': ['0em', 'letterSpacing'], '--k2': ['0.02em', 'letterSpacing'],
  }, { a: [['gap', '8px'], ['border-top-left-radius', '12px'], ['font-size', '20px'], ['font-family', "'Inter', system-ui"], ['font-weight', '600'], ['line-height', '1.50'], ['letter-spacing', '0.02em']] });
  expect(rules(doc, 'off-token').map(issue => issue.message.split(' off-token')[0])).toEqual(['A spacing', 'A radius', 'A font size', 'A font family', 'A font weight', 'A line height', 'A letter spacing']);
  expect(run(doc).find(issue => issue.message.startsWith('A font family'))!.message).toContain('write var(--f1)');
});

test('exempt values and right-kind token references are never flagged', () => {
  const doc = board({ '--s1': ['4px', 'spacing'], '--s2': ['8px', 'spacing'], '--r1': ['4px', 'radius'], '--r2': ['8px', 'radius'], '--brand': ['#111', 'color'] }, {
    a: [['padding', '0 auto 0px'], ['margin', 'inherit'], ['gap', 'calc(8px + 1px)'], ['row-gap', '10%'], ['column-gap', 'var(--s2)'], ['margin-top', '-12px'], ['border-radius', '9999px'], ['border-top-left-radius', '50%'], ['border-bottom-right-radius', 'var(--r1)']],
    c: [['line-height', '22px']], // no lineHeight tokens: not judged
  });
  expect(rules(doc, 'off-token')).toEqual([]);
  const wrong = board({ '--s1': ['4px', 'spacing'], '--s2': ['8px', 'spacing'], '--brand': ['#111', 'color'] }, { a: [['padding', 'var(--brand)']] });
  expect(rules(wrong, 'off-token')[0].message).toBe('A spacing off-token: padding var(--brand) is a colour token; use a spacing token');
});

test('shorthand parts are judged separately and a node gets one issue per kind', () => {
  const doc = board({ '--s1': ['8px', 'spacing'], '--s2': ['16px', 'spacing'], '--r1': ['4px', 'radius'], '--r2': ['8px', 'radius'] }, {
    a: [['padding', '8px 18px 8px var(--s2)'], ['margin', '16px'], ['gap', '18px'], ['border-radius', '4px 6px / 8px']],
  });
  const off = rules(doc, 'off-token');
  expect(off.map(issue => issue.message)).toEqual([
    'A spacing off-token: padding 8px → write var(--s1); padding 18px → no token; nearest var(--s2) is 16px, use it or add a token; margin 16px → write var(--s2); gap 18px → no token; nearest var(--s2) is 16px, use it or add a token',
    'A radius off-token: border-radius 4px → write var(--r1); border-radius 6px → no token; nearest var(--r1) is 4px, use it or add a token; border-radius 8px → write var(--r2)',
  ]);
});

test('spread fires once per kind on the checked root above its limit, never below or once declared', () => {
  const sizes = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, [['font-size', `${12 + i}px`], ['color', '#000']] as Style[]]));
  expect(rules(board({}, sizes(6)), 'spread')).toEqual([]);
  const over = rules(board({}, { ...sizes(7), x: [['font-size', '12px']], y: [['font-size', '12.0px']] }), 'spread');
  expect(over).toEqual([{ rule: 'spread', nodeId: 'b', message: 'Board uses 7 font sizes (12px ×3, 13px ×1, 14px ×1, 15px ×1, 16px ×1, 17px ×1, 18px ×1); bring them down to a few steps, or declare them with set_tokens if this file is becoming a real project' }]);
  expect(rules(board({ '--a': ['12px', 'fontSize'], '--b': ['14px', 'fontSize'] }, sizes(9)), 'spread')).toEqual([]);
  const spacing = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`s${i}`, [['padding', `${i + 1}px ${i + 10}px`]] as Style[]]));
  expect(rules(board({}, spacing), 'spread').map(issue => issue.message.split(' (')[0])).toEqual(['Board uses 10 spacing values']);
  const colours = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`c${i}`, [['background-color', `rgb(${i}, 0, 0)`], ['color', i ? '#000' : 'rgb(0 0 0)']] as Style[]]));
  const colourSpread = rules(board({}, colours), 'spread');
  expect(colourSpread).toHaveLength(1);
  expect(colourSpread[0].message).toMatch(/^Board uses 13 colours \(rgb\(0, 0, 0\) ×14, rgb\(1, 0, 0\) ×1, .*, …\)/);
  expect(rules(board({ '--x': ['4px', 'spacing'] }, colours), 'spread')).toHaveLength(1); // non-color tokens do not suppress colour spread
  expect(rules(board({ '--brand': ['#000', 'color'] }, colours), 'spread')).toEqual([]); // any colour token turns colours over to off-token
});

test('bind rewrites equal raw values, shorthand parts and colour notations, and skips shared values', () => {
  const doc = board({ '--s1': ['8px', 'spacing'], '--s2': ['16px', 'spacing'], '--gap': ['16px', 'spacing'], '--ink': ['#111111', 'color'], '--sans': ['Inter, sans-serif', 'fontFamily'] }, {
    a: [['padding', '8px 12px'], ['gap', '16px'], ['color', 'rgb(17, 17, 17)'], ['border-color', '#111 #222'], ['font-family', '"Inter", system-ui']],
    c: [['margin', '0 8.0px'], ['padding-top', '8px']],
  });
  doc.nodes.c.off = [['margin-left', '8px']];
  const result = bindTokens(doc, ['--s1', '--s2', '--ink', '--sans']);
  expect(result.bound).toBe(6);
  expect(result.skipped).toEqual(['16px is shared by --s2, --gap; nothing bound for it']);
  expect(result.updates).toEqual([
    { id: 'a', set: [['padding', 'var(--s1) 12px'], ['gap', '16px'], ['color', 'var(--ink)'], ['border-color', 'var(--ink) #222'], ['font-family', 'var(--sans)']] },
    { id: 'c', set: [['margin', '0 var(--s1)'], ['padding-top', 'var(--s1)']], off: [['margin-left', '8px']] },
  ]);
  expect(bindTokens(board({ '--o': ['0.5', 'opacity'] }, { a: [['opacity', '0.5']] }), ['--o']).bound).toBe(0);
});

test('a node that does not exist under the root is not judged', () => {
  const doc = board({ '--s1': ['8px', 'spacing'], '--s2': ['16px', 'spacing'] }, { a: [['padding', '9px']] });
  const outside: Node = { id: 'z', type: 'frame', name: 'Z', parent: 'p1', order: 'z', styles: [['padding', '9px']] };
  doc.nodes.z = outside;
  expect(systemIssues(doc, 'b', [doc.nodes.b, doc.nodes.a]).map(issue => issue.nodeId)).toEqual(['a']);
});

test('color normalizer caches lookups, normalizes hex/rgb/hsl/oklch, and rejects non-colors', () => {
  let sets = 0;
  let current = '#000000';
  const mockCtx = {
    get fillStyle() { return current; },
    set fillStyle(v: string) {
      sets++;
      if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) current = v.length === 4 ? `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`.toLowerCase() : v.toLowerCase();
      else if (v.startsWith('oklch(')) current = v.replace(/\s+/g, ' ');
    },
  } as unknown as CanvasRenderingContext2D;
  const norm = createColorNormalizer(mockCtx);
  expect(norm('#abc')).toBe('#aabbcc');
  const afterFirst = sets;
  expect(norm('#abc')).toBe('#aabbcc');
  expect(sets).toBe(afterFirst); // cache hit: zero extra canvas assignments
  expect(norm('8px')).toBe('');
  expect(norm('oklch(0.6   0.2 240)')).toBe('oklch(0.6 0.2 240)');

  // Pure-JS fallback normalizer (ctx = null) matches equivalent hex/rgb/hsl and handles oklch.
  const pure = createColorNormalizer(null);
  expect(pure('#ff0000')).toBe(pure('rgb(255, 0, 0)'));
  expect(pure('#ff0000')).toBe(pure('hsl(0, 100%, 50%)'));
  expect(pure('oklch(0.6  0.2 240)')).toBe('oklch(0.6 0.2 240)');
  expect(pure('16px')).toBe('');
});

test('check() catches raw oklch off-token, skips intentional media crop inside overflow:hidden/clip, and scrolls only off-viewport text', () => {
  const doc: Doc = emptyDoc();
  doc.tokens = { '--brand': '#112233', '--accent': 'oklch(0.6 0.2 240)', '--space-1': '8px' };
  doc.nodes = {
    board: { id: 'board', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [['width', '400px'], ['height', '300px']] },
    crop: { id: 'crop', type: 'frame', name: 'Crop', parent: 'board', order: 'b', styles: [['overflow', 'hidden']] },
    clip: { id: 'clip', type: 'frame', name: 'Clip', parent: 'board', order: 'c', styles: [['overflow', 'clip']] },
    imgCropped: { id: 'imgCropped', type: 'image', name: 'Photo', parent: 'crop', order: 'd', src: 'assets/a.png', styles: [] },
    svgClipped: { id: 'svgClipped', type: 'svg', name: 'Icon', parent: 'clip', order: 'e', svg: '<svg/>', styles: [] },
    frameOverflow: { id: 'frameOverflow', type: 'frame', name: 'Box', parent: 'crop', order: 'f', styles: [] },
    imgEscape: { id: 'imgEscape', type: 'image', name: 'Escape', parent: 'board', order: 'g', src: 'assets/b.png', styles: [] },
    oklchBad: { id: 'oklchBad', type: 'frame', name: 'BadColor', parent: 'board', order: 'h', styles: [['background-color', 'oklch(0.5 0.1 120)']] },
    oklchRawMatch: { id: 'oklchRawMatch', type: 'frame', name: 'RawMatchColor', parent: 'board', order: 'i', styles: [['background-color', 'oklch(0.6 0.2 240)']] },
    oklchVar: { id: 'oklchVar', type: 'frame', name: 'VarColor', parent: 'board', order: 'i2', styles: [['background-color', 'var(--accent)']] },
    inViewText: { id: 'inViewText', type: 'text', name: 'InView', parent: 'board', order: 'j', text: 'Hi', styles: [] },
    offViewText: { id: 'offViewText', type: 'text', name: 'OffView', parent: 'board', order: 'k', text: 'Far', styles: [] },
  };
  const boxes: Record<string, { x: number; y: number; width: number; height: number }> = {
    board: { x: 0, y: 0, width: 400, height: 300 },
    crop: { x: 10, y: 10, width: 100, height: 100 },
    clip: { x: 120, y: 10, width: 100, height: 100 },
    imgCropped: { x: 10, y: 10, width: 250, height: 200 },
    svgClipped: { x: 120, y: 10, width: 200, height: 150 },
    frameOverflow: { x: 10, y: 10, width: 150, height: 100 },
    imgEscape: { x: 350, y: 10, width: 120, height: 80 },
    oklchBad: { x: 10, y: 200, width: 40, height: 40 },
    oklchRawMatch: { x: 60, y: 200, width: 40, height: 40 },
    oklchVar: { x: 110, y: 200, width: 40, height: 40 },
    inViewText: { x: 10, y: 250, width: 80, height: 20 },
    offViewText: { x: 10, y: 900, width: 80, height: 20 },
  };
  const overflowById: Record<string, string> = { board: 'visible', crop: 'hidden', clip: 'clip' };
  const scrolled: string[] = [];
  const fakeRoot = { elementsFromPoint: () => [] };
  const elements = new Map<string, HTMLElement>();
  for (const id of Object.keys(doc.nodes)) {
    const b = boxes[id];
    elements.set(id, {
      id,
      childNodes: doc.nodes[id].type === 'text' ? [{ nodeType: 3, textContent: doc.nodes[id].text }] : [],
      children: [],
      scrollWidth: b.width,
      clientWidth: b.width,
      scrollHeight: b.height,
      clientHeight: b.height,
      parentElement: null,
      getBoundingClientRect: () => ({ ...b, left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height }),
      scrollIntoView: () => { scrolled.push(id); },
      getRootNode: () => fakeRoot,
      querySelector: () => null,
    } as unknown as HTMLElement);
  }
  const origWindow = globalThis.window, origDoc = globalThis.document, origGcs = globalThis.getComputedStyle, origShadow = globalThis.ShadowRoot;
  const scrollTo = vi.fn();
  (globalThis as any).window = { innerWidth: 800, innerHeight: 600, scrollTo };
  (globalThis as any).document = fakeRoot;
  (globalThis as any).ShadowRoot = class FakeShadowRoot {};
  (globalThis as any).getComputedStyle = (el: { id?: string }) => ({
    overflow: overflowById[el.id ?? ''] ?? 'visible',
    fontSize: '16px',
    fontWeight: '400',
    fontFamily: 'system-ui',
    color: 'rgb(0, 0, 0)',
    backgroundColor: 'rgb(255, 255, 255)',
    backgroundImage: 'none',
    getPropertyValue: (prop: string) => prop === '--accent' ? 'oklch(0.6 0.2 240)' : '',
  });
  try {
    const renderer = { doc, element: (id: string) => elements.get(id) ?? null } as unknown as Parameters<typeof check>[0];
    const report = check(renderer, 'board');
    const overflowIds = report.issues.filter(i => i.rule === 'overflow').map(i => i.nodeId);
    const offTokenIds = report.issues.filter(i => i.rule === 'off-token').map(i => i.nodeId);
    expect(overflowIds).not.toContain('imgCropped');
    expect(overflowIds).not.toContain('svgClipped');
    expect(overflowIds).toContain('frameOverflow');
    expect(overflowIds).toContain('imgEscape');
    expect(offTokenIds).toContain('oklchBad');
    expect(offTokenIds).toContain('oklchRawMatch');
    expect(report.issues.find(i => i.nodeId === 'oklchRawMatch' && i.rule === 'off-token')?.message).toContain('var(--accent)');
    expect(offTokenIds).not.toContain('oklchVar');
    expect(scrolled).toEqual(['offViewText']);
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  } finally {
    (globalThis as any).window = origWindow;
    (globalThis as any).document = origDoc;
    (globalThis as any).getComputedStyle = origGcs;
    (globalThis as any).ShadowRoot = origShadow;
  }
});

test('restyle rule flags visual overrides on component instances while allowing layout and content overrides', () => {
  const doc: Doc = emptyDoc();
  doc.nodes = {
    b: { id: 'b', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [] },
    btnMain: { id: 'btnMain', type: 'frame', name: 'Button', parent: 'p1', order: 'b', component: true, styles: [['padding', '8px 16px'], ['background-color', '#111']], states: { hover: [['background-color', '#222']], disabled: [['opacity', '0.5']] } },
    btnLabelMain: { id: 'btnLabelMain', type: 'text', name: 'Label', parent: 'btnMain', order: 'a', text: 'Save', styles: [['color', '#fff'], ['font-size', '14px']] },
    cleanInst: { id: 'cleanInst', type: 'frame', name: 'Clean', parent: 'b', order: 'a', source: 'btnMain', over: ['margin-top', 'width'], styles: [['margin-top', '12px'], ['width', '120px']] },
    cleanLabel: { id: 'cleanLabel', type: 'text', name: 'Label', parent: 'cleanInst', order: 'a', source: 'btnLabelMain', over: ['@text'], text: 'Submit', styles: [['color', '#fff']] },
    dirtyInst: { id: 'dirtyInst', type: 'frame', name: 'Primary CTA', parent: 'b', order: 'b', source: 'btnMain', over: ['padding', 'background-color'], styles: [['padding', '20px'], ['background-color', '#f00']] },
    dirtyLabel: { id: 'dirtyLabel', type: 'text', name: 'Label', parent: 'dirtyInst', order: 'a', source: 'btnLabelMain', over: ['@text', 'font-size'], text: 'Go', styles: [['font-size', '18px']] },
  };
  const restyles = systemIssues(doc, 'b', [doc.nodes.b, doc.nodes.cleanInst, doc.nodes.cleanLabel, doc.nodes.dirtyInst, doc.nodes.dirtyLabel]).filter(i => i.rule === 'restyle');
  expect(restyles).toEqual([
    { rule: 'restyle', nodeId: 'dirtyInst', message: 'Primary CTA (instance of "Button" btnMain) restyles padding, background-color; edit the component (btnMain), pick a state (hover, disabled) with manage_states, or reset_overrides' },
    { rule: 'restyle', nodeId: 'dirtyLabel', message: 'Label (instance of "Button" btnMain) restyles font-size; edit the component (btnMain), pick a state (hover, disabled) with manage_states, or reset_overrides' },
  ]);

  // Nested component instance: overriding visual style on an inner Button instance inside a Card instance names the Button main.
  doc.nodes.cardMain = { id: 'cardMain', type: 'frame', name: 'Card', parent: 'p1', order: 'c', component: true, styles: [] };
  doc.nodes.cardBtn = { id: 'cardBtn', type: 'frame', name: 'CTA', parent: 'cardMain', order: 'a', source: 'btnMain', styles: [] };
  doc.nodes.cardInst = { id: 'cardInst', type: 'frame', name: 'Card 1', parent: 'b', order: 'c', source: 'cardMain', styles: [] };
  doc.nodes.cardInstBtn = { id: 'cardInstBtn', type: 'frame', name: 'CTA', parent: 'cardInst', order: 'a', source: 'cardBtn', over: ['border-radius'], styles: [['border-radius', '99px']] };
  const nested = systemIssues(doc, 'b', [doc.nodes.cardInst, doc.nodes.cardInstBtn]).filter(i => i.rule === 'restyle');
  expect(nested).toEqual([
    { rule: 'restyle', nodeId: 'cardInstBtn', message: 'CTA (instance of "Button" btnMain) restyles border-radius; edit the component (btnMain), pick a state (hover, disabled) with manage_states, or reset_overrides' },
  ]);
});

test('check() catches off-token raw colors inside border shorthands and skips url(#id), color-mix, and var-derived oklch', () => {
  const doc: Doc = emptyDoc();
  doc.tokens = { '--background': '#ffffff', '--border': '#e5e5e5', '--radius': '8px', '--radius-lg': '12px' };
  doc.nodes = {
    board: { id: 'board', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [['width', '400px'], ['height', '300px']] },
    badBorder: { id: 'badBorder', type: 'frame', name: 'BadBorder', parent: 'board', order: 'b', styles: [['border', '1px solid #ff00ff'], ['border-radius', '10px']] },
    goodBorder: {
      id: 'goodBorder', type: 'frame', name: 'GoodBorder', parent: 'board', order: 'c',
      styles: [
        ['border', '1px solid var(--border)'],
        ['border-radius', 'var(--radius)'],
        ['fill', 'url(#abc)'],
        ['background-color', 'oklch(from var(--background) l c h / 0.5)'],
        ['color', 'color-mix(in oklch, var(--border) 60%, #000)'],
      ],
    },
  };
  const boxes = { board: { x: 0, y: 0, width: 400, height: 300 }, badBorder: { x: 0, y: 0, width: 100, height: 40 }, goodBorder: { x: 0, y: 50, width: 100, height: 40 } };
  const fakeRoot = { elementsFromPoint: () => [] };
  const elements = new Map(Object.entries(boxes).map(([id, b]) => [id, { id, scrollWidth: b.width, clientWidth: b.width, scrollHeight: b.height, clientHeight: b.height, parentElement: null, getBoundingClientRect: () => ({ ...b, left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height }), scrollIntoView: () => {}, getRootNode: () => fakeRoot, querySelector: () => null } as unknown as HTMLElement]));
  const origWindow = globalThis.window, origDoc = globalThis.document, origGcs = globalThis.getComputedStyle, origShadow = globalThis.ShadowRoot;
  (globalThis as any).window = { innerWidth: 800, innerHeight: 600, scrollTo: () => {} };
  (globalThis as any).document = fakeRoot;
  (globalThis as any).ShadowRoot = class FakeShadowRoot {};
  (globalThis as any).getComputedStyle = () => ({ overflow: 'visible', fontSize: '16px', fontWeight: '400', fontFamily: 'system-ui', color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)', backgroundImage: 'none', getPropertyValue: () => '#e5e5e5' });
  try {
    const report = check({ doc, element: (id: string) => elements.get(id) ?? null } as unknown as Parameters<typeof check>[0], 'board');
    const offToken = report.issues.filter(i => i.rule === 'off-token');
    expect(offToken.some(i => i.nodeId === 'badBorder' && i.message.includes('border #ff00ff'))).toBe(true);
    expect(offToken.some(i => i.nodeId === 'badBorder' && i.message.includes('radius off-token'))).toBe(true);
    expect(offToken.some(i => i.nodeId === 'goodBorder')).toBe(false);
  } finally {
    (globalThis as any).window = origWindow;
    (globalThis as any).document = origDoc;
    (globalThis as any).getComputedStyle = origGcs;
    (globalThis as any).ShadowRoot = origShadow;
  }
});

test('check() flags raw colors matching default or theme tokens, ignores raw colors when only non-color tokens exist, and checks node.states', () => {
  const runCheck = (doc: Doc) => {
    const fakeRoot = { elementsFromPoint: () => [] };
    const elements = new Map(Object.keys(doc.nodes).map(id => [id, {
      id, scrollWidth: 100, clientWidth: 100, scrollHeight: 40, clientHeight: 40, parentElement: null,
      getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 }),
      scrollIntoView: () => {}, getRootNode: () => fakeRoot, querySelector: () => null,
    } as unknown as HTMLElement]));
    const origWindow = globalThis.window, origDoc = globalThis.document, origGcs = globalThis.getComputedStyle, origShadow = globalThis.ShadowRoot;
    (globalThis as any).window = { innerWidth: 800, innerHeight: 600, scrollTo: () => {} };
    (globalThis as any).document = fakeRoot;
    (globalThis as any).ShadowRoot = class FakeShadowRoot {};
    (globalThis as any).getComputedStyle = () => ({
      overflow: 'visible', fontSize: '16px', fontWeight: '400', fontFamily: 'system-ui',
      color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)', backgroundImage: 'none',
      getPropertyValue: (prop: string) => doc.tokens[prop] ?? '',
    });
    try {
      return check({ doc, element: (id: string) => elements.get(id) ?? null } as unknown as Parameters<typeof check>[0], 'board');
    } finally {
      (globalThis as any).window = origWindow;
      (globalThis as any).document = origDoc;
      (globalThis as any).getComputedStyle = origGcs;
      (globalThis as any).ShadowRoot = origShadow;
    }
  };

  // Non-color-only tokens never flag raw colors as off-token.
  const spacingOnly = emptyDoc();
  spacingOnly.tokens = { '--space-2': '8px', '--space-4': '16px' };
  spacingOnly.nodes = {
    board: { id: 'board', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [] },
    box: { id: 'box', type: 'frame', name: 'Box', parent: 'board', order: 'b', styles: [['background-color', '#123456'], ['padding', 'var(--space-2)']] },
  };
  expect(runCheck(spacingOnly).issues.filter(i => i.rule === 'off-token')).toEqual([]);

  // Raw colors match against the node's active theme (never recommending a dark-only value on a light board), and node.states deltas are checked.
  const themed = emptyDoc();
  themed.tokens = { '--color-bg': '#ffffff', '--color-ink': '#111111', '--space-2': '8px', '--space-4': '16px' };
  themed.themes = { dark: { '--color-bg': '#0a0a0a' } };
  themed.nodes = {
    board: { id: 'board', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [] },
    rawDefault: { id: 'rawDefault', type: 'frame', name: 'RawDefault', parent: 'board', order: 'b', styles: [['background-color', '#ffffff']] },
    rawDarkOnLight: { id: 'rawDarkOnLight', type: 'frame', name: 'RawDarkOnLight', parent: 'board', order: 'c', styles: [['background-color', '#0a0a0a']] },
    darkWrap: { id: 'darkWrap', type: 'frame', name: 'DarkWrap', parent: 'board', order: 'd', theme: 'dark', styles: [] },
    rawDarkOnDark: { id: 'rawDarkOnDark', type: 'frame', name: 'RawDarkOnDark', parent: 'darkWrap', order: 'a', styles: [['background-color', '#0a0a0a']] },
    stateNode: {
      id: 'stateNode', type: 'frame', name: 'StateNode', parent: 'board', order: 'e',
      styles: [['background-color', 'var(--color-bg)'], ['padding', 'var(--space-2)']],
      states: { hover: [['background-color', '#111111'], ['padding', '10px'], ['color', 'var(--missing)']] },
    },
  };
  const off = runCheck(themed).issues.filter(i => i.rule === 'off-token');
  expect(off.find(i => i.nodeId === 'rawDefault')?.message).toBe('background-color #ffffff → write var(--color-bg)');
  expect(off.find(i => i.nodeId === 'rawDarkOnLight')?.message).toContain('matches no token');
  expect(off.find(i => i.nodeId === 'rawDarkOnDark')?.message).toBe('background-color #0a0a0a → write var(--color-bg)');
  const stateMsgs = off.filter(i => i.nodeId === 'stateNode').map(i => i.message);
  expect(stateMsgs).toContain('hover:background-color #111111 → write var(--color-ink)');
  expect(stateMsgs).toContain('hover:color references undefined --missing');
  expect(stateMsgs.some(m => m.includes('hover:padding 10px'))).toBe(true);
});

test('tokenKind and tokenGroup classify --text-*, --leading-*, --tracking-* without tokenMeta', () => {
  const doc = emptyDoc();
  doc.tokens = {
    '--text-sm': '14px',
    '--text-sm--line-height': '1.25rem',
    '--text-sm--letter-spacing': '0.01em',
    '--text-sm--font-weight': '600',
    '--text-lg': '18px',
    '--text-primary': '#111111',
    '--leading-tight': '1.25',
    '--leading-loose': '1.75',
    '--tracking-tight': '-0.02em',
    '--tracking-wide': '0.04em',
  };
  expect(tokenGroup('--text-sm')).toBe('Fonts');
  expect(tokenGroup('--leading-tight')).toBe('Fonts');
  expect(tokenGroup('--tracking-wide')).toBe('Fonts');
  expect(tokenKind(doc, '--text-sm')).toBe('fontSize');
  expect(tokenKind(doc, '--text-sm--line-height')).toBe('lineHeight');
  expect(tokenKind(doc, '--text-sm--letter-spacing')).toBe('letterSpacing');
  expect(tokenKind(doc, '--text-sm--font-weight')).toBe('fontWeight');
  expect(tokenKind(doc, '--text-primary')).toBe('color');
  expect(tokenKind(doc, '--leading-tight')).toBe('lineHeight');
  expect(tokenKind(doc, '--tracking-wide')).toBe('letterSpacing');
  doc.nodes.b = { id: 'b', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [] };
  doc.nodes.t = { id: 't', type: 'text', name: 'T', parent: 'b', order: 'b', styles: [['font-size', '14px'], ['line-height', '1.25'], ['letter-spacing', '0.04em']] };
  const msgs = systemIssues(doc, 'b', Object.values(doc.nodes)).map(i => i.message);
  expect(msgs).toEqual([
    'T font size off-token: font-size 14px → write var(--text-sm)',
    'T line height off-token: line-height 1.25 → write var(--leading-tight)',
    'T letter spacing off-token: letter-spacing 0.04em → write var(--tracking-wide)',
  ]);
});
