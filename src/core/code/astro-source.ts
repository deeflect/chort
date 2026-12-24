import { dirname, posix } from 'node:path';
import { id as boardId } from '../../shared/code.ts';
import type { getJsx } from '../../shared/jsx.ts';
import { serializeShader, shaderFallback } from '../../shared/shader.ts';
import { isBoundary, mainOf, shownState, stateName, stateStyles, statesOf } from '../../shared/states.ts';
import { themeName } from '../../shared/tokens.ts';
import type { Doc, Node, Style } from '../../shared/types.ts';
import { buildByParent, slug } from '../handoff.ts';
import { actionRow, disclosure, narrowFlow } from './astro-flow.ts';
import { portableFamily } from './astro-fonts.ts';
import { borderBox } from './astro-box.ts';
import { assetPath, declaration, literal, staticMarkup } from './astro-values.ts';

const tags = new Set(('div main section article header footer nav aside address figure figcaption ul ol li dl dt dd ' +
  'h1 h2 h3 h4 h5 h6 p span strong em b i u s small mark code pre blockquote cite q time abbr sub sup br hr ' +
  'button a form label input textarea fieldset legend details summary').split(' '));
// Built-in states keep their CSS meaning; data-state lets a page show any variant without script.
const pseudo = new Map([['hover', ':hover'], ['focus', ':focus-visible'], ['pressed', ':active'], ['disabled', ':disabled, [aria-disabled="true"]']]);
const rank = (name: string) => pseudo.has(name) ? [...pseudo.keys()].indexOf(name) : pseudo.size;
const byRank = (a: string, b: string) => rank(a) - rank(b) || (a < b ? -1 : 1);
const variant = (state: string) => pseudo.has(state) ? `:is(${pseudo.get(state)}, [data-state="${state}"])` : `[data-state="${state}"]`;
// Where an instance sits belongs to its caller, so a main's own position never enters a shared component.
const placement = /^(position|inset(-[a-z-]+)?|top|right|bottom|left|margin(-[a-z-]+)?|z-index|order|(align|justify|place)-self|flex(-grow|-shrink|-basis)?|grid-(area|column|row)(-start|-end)?|rotate|translate)$/;
// Instance overrides that only change content, which shared components take as props.
const content = new Set(['@text', '@src', '@alt', '@placeholder']);
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
// Text without markup, as a prop value. set_text_content stores a plain edit as one bare <span>, which carries nothing,
// so it stays plain; any other tag, attribute or unknown entity is markup and renders as static HTML.
function plain(value: string) {
  const text = /^<span>([^<]*)<\/span>$/.exec(value)?.[1] ?? value;
  if (text.includes('<')) return undefined;
  let valid = true;
  const out = text.replace(/&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d{1,7})|#x([\da-f]{1,6}));|&/gi, (match, name?: string, dec?: string, hex?: string) => {
    if (name) return entities[name.toLowerCase()];
    const code = dec ? +dec : hex ? parseInt(hex, 16) : -1;
    if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(code);
    valid = false;
    return match;
  });
  return valid ? out : undefined;
}
const money = (value: string) => /^\s*(?:\p{Sc}\s*\d[\d.,]*|\d[\d.,]*\s*\p{Sc})\s*$/u.test(value);
// Draft layers named by default: a text named after its words (or with none, like "$18"), a container named by its kind.
const unnamed = (node: Node) => node.type === 'text'
  ? !/\p{L}/u.test(node.name) || (plain(node.text ?? '') ?? (node.text ?? '').replace(/<[^>]*>/g, '')).trim().slice(0, 40) === node.name
  : /^(frame|text|svg|image|video|input)$/i.test(node.name);
const words = ('await break case catch class const continue debugger default delete do else enum export extends false finally for function if ' +
  'implements import in instanceof interface let new null package private protected public return static super switch this throw true try ' +
  'typeof var void while with yield arguments eval undefined nan infinity astro attrs classname item props style slot key constructor prototype').split(' ');
