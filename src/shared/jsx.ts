import type { Doc, Node } from './types.ts';
import { mapShaderColors, serializeShader, shaderFallback } from './shader.ts';
import { isBoundary, mainOf, shownState, stateStyles } from './states.ts';
import { TAILWIND_TOKEN_NAMESPACE, isSelfAlias, tailwindTokenMap, tailwindTokenName, themeDeclarations } from './tokens.ts';
export { TAILWIND_TOKEN_NAMESPACE, tailwindTokenName };

const unsafeTags = new Set(['script', 'iframe', 'object', 'embed', 'style', 'link', 'meta', 'base']);
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const safeTag = (value: string | undefined, fallback: string) => value && /^[a-z][a-z0-9-]*$/i.test(value) && !unsafeTags.has(value.toLowerCase()) ? value : fallback;
const encode = (value: string) => value.replace(/\\/g, '\\\\').replace(/_/g, '\\_').replace(/\s/g, '_').replace(/\]/g, '\\]');
const safeDeclaration = (cssName: string, value: string) => /^(?:--[-_a-zA-Z0-9]+|[-a-zA-Z][-_a-zA-Z0-9]*)$/.test(cssName) && !/[;{}'"\\&<>\[\]]/.test(value);
// A state delta goes into a rule (a <style> template literal or a Tailwind class), so it may not end its declaration early: no ; { } \ ` < > & newline or /*, and quotes, () and [] balanced.
function stateDeclaration(property: string, value: string): boolean {
  if (!/^(?:--[-_a-zA-Z0-9]+|[-a-zA-Z][-_a-zA-Z0-9]*)$/.test(property) || /[;{}\\`<>&\n\r]|\/\*/.test(value)) return false;
  const open: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '"' || c === "'") { i = value.indexOf(c, i + 1); if (i < 0) return false; }
    else if (c === '(' || c === '[') open.push(c === '(' ? ')' : ']');
    else if ((c === ')' || c === ']') && open.pop() !== c) return false;
  }
  return !open.length;
}
const STATE_ORDER = ['hover', 'focus', 'pressed', 'disabled'];
export const stateRank = (name: string) => { const at = STATE_ORDER.indexOf(name); return at < 0 ? STATE_ORDER.length : at; };
const commentText = (text: string) => text.replace(/\*\//g, '* /').replace(/\s+/g, ' ');
// State selectors: [Tailwind variant on the root, the same as a group variant, CSS on the root]; any other name is custom (data-state).
const VARIANTS: Record<string, [string[], string[], string[]]> = {
  hover: [['hover'], ['group-hover'], [':hover']], pressed: [['active'], ['group-active'], [':active']], focus: [['focus-visible'], ['group-focus-visible'], [':focus-visible']],
  disabled: [['disabled', 'aria-disabled'], ['group-disabled', 'group-aria-disabled'], [':disabled', '[aria-disabled="true"]']],
};
export const variants = (name: string) => Object.hasOwn(VARIANTS, name) ? VARIANTS[name] : [[`data-[state=${name}]`], [`group-data-[state=${name}]`], [`[data-state="${name}"]`]];
const styleName = (name: string) => name.startsWith('--') || !/^[-a-zA-Z0-9]+$/.test(name) ? name : name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
function style(node: Node, tokens: [string, string][] = [], reset = false, includePositioning = true, format: 'inline-styles' | 'tailwind' = 'inline-styles', extra: string[] = []) {
  const values = new Map<string, { value: string; important: boolean }>();
  if (reset) { values.set('all', { value: 'unset', important: false }); values.set('display', { value: 'block', important: false }); }
  for (const [key, value] of [...tokens, ...node.styles]) {
    if (!includePositioning && ['position', 'top', 'right', 'bottom', 'left'].includes(key)) continue;
    const name = styleName(key);
    const important = /!important\s*$/i.test(value);
    if (values.get(name)?.important && !important) continue;
    values.delete(name);
    values.set(name, { value: important ? value.replace(/\s*!important\s*$/i, '') : value, important });
  }
  const important: [string, string][] = [];
  for (const [name, entry] of values) {
    if (entry.important) {
      important.push([name.startsWith('--') ? name : name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`), entry.value]);
      values.delete(name);
    }
  }
  const inline = new Map(values);
  const classes: string[] = [];
  if (format === 'tailwind' && !node.styles.some(([name]) => name === 'all')) {
    inline.clear();
    const cssNames = [...values.keys()].map(name => name.startsWith('--') ? name : name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`));
    const family = (name: string) => {
      if (name.startsWith('border')) return 'border';
      if (name.startsWith('background')) return 'background';
      if (name === 'gap' || name.endsWith('-gap')) return 'gap';
      if (name === 'font' || name.startsWith('font-') || name === 'line-height') return 'font';
      if (name.startsWith('flex')) return 'flex';
      if (name.startsWith('grid')) return 'grid';
      if (name.startsWith('margin')) return 'margin';
      if (name.startsWith('padding')) return 'padding';
      if (name.startsWith('outline')) return 'outline';
      if (name.startsWith('animation')) return 'animation';
      if (name.startsWith('transition')) return 'transition';
      if (name.startsWith('text-decoration')) return 'text-decoration';
      return null;
    };
    for (const [name, entry] of values) {
      const cssName = name.startsWith('--') ? name : name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
      const encoded = encode(entry.value);
      if (name === 'all') { classes.push(`[all:${encoded}]`); continue; }
      const overlaps = cssNames.some(other => other !== cssName && (other.startsWith(`${cssName}-`) || cssName.startsWith(`${other}-`) || !!family(cssName) && family(cssName) === family(other) || cssName === 'inset' && ['top', 'right', 'bottom', 'left'].includes(other) || other === 'inset' && ['top', 'right', 'bottom', 'left'].includes(cssName)));
      if (!safeDeclaration(cssName, entry.value) || overlaps) { inline.set(name, entry); continue; }
      const compact = cssName === 'display' ? ({ block: 'block', flex: 'flex', grid: 'grid', 'inline-flex': 'inline-flex', inline: 'inline', 'inline-block': 'inline-block', none: 'hidden' } as Record<string, string>)[entry.value] : cssName === 'position' ? ({ absolute: 'absolute', relative: 'relative', fixed: 'fixed', sticky: 'sticky' } as Record<string, string>)[entry.value] : undefined;
      classes.push(`${compact ?? `[${cssName}:${encoded}]`}${reset ? '!' : ''}`);
    }
  }
  classes.push(...extra);
  const classAttr = classes.length ? ` className="${classes.join(' ')}"` : '';
  const attr = inline.size ? ` style={{${[...inline].map(([name, entry]) => `${JSON.stringify(name)}: ${JSON.stringify(entry.value)}`).join(', ')}}}` : '';
  const svgWidth = node.type === 'svg' && node.styles.some(([name]) => ['width', 'min-width', 'max-width'].includes(name));
  const svgHeight = node.type === 'svg' && node.styles.some(([name]) => ['height', 'min-height', 'max-height'].includes(name));
  const actions = [
    ...important.map(([name, value]) => `el.style.setProperty(${JSON.stringify(name)}, ${JSON.stringify(value)}, "important");`),
    ...(svgWidth ? [`el.querySelector("svg")?.style.setProperty("width", "100%");`] : []),
    ...(svgHeight ? [`el.querySelector("svg")?.style.setProperty("height", "100%");`] : []),
  ];
  const ref = actions.length ? ` ref={el => { if (el) { ${actions.join(' ')} } }}` : '';
  return classAttr + attr + ref;
}

// `includeTokens: false` leaves the doc tokens off the root (a handoff ships them in tokens.css); `sizes` receives each rendered node's JSX length; `place` may swap children for placeholder strings; `offset` renders the node's children from that index as a fragment.
export type JsxOptions = { styleClass?: (node: Node, scope?: string, picked?: string) => string; includeNodeIds?: boolean; includeTokens?: boolean; includeRootPositioning?: boolean; resetStyles?: boolean; format?: 'inline-styles' | 'tailwind'; tokenMap?: Map<string, string>; pretty?: boolean; offset?: number; sizes?: Map<string, number>; place?: (parent: Node, children: Node[], from: number) => (Node | string)[] };
const GENERIC_LAYER_NAME = /^(?:Frame|Text|Image|Video|SVG|Div|Container|Group|Layer)$/i;
export function getJsx(doc: Doc, nodeId: string, sanitized: Record<string, { text?: string; svg?: string }>, options: JsxOptions = {}): string {
  const node = doc.nodes[nodeId];
  if (!node) throw new Error(`Node not found: ${nodeId}`);
  let rootTheme = node.theme;
  for (let at = doc.nodes[node.parent]; at && !rootTheme; at = doc.nodes[at.parent]) rootTheme = at.theme;
  const byParent = new Map<string, Node[]>();
  for (const child of Object.values(doc.nodes).sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0)) (byParent.get(child.parent) ?? byParent.set(child.parent, []).get(child.parent)!).push(child);
  const kids = (item: Node) => byParent.get(item.id) ?? [];
  const pretty = Boolean(options.pretty);
  const list = (parent: Node, children: Node[], from: number, depth: number) => (options.place ? options.place(parent, children, from) : children).map(child => typeof child === 'string' ? (pretty ? `${'  '.repeat(depth)}${child}` : child) : write(child, false, depth)).join(pretty ? '\n' : '');
  const write = (item: Node, isRoot = false, depth = 0): string => { const out = render(item, isRoot, depth); options.sizes?.set(item.id, out.length); return out; };
  // Component states: a main or instance root inside the exported tree scopes its nodes' state deltas (a nested one keeps its own scope).
  const tailwind = options.format === 'tailwind';
  const tokenMap = options.tokenMap ?? (tailwind ? tailwindTokenMap(Object.keys(doc.tokens), doc.tokenMeta) : undefined);
  const rewriteTokens = (value: string) => tokenMap ? value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)/g, (match, token: string) => match.replace(token, tokenMap.get(token) ?? token)) : value;
  const up = (item: Node) => { for (let at: Node | undefined = item; at; at = at.id === nodeId ? undefined : doc.nodes[at.parent]) if (isBoundary(doc.nodes, at)) return at.id; };
  const rules = new Map<string, string[]>(); // scope root -> its state classes were used (tailwind) or its CSS rules (inline styles)
  const skipped = new Map<string, string[]>(); // scope root -> one JSX comment per state declaration this format cannot carry
  const states = (item: Node, scope: string, picked: string | undefined): { classes: string[]; data: boolean } => {
    const classes: string[] = [];
    let data = false;
    // Fixed order (hover, focus, pressed, disabled, then custom names): a later rule wins at equal specificity.
    for (const [name, pairs] of Object.entries(item.states ?? {}).sort(([a], [b]) => stateRank(a) - stateRank(b) || (a < b ? -1 : a > b ? 1 : 0))) {
      if (name === picked) continue;
      const safe: [string, string][] = [];
      for (const [property, raw] of pairs) {
        const bare = rewriteTokens(raw.replace(/\s*!important\s*$/i, '')), value = tailwind && !bare.includes("'") ? bare.replace(/"/g, "'") : bare; // className="..." cannot hold "
        if (stateDeclaration(property, value) && !(tailwind && value.includes('"'))) safe.push([property, value]);
        else (skipped.get(scope) ?? skipped.set(scope, []).get(scope)!).push(`{/* ${commentText(`state ${name} of ${JSON.stringify(item.name)} (${item.id}): ${property} is not exported`)} */}`);
      }
      if (!safe.length) continue;
      const [onRoot, onGroup, css] = variants(name), root = item.id === scope;
      const found = rules.get(scope) ?? rules.set(scope, []).get(scope)!;
      if (tailwind) for (const prefix of root ? onRoot : onGroup.map(group => `${group}/c${scope}`)) for (const [property, value] of safe) classes.push(`${prefix}:[${property}:${encode(value)}]!`);
      else { found.push(`${css.map(selector => `[data-c="${scope}"]${selector}${root ? '' : ` [data-n="${item.id}"]`}`).join(',')}{${safe.map(([property, value]) => `${property}:${value} !important`).join(';')}}`); data = !root; }
    }
    return { classes, data };
  };
  const render = (item: Node, isRoot: boolean, depth: number): string => {
    const children = kids(item);
    const tag = item.type === 'svg' ? 'div' : safeTag(item.tag, item.type === 'image' ? 'img' : item.type === 'video' ? 'video' : 'div');
    const scope = up(item), picked = shownState(doc.nodes, item.id); // the canvas pick, also from a boundary above the exported node
    const own = scope && !options.styleClass ? states(item, scope, picked) : { classes: [], data: false };
    // A property a state rule sets drops a base !important: on the canvas the state replaces the base pair, and an inline !important would beat the rule.
    const ruled = new Set(scope ? Object.values(item.states ?? {}).flatMap(pairs => pairs.map(([property]) => property)) : []);
    const base = { ...item, styles: stateStyles(item.styles, item.states, picked).map(([property, value]) => [property, rewriteTokens(ruled.has(property) ? value.replace(/\s*!important\s*$/i, '') : value)] as [string, string]) };
    const inner = item.type === 'frame' ? list(item, children, 0, depth + 1) : '';
    const group = scope === item.id && rules.has(item.id), css = group && !tailwind ? rules.get(item.id)!.join('') : '', notes = scope === item.id ? skipped.get(item.id)?.join('') ?? '' : '';
    // A shader frame exports a static gradient fallback (when it has no fill of its own) and its params as data-shader; media nodes keep their source and export data-shader.
    const hasShader = !!item.shader && (item.type === 'frame' || item.type === 'image' || item.type === 'video');
    const exportedShader = hasShader ? (tokenMap ? mapShaderColors(item.shader!, rewriteTokens) : item.shader!) : undefined;
    const shaded = base.type === 'frame' && exportedShader ? { ...base, styles: base.styles.some(([name]) => ['background', 'background-color', 'background-image'].includes(name)) ? base.styles : [['background', shaderFallback(exportedShader)] as [string, string], ...base.styles] } : base;
    const theme = isRoot ? rootTheme : item.theme;
    const data = `${group && !tailwind ? ` data-c="${item.id}"` : ''}${own.data ? ` data-n="${item.id}"` : ''}${scope === item.id && item.state ? ` data-state="${item.state}"` : ''}${theme ? ` data-theme="${theme}"` : ''}`;
    const overrides = theme && doc.themes?.[theme];
    const rootTokens: [string, string][] = (isRoot || overrides) && options.includeTokens !== false
      ? Object.entries(isRoot ? { ...doc.tokens, ...overrides } : themeDeclarations(Object.entries(doc.tokens), overrides || {}))
          .map(([name, value]): [string, string] => [tokenMap?.get(name) ?? name, rewriteTokens(value)])
          .filter(([mapped, value]) => !isSelfAlias(mapped, value))
      : [];
    const styling = options.styleClass ? ` className="${options.styleClass(shaded, scope, picked)}"` :
      style(shaded, rootTokens, Boolean(options.resetStyles) && (item.type === 'frame' || item.type === 'text'), !isRoot || options.includeRootPositioning !== false, options.format, [...group && tailwind ? [`group/c${item.id}`] : [], ...own.classes]);
    const attrs = `${options.includeNodeIds === false ? '' : ` id={${JSON.stringify(item.id)}}`}${exportedShader ? ` data-shader={${JSON.stringify(serializeShader(exportedShader))}}` : ''}${data}${styling}`;
    const pad = pretty ? '  '.repeat(depth) : '';
    let label = '';
    if (pretty && !isRoot) {
      const main = mainOf(doc.nodes, item);
      if (item.component) label = `Component: ${item.name}`;
      else if (main) label = `${item.name} (instance of ${main.name}${item.state ? `, state: ${item.state}` : ''})`;
      else if (item.type === 'frame' && item.name.trim() && !GENERIC_LAYER_NAME.test(item.name.trim())) label = item.name;
    }
    const prefix = label ? `${pad}{/* ${commentText(label)} */}\n` : '';
    if (item.type === 'image') return `${prefix}${pad}<${tag}${attrs} ${item.src ? `src={${JSON.stringify(item.src)}} ` : ''}${item.depthSrc ? `data-depth-src={${JSON.stringify(item.depthSrc)}} ` : ''}alt={${JSON.stringify(item.alt ?? (item.src ? item.name : ''))}} />`;
    if (item.type === 'text' && tag === 'input') return `${prefix}${pad}<input${attrs} type={${JSON.stringify(item.inputType ?? 'text')}}${item.placeholder !== undefined ? ` placeholder={${JSON.stringify(item.placeholder)}}` : ''} />`;
    if (item.type === 'video') return `${prefix}${pad}<${tag}${attrs}${item.src ? ` src={${JSON.stringify(item.src)}}` : ''}${item.video?.loop ? ' loop' : ''}${item.video?.muted ? ' muted' : ''}${item.video?.autoplay ? ' autoPlay' : ''} playsInline />`;
    if (voidTags.has(tag)) return `${prefix}${pad}<${tag}${attrs} />`;
    if (item.type === 'svg') {
      if (sanitized[item.id]?.svg === undefined) throw Error(`Missing sanitized SVG: ${item.id}`);
      return `${prefix}${pad}<${tag}${attrs} dangerouslySetInnerHTML={{__html: ${JSON.stringify(sanitized[item.id].svg)}}} />`;
    }
    if (item.type === 'text') {
      const text = sanitized[item.id]?.text;
      if (text === undefined) throw Error(`Missing sanitized text: ${item.id}`);
      return text.includes('<') || text.includes('&') ? `${prefix}${pad}<${tag}${attrs} dangerouslySetInnerHTML={{__html: ${JSON.stringify(text)}}} />` : `${prefix}${pad}<${tag}${attrs}>{${JSON.stringify(text)}}</${tag}>`;
    }
    // !important: the canvas writes every style inline, and an inline style outranks any rule without it.
    if (pretty && (notes || css || inner)) {
      const parts = [
        ...(notes ? [`${pad}  ${notes}`] : []),
        ...(css ? [`${pad}  <style>{\`${css}\`}</style>`] : []),
        ...(inner ? [inner] : []),
      ];
      return `${prefix}${pad}<${tag}${attrs}>\n${parts.join('\n')}\n${pad}</${tag}>`;
    }
    return `${prefix}${pad}<${tag}${attrs}>${notes}${css ?`<style>{\`${css}\`}</style>` : ''}${inner}</${tag}>`;
  };
  return options.offset === undefined ? write(node, true, 0) : `<>${list(node, kids(node).slice(options.offset), options.offset, 0)}</>`;
}