const pascal = (name: string) => slug(name.replace(/([a-z])([A-Z])/g, '$1-$2')).replace(/(^|-)(\w)/g, (_, _dash, c: string) => c.toUpperCase()).replace(/-$/, '').replace(/^(?=\d)/, 'Layer');
const camel = (name: string) => name[0].toLowerCase() + name.slice(1);
function unique(used: Set<string>, base: string, separator = '') {
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = base + separator + i;
  used.add(name.toLowerCase());
  return name;
}

export type Layer = {
  node: Node; tag: string; theme: string[]; attrs: string[]; fields: [string, string][]; html: string;
  full: Style[]; styles: Style[]; place: Style[]; states: [string, Style[]][]; children: Layer[];
  boundary: boolean; main?: Node; pick?: string; shared?: string; shape: number; inline: boolean;
};
type Component = { name: string; path: string; props: string[]; states: string[] };
type Call = { part: Component; values: string[]; pick?: string };
// A file every page may import: a Draft main's component or the page layout. `key` names its Draft identity.
export type SharedFile = { key: string; name: string; path: string; source: string; props: string[]; states: string[] };
export type AstroOptions = { origin?: string; known?: Map<string, string>; reserved?: Iterable<string>; fontCategories?: ReadonlyMap<string, string | undefined>; shaders?: boolean };

const rule = (selector: string, styles: Style[]) =>
  `  ${selector} {\n${styles.map(([key, value]) => `    ${key}: ${value};`).join('\n')}\n  }`;
// The variant selector already beats the base class. Only an explicit author priority
// (including a shorthand such as background) requires the variant to match it.
function variantStyles(base: Style[], delta: Style[]): Style[] {
  const family = (key: string) => key.startsWith('--') ? key : key.split('-')[0];
  const priority = new Set(base.filter(([, value]) => /!important\s*$/i.test(value)).map(([key]) => family(key)));
  return delta.map(([key, value]) => (priority.has('all') || priority.has(family(key))) && !/!important\s*$/i.test(value)
    ? [key, value + ' !important'] : [key, value]);
}
const relative = (from: string, to: string) => posix.relative(dirname(from), to).replace(/^(?!\.)/, './');
const list = (items: string[], open: string, close: string, pad: string, width = 100) => {
  const line = open + items.join(', ') + close;
  if (pad.length + line.length <= width) return line;
  return open.trimEnd() + '\n' + items.map(item => pad + '  ' + item).join(',\n') + (items.at(-1)!.startsWith('...') ? '' : ',') + '\n' + pad + close.trimStart();
};

// Lay out the shapes emitted here the way the starter's formatter (oxfmt, 100 columns) does, so format:check passes as generated.
const width = 100;
function markup(tag: string, attrs: string[], inner: string, pad: string) {
  const empty = /^(img|input|hr|br)$/.test(tag), end = empty ? '/>' : '>';
  const line = pad + '<' + tag + attrs.map(attr => ' ' + attr).join('') + (empty ? ' />' : '>');
  const broken = line.length > width;
  const open = broken ? pad + '<' + tag + '\n' + attrs.map(attr => pad + '  ' + attr + '\n').join('') + pad + end : line;
  if (empty) return open;
  if (/^\{\w+\}$/.test(inner) && (broken || (open + inner + `</${tag}>`).length > width)) return `${open}\n${pad}  ${inner}\n${pad}</${tag}>`;
  return open + inner + `</${tag}>`;
}
const values = (call: Call) => [...call.part.props.map((key, i) => `${key}: ${literal(call.values[i])}`),
  ...(call.pick && call.part.states.includes(call.pick) ? [`state: ${literal(call.pick)}`] : [])];
function element(call: Call, place: string, pad: string) {
  const props = [...values(call).map(pair => pair.replace(/^(\w+): (.*)$/, '$1={$2}')), ...place ? [`class="${place}"`] : []];
  const line = pad + '<' + call.part.name + props.map(prop => ' ' + prop).join('') + ' />';
  return line.length <= width ? line : pad + '<' + call.part.name + '\n' + props.map(prop => pad + '  ' + prop + '\n').join('') + pad + '/>';
}
function data(name: string, type: string, run: Call[]) {
  const items = run.map(values), tail = `] satisfies ComponentProps<typeof ${type}>[];`;
  const line = `const ${name} = [${items.map(pairs => `{ ${pairs.join(', ')} }`).join(', ')}${tail}`;
  if (line.length <= width && !(items.length > 1 && items.every(pairs => pairs.length > 1))) return line;
  return `const ${name} = [\n${items.map(pairs => {
    const inline = `  { ${pairs.join(', ')} },`;
    if (inline.length <= width) return inline;
    return '  {\n' + pairs.map(pair => `    ${pair},`.length <= width ? `    ${pair},` : `    ${pair.replace(': ', ':\n      ')},`).join('\n') + '\n  },';
  }).join('\n')}\n${tail}`;
}

const layout = `---
interface Props {
  title: string;
}

const { title } = Astro.props;
---

<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{title}</title>
  </head>
  <body>
    <slot />
  </body>
</html>

<style is:global>
  :where(*, *::before, *::after) {
    box-sizing: border-box;
  }
  body {
    margin: 0;
  }
  :where(h1, h2, h3, h4, h5, h6, p, figure, blockquote, ul, ol, dl, dd, pre, button) {
    margin: 0;
    padding: 0;
    font: inherit;
    color: inherit;
  }
  :where(button) {
    border: 0;
    background: none;
  }
  :where(ul, ol) {
    list-style: none;
  }
  :focus-visible {
    outline: 2px solid currentColor;
    outline-offset: 3px;
  }

  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation: none !important;
      transition: none !important;
      scroll-behavior: auto !important;
    }
  }
</style>
`;

// One page, its page-local components and the shared files it uses. Clean instances of a Draft main share one
// component keyed by that main; `known` keeps the names earlier handoffs gave those keys, `reserved` names already on disk.
export function astroSource(doc: Doc, nodeId: string, id: string, sanitized: Parameters<typeof getJsx>[2], sheet = '../styles/chort/' + id + '.css', options: AstroOptions = {}): {
  page: string; files: [string, string][]; shared: SharedFile[]; warnings: string[];
} {
  boardId.parse(id);
  const stylePair = (pair: Style): Style => {
    const [key, value] = declaration(pair);
    return [key, key === 'font-family' && options.fontCategories ? portableFamily(value, options.fontCategories, doc.tokens) : value];
  };
  if (!/^(?:\.\.\/){1,2}(?:[\w-]+\/)*[\w-]+\.css$/.test(sheet)) throw Error('Invalid token stylesheet');
  const root = doc.nodes[nodeId];
  if (!Object.hasOwn(doc.nodes, nodeId)) throw Error(`Node not found: ${nodeId}`);
  const byParent = buildByParent(doc), warnings = new Set<string>();
  // Controls the Draft leaves inert, by kind, named for the warning.
  const inert = { button: new Set<string>(), link: new Set<string>(), disclosure: new Set<string>(), visual: new Set<string>() };
  const shapes = new Map<string, number>();
  let theme = root.theme;
  const seen = new Set<string>();
  for (let at = doc.nodes[root.parent]; at; at = doc.nodes[at.parent]) {
    if (seen.has(at.id)) throw Error('Cycle in Draft ancestry');
    seen.add(at.id);
    theme ??= at.theme;
  }
  let hasShaders = false;
  const withShader = (node: Node, styles: Style[]) => {
    if (node.shader) {
      hasShaders = true;
      if (!options.shaders) warnings.add('Draft shaders export as static backgrounds.');
    }
    if (node.shader && node.type === 'frame' && !styles.some(([key]) => /^background(?:-color|-image)?$/.test(key))) styles.unshift(['background', shaderFallback(node.shader)]);
    return styles;
  };
  // An instance shares its main's component only while it mirrors that main: same layers and styles, content-only overrides.
  // Rich text is markup, not a prop, so overriding it also makes a page component.
  function clean(node: Node, def: Node, top: boolean): boolean {
    if (node === def) return true;
    if (node.over?.some(key => !content.has(key))) return false;
    if (node.over?.includes('@text') && (plain(sanitized[node.id]?.text ?? '') === undefined || plain(sanitized[def.id]?.text ?? def.text ?? '') === undefined)) return false;
    if (!top && (node.type !== def.type || JSON.stringify(node.styles) !== JSON.stringify(def.styles) || JSON.stringify(node.shader) !== JSON.stringify(def.shader) || node.depthSrc !== def.depthSrc)) return false;
    const kids = byParent.get(node.id) ?? [], defs = byParent.get(def.id) ?? [];
    return kids.length === defs.length && kids.every((kid, i) => kid.source === defs[i].id && clean(kid, defs[i], false));
  }
  // inline: inside a button or summary, which hold phrasing content only. covered: inside a control already warned about.
  function prepare(node: Node, inherited?: string, inline = false, covered = false): Layer {
    const boundary = isBoundary(doc.nodes, node);
    const pick = boundary ? node.state : undefined;
    if (boundary) inherited = undefined;
    const tag = node.type === 'image' ? 'img' : node.type === 'video' ? 'video' : node.type === 'svg' ? 'div' : node.tag ?? (node === root ? 'main' : 'div');
    if (!(tags.has(tag) || node.type === 'image' || node.type === 'video') || (tag === 'input' && node.type !== 'text')) throw Error(`Unsupported Astro tag: ${tag}`);
    const activeTheme = node === root ? theme : node.theme;
    if (activeTheme !== undefined && !themeName(activeTheme)) throw Error('Invalid Astro theme');
    const shown = pick ?? inherited;
    if (shown !== undefined && !stateName(shown)) throw Error('Invalid Astro state');
    const attrs = tag === 'button' ? ['type="button"'] : [];
    if (options.shaders && node.shader && (node.type === 'frame' || node.type === 'image' || node.type === 'video')) {
      attrs.push(`data-shader={${literal(serializeShader(node.shader))}}`);
    }
    if (options.shaders && node.type === 'image' && node.depthSrc) {
      attrs.push(`data-depth-src={${literal(assetPath(node.depthSrc))}}`);
    }
    const label = node.name.trim() || tag;
    if (tag === 'button') inert.button.add(label);
    if (tag === 'a') inert.link.add(label);
    const visual = !covered && node !== root && node.type === 'frame' && !/^(a|button|summary|details|label)$/.test(tag) &&
      (node.styles.some(([key, value]) => key === 'cursor' && value.trim() === 'pointer') || Object.hasOwn(node.states ?? {}, 'pressed') ||
        Object.hasOwn(node.states ?? {}, 'focus') || /(^|-)(button|btn|cta|link|toggle|control)(-|$)/.test(slug(node.name)) ||
        actionRow(node, byParent.get(node.id)));
    const control = covered || visual || tag === 'button' || tag === 'a' || tag === 'summary';
    const fields: [string, string][] = [];
    let html = '';
    if (node.type === 'image' || node.type === 'video') {
      if (!node.src) throw Error(`Missing Draft asset: ${node.id}`);
      fields.push(['src', assetPath(node.src)]);
      if (node.type === 'image') fields.push(['alt', node.alt ?? node.name]);
      else {
        attrs.push('playsinline', 'controls', ...node.video?.muted ? ['muted'] : [], ...node.video?.loop ? ['loop'] : []);
        if (node.video?.autoplay) warnings.add('Video autoplay is off so viewers can choose when to start motion.');
      }
    } else if (tag === 'input') {
      const type = node.inputType ?? 'text';
      if (!/^(text|email|password|tel|search|url|number|date|time|checkbox|radio|range|color)$/.test(type)) throw Error('Unsupported Astro input type');
      attrs.push(`type="${type}"`);
      fields.push(['aria-label', node.name]);
      fields.push(['placeholder', node.placeholder ?? '']);
    } else if (node.type === 'text' || node.type === 'svg') {
      const value = sanitized[node.id]?.[node.type];
      if (value === undefined) throw Error(`Missing sanitized ${node.type}: ${node.id}`);
      const text = node.type === 'text' ? plain(value) : undefined;
      if (text === undefined) html = staticMarkup(value, node.type === 'svg');
      else fields.push(['text', text]);
    }
    const states = Object.entries(node.states ?? {}).map(([name, pairs]): [string, Style[]] => {
      if (!stateName(name)) throw Error('Invalid Astro state');
      return [name, pairs.map(stylePair)];
    }).filter(([name]) => name !== inherited).sort(([a], [b]) => byRank(a, b));
    let full = withShader(node, stateStyles(node.styles, node.states, inherited).map(stylePair));
    if (node === root) {
      full = borderBox(full.filter(([key]) => !/^(position|inset|top|right|bottom|left)$/.test(key)), states.flatMap(([, pairs]) => pairs));
      full.unshift(['position', 'relative'], ['max-width', '100%'], ['margin-inline', 'auto']);
    }
    const children = (byParent.get(node.id) ?? []).map(child => prepare(child, inherited, inline || tag === 'button' || tag === 'summary', control));
    if (tag === 'details' && !children.some(child => child.tag !== 'summary')) inert.disclosure.add(label);
    if ((tag === 'br' || tag === 'hr') && (children.length || fields.some(([, value]) => value) || html)) throw Error(`Unexpected content in ${tag}`);
    const main = boundary ? node.component ? node : mainOf(doc.nodes, node) : undefined;
    let styles = full, place: Style[] = [], shared: string | undefined;
    if (node !== root && main && clean(node, main, true)) {
      // The main's design and size; the instance's own position and size changes move to its call site.
      const design = withShader(node, main.styles.filter(([key]) => !placement.test(key)).map(stylePair));
      const kept = new Map(design), own = new Map(full);
      const moved = [...full.filter(([key, value]) => kept.get(key) !== value), ...design.filter(([key]) => !own.has(key)).map(([key]): Style => [key, 'unset'])];
      if (moved.every(([key]) => placement.test(key) || /^(min-|max-)?(width|height)$/.test(key))) {
        styles = design;
        place = moved;
        // Inside a button the component renders spans, so it is a separate file from the block one.
        shared = (options.origin ?? '') + '#' + main.id + (inline ? '#inline' : '');
      }
    }
    // Intern the rendered shape, leaving only the ordered text/media values, the variant and placement variable.
    const themed = activeTheme ? [`data-theme="${activeTheme}"`] : [];
    const key = JSON.stringify(shared ? [shared] : [tag, inline, themed, attrs, fields.map(([k]) => k), html, full, states, main?.id,
      children.map(child => [child.shape, child.pick, child.place])]);
    if (!shapes.has(key)) shapes.set(key, shapes.size);
    const layer: Layer = { node, tag, theme: themed, attrs, fields, html, full, styles, place, states, children,
      boundary, main, pick, shared, shape: shapes.get(key)!, inline };
    // A collapsed body makes it a native disclosure, which works as is.
    if (visual && !disclosure(layer)) inert.visual.add(label);
    return layer;
  }

  const tree = prepare(root, shownState(doc.nodes, root.id)), files: [string, string][] = [], shared: SharedFile[] = [];
  const names = new Set(['astro', 'fragment', 'props', 'object', 'string', 'array', 'set', 'map', 'symbol', 'promise', 'componentprops']);
  // Every earlier shared name stays taken, even when its main is not on this page, so a same-named main can never claim it.
  for (const name of [...options.reserved ?? [], ...options.known?.values() ?? []]) names.add(name.toLowerCase());
  const claim = (key: string, base: string) => {
    const name = options.known?.get(key);
    if (!name) return unique(names, base);
    names.add(name.toLowerCase());
    return name;
  };
  const defOf = (node: Node) => node.source && doc.nodes[node.source] || node;
  // A layer's name in code. A default-named text gets its role in its nearest named layer: the price in a fare, the label of a gate.
  function nameOf(item: Layer, context?: string) {
    const { node, tag } = item, def = defOf(node);
    if (node.type !== 'text' || !unnamed(def)) return mainOf(doc.nodes, node)?.name || node.name || tag;
    const value = item.fields.find(([key]) => key === 'text')?.[1] ?? '';
    const first = (byParent.get(def.parent) ?? []).find(sibling => sibling.type === 'text') === def;
    const role = /^h[1-6]$/.test(tag) ? 'heading' : tag === 'button' ? 'button' : tag === 'a' ? 'link' : tag === 'input' ? 'input'
      : money(value) ? 'price' : first ? 'label' : 'value';
    return context ? context + ' ' + role : role;
  }
  const baseName = (layer: Layer) => pascal((mainOf(doc.nodes, layer.node) ?? layer.node).name || 'Board');
  // The page component lifts every component boundary, and repeated sibling structures outside one, into their own files.
  const lifted = (parent: Layer, child: Layer) => child.boundary ||
    (!tree.boundary && child.children.length > 0 && parent.children.filter(other => other.shape === child.shape).length > 1);
  const layoutName = claim('layout', 'Layout');
  const sharedNames = new Map<string, string>();
  (function visit(layer: Layer) {
    for (const child of layer.children) {
      if (!lifted(layer, child)) visit(child);
      else if (child.shared && !sharedNames.has(child.shared)) sharedNames.set(child.shared, claim(child.shared, baseName(child)));
      else if (!child.shared && child.main) warnings.add(`Instances of "${child.main.name}" with overrides stay page components. Move the change to the main to share it.`);
    }
  })(tree);

  const components = new Map<number, Component>();
  function collect(item: Layer, values: string[]) {
    for (const [, value] of item.fields) values.push(value);
    for (const child of item.children) collect(child, values);
  }
  function component(layer: Layer): Call {
    const existing = components.get(layer.shape);
    if (existing) {
      const values: string[] = [];
      collect(layer, values);
      return { part: existing, values, pick: layer.pick };
    }
    const name = layer.shared ? sharedNames.get(layer.shared)! : unique(names, baseName(layer));
    const found = new Set(layer.main ? statesOf(doc.nodes, layer.main.id) : []);
    (function walk(item: Layer) {
      for (const [state] of item.states) found.add(state);
      for (const child of item.children) if (!child.boundary) walk(child);
    })(layer);
    const part: Component = { name, path: `src/components/chort/${layer.shared ? '' : id + '/'}${name}.astro`, props: [], states: layer.boundary ? [...found].sort(byRank) : [] };
    const values: string[] = [], imports = new Map<string, string>(), css: string[] = [], consts: string[] = [];
    const classes = new Set<string>(), used = new Set([...words, ...part.states.length ? ['state'] : []]);
    const reusable = new Map<string, string>(), placed = new Map<string, string>();
    let typed = false;
    const placeClass = (child: Layer) => {
      if (!child.place.length) return '';
      const signature = JSON.stringify(child.place);
      if (!placed.has(signature)) {
        const cls = unique(classes, slug(child.node.name).replace(/^(?=\d)/, 'layer-'), '-');
        placed.set(signature, cls);
        css.push(rule('.' + cls, child.place));
      }
      return placed.get(signature)!;
    };
    const toggle = disclosure(layer), flow = layer === tree ? narrowFlow(tree) : undefined;
    const narrow: string[] = [];
    type At = { scope?: string; context?: string; parent?: Style[] };
    function render(item: Layer, depth: number, at: At = {}): string {
      const { node, fields, states, children } = item;
      const top = item === layer, own = top ? item.styles : item.full;
      // A button holds phrasing content only; a span keeps the block display the div had.
      let tag = item.tag, styles = own;
      if (toggle) {
        if (top) tag = 'details';
        else if (item === layer.children[0]) {
          tag = 'summary';
          styles = [...own, ['cursor', 'pointer']];
        } else styles = [...own, ['display', 'block']];
      } else if (item.inline && /^(?:div|p|h[1-6]|section|article|header|footer|nav|aside|main|ul|ol|li)$/.test(tag)) {
        tag = 'span';
        if (!own.some(([key]) => key === 'display')) styles = [...own, ['display', 'block']];
      }
      const pad = '  '.repeat(depth);
      const def = defOf(node), base = nameOf(item, at.context);
      let { scope } = at, classed = styles.length > 0 || states.length > 0 || item.boundary;
      const mobile = flow?.rules.get(item);
      const signature = JSON.stringify([styles, mobile]);
      const shareable = !item.boundary && !states.length && node.type !== 'svg' && !top;
      const cls = (shareable && reusable.get(signature)) || unique(classes, slug(base).replace(/^(?=\d)/, 'layer-'), '-');
      if (styles.length && (!shareable || !reusable.has(signature))) css.push(rule('.' + cls, styles));
      if (top && layer === tree) css.push(`  :where(.${cls} :global(*)) {\n    box-sizing: content-box;\n  }`);
      if (mobile && (!shareable || !reusable.has(signature))) narrow.push(rule('.' + cls, mobile));
      if (shareable) reusable.set(signature, cls);
      if (item.boundary) scope = cls;
      if (!toggle) for (const [state, pairs] of states) {
        const target = scope && scope !== cls ? `.${scope}${variant(state)} .${cls}` : `.${cls}${variant(state)}`;
        css.push(rule(target, variantStyles(styles, pairs)));
      }
      if (node.type === 'svg') {
        const sizes = ['width', 'height'].filter(axis => own.some(([k]) => k === axis || k === 'min-' + axis || k === 'max-' + axis));
        const display = (list: Style[] = []) => list.filter(([key]) => key === 'display').at(-1)?.[1] ?? '';
        const drawing: Style[] = sizes.map(axis => [axis, '100%']);
        // As on the Draft canvas: in a flex or grid parent, or a block wrapper, the drawing is a block, not text on a baseline.
        if (/^(inline-)?(flex|grid)$/.test(display(at.parent)) || display(own) === 'block') drawing.push(['display', 'block']);
        if (drawing.length) css.push(rule(`.${cls} > svg`, drawing));
        classed ||= drawing.length > 0;
      }
      const native = tag === 'button' || tag === 'input';
      const attrs = [top ? `class:list={["${cls}", className]}` : classed ? `class="${cls}"` : '', ...item.theme].filter(Boolean);
      let inner = item.html;
      if (top && part.states.length) {
        attrs.push(toggle ? 'open={state !== "collapsed"}' : 'data-state={state}');
        if (part.states.includes('disabled')) attrs.push(native ? 'disabled={state === "disabled"}' : 'aria-disabled={state === "disabled" ? "true" : undefined}');
      } else if (!top && item.pick) {
        attrs.push(`data-state="${item.pick}"`, ...item.pick === 'disabled' ? [native ? 'disabled' : 'aria-disabled="true"'] : []);
      }
      attrs.push(...item.attrs);
      for (const [field, value] of fields) {
        const key = unique(used, camel(pascal(base) + (field === 'text' ? '' : pascal(field))));
        part.props.push(key);
        values.push(value);
        if (field === 'text') inner = `{${key}}`;
        else if (field === 'placeholder') attrs.push(`placeholder={${key} || undefined}`);
        else attrs.push(`${field}={${key}}`);
      }
      if (children.length) {
        const lines: string[] = [];
        // Text props take their name from the nearest named layer inside this component.
        const context = !top && node.type !== 'text' && !unnamed(def) ? base : at.context;
        for (let i = 0; i < children.length; i++) {
          if (layer !== tree || !lifted(item, children[i])) {
            lines.push(render(children[i], depth + 1, { scope, context, parent: styles }));
            continue;
          }
          const call = component(children[i]), place = placeClass(children[i]);
          imports.set(call.part.name, call.part.path);
          const run = [call];
          for (let j = i + 1; j < children.length && lifted(item, children[j]); j++) {
            const next = component(children[j]);
            if (next.part !== call.part || placeClass(children[j]) !== place) break;
            run.push(next);
          }
          if (run.length < 2 || !(call.part.props.length || call.part.states.length)) {
            lines.push(element(call, place, pad + '  '));
            continue;
          }
          // Repeated content becomes typed data and one map, not copies of the same call.
          const rows = unique(used, camel(call.part.name) + (/s$/.test(call.part.name) ? 'List' : 's'));
          consts.push(data(rows, call.part.name, run));
          typed = true;
          lines.push(`${pad}  {${rows}.map((item) => (\n${pad}    <${call.part.name}${place ? ` class="${place}"` : ''} {...item} />\n${pad}  ))}`);
          i += run.length - 1;
        }
        inner = '\n' + lines.join('\n') + '\n' + pad;
      }
      if (top) attrs.push('{...attrs}');
      return markup(tag, attrs, inner, pad);
    }
    // Astro hands this page's scope to each child component's root, so its own classes must not reuse those root names.
    if (layer === tree) (function reserve(item: Layer) {
      for (const child of item.children) {
        if (lifted(item, child)) classes.add(slug(nameOf(child)).replace(/^(?=\d)/, 'layer-'));
        else reserve(child);
      }
    })(layer);
    const body = render(layer, 0);
    if (flow && narrow.length) css.push(`  @media (width < ${flow.width}) {\n${narrow.join('\n')}\n  }`);
    const head = [...(typed ? ['import type { ComponentProps } from "astro/types";'] : []),
      ...[...imports].sort(([a], [b]) => a < b ? -1 : 1).map(([name, path]) => `import ${name} from "${relative(part.path, path)}";`)];
    const types = [...part.props.map(key => `  ${key}: string;`), ...part.states.length ? [`  state?: ${part.states.map(s => JSON.stringify(s)).join(' | ')};`] : [], '  class?: string;'];
    const props = list([...part.props, ...part.states.length ? ['state'] : [], 'class: className', '...attrs'], 'const { ', ' } = Astro.props;', '');
    const source = `---\n${head.length ? head.join('\n') + '\n\n' : ''}interface Props {\n${types.join('\n')}\n}\n\n${props}\n${consts.length ? '\n' + consts.join('\n\n') + '\n' : ''}---\n\n${body}\n` +
      (css.length ? `\n<style>\n${css.join('\n\n')}\n</style>\n` : '');
    if (layer.shared) shared.push({ key: layer.shared, name, path: part.path, source, props: part.props, states: part.states });
    else files.push([part.path, source]);
    components.set(layer.shape, part);
    return { part, values, pick: layer.pick };
  }
  const call = component(tree);
  const named = (set: Set<string>) => [...set].slice(0, 5).map(name => JSON.stringify(name)).join(', ') + (set.size > 5 ? ` and ${set.size - 5} more` : '');
  if (inert.button.size) warnings.add(`Buttons with no action: ${named(inert.button)}. Wire each one in source before publishing.`);
  if (inert.link.size) warnings.add(`Links with no destination: ${named(inert.link)}. Add an href before publishing.`);
  if (inert.disclosure.size) warnings.add(`Disclosures with no hidden content: ${named(inert.disclosure)}. Add content after the summary in the Draft.`);
  if (inert.visual.size) warnings.add(`Plain elements styled or named as controls: ${named(inert.visual)}. Make each a button or link in the Draft, or add its behavior in source.`);
  shared.push({ key: 'layout', name: layoutName, path: `src/layouts/${layoutName}.astro`, source: layout, props: ['title'], states: [] });
  const imports = [[call.part.name, call.part.path], [layoutName, `src/layouts/${layoutName}.astro`]].sort(([, a], [, b]) => a < b ? -1 : 1);
  const shaderScript = options.shaders && hasShaders
    ? `\n<script>\n  import { mountShaders } from "${relative('src/pages/page.astro', 'src/scripts/chort-shaders.js')}";\n  mountShaders();\n</script>\n`
    : '';
  const page = `---
${imports.map(([name, path]) => `import ${name} from "${relative('src/pages/page.astro', path)}";`).join('\n')}
import "${sheet}";
---

<${layoutName} title={${literal(root.name)}}>
${element(call, '', '  ')}
</${layoutName}>
${shaderScript}`;
  return { page, files, shared, warnings: [...warnings] };
}
