import { getJsx, stateRank, variants } from '../../shared/jsx.ts';
import { isBoundary, stateName } from '../../shared/states.ts';
import { tailwindTokenMap } from '../../shared/tokens.ts';
import type { Doc, Node, Style } from '../../shared/types.ts';
import { buildByParent, slug } from '../handoff.ts';
import { borderBox } from './astro-box.ts';
import { narrowFlow, type FlowNode } from './astro-flow.ts';
import { declaration } from './astro-values.ts';

// The portable JSX packet stays self-contained. A standalone app can put the same
// declarations in a scoped sheet and reuse its theme instead of arbitrary utilities.
export function reactBoard(doc: Doc, nodeId: string, id: string, sanitized: Parameters<typeof getJsx>[2]) {
  const byParent = buildByParent(doc), names = new Map<string, string>(), used = new Set<string>();
  const tokens = tailwindTokenMap(Object.keys(doc.tokens), doc.tokenMeta);
  const colors = new Map(Object.entries(doc.tokens).map(([key, value]) => [value.toLowerCase(), tokens.get(key)!]));
  const palette = new Map<string, string>();
  const reserved = new Set(tokens.values());
  let nextPaint = 1;
  const paint = (value: string) => {
    const color = value.toLowerCase();
    let name = colors.get(color);
    if (!name) {
      do name = '--' + id + '-paint-' + nextPaint++; while (reserved.has(name));
      palette.set(name, color);
      colors.set(color, name);
    }
    return 'var(' + name + ')';
  };
  const markup = { ...sanitized };
  function tree(node: Node): FlowNode {
    const base = 'board-' + id + (node.id === nodeId ? '' : '__' + slug(node.name));
    let cls = base;
    for (let n = 2; used.has(cls); n++) cls = base + '-' + n;
    used.add(cls);
    names.set(node.id, cls);
    const svg = markup[node.id]?.svg;
    if (svg) markup[node.id] = { svg: svg.replace(/\b(fill|stroke|stop-color)="(#[a-f0-9]{3,8})"/gi,
      (_, key, hex) => key + '="' + paint(hex) + '"') };
    return { node, full: node.styles, boundary: isBoundary(doc.nodes,node), children: (byParent.get(node.id) ?? []).map(tree) };
  }
  const root = tree(doc.nodes[nodeId]);
  root.full = root.full.filter(([key]) => !/^(position|inset|top|right|bottom|left)$/.test(key));
  const flow = narrowFlow(root);
  // Tailwind preflight changes both of these browser defaults in the starter.
  const css = [`:where(.board-${id}) { line-height: normal; }
:where(.board-${id} *) { box-sizing: content-box; }`], narrow: string[] = [];
  const rule = (selector: string, styles: Style[]) => selector + '{' + styles.map(pair => {
    const [key, value] = declaration(pair);
    const mapped = value.replace(/var\(\s*(--[\w-]+)/g, (_, name) => 'var(' + (tokens.get(name) ?? name));
    return key + ':' + (/^(?:color|background|border|box-shadow|text-shadow|outline|fill|stroke)/.test(key) && !mapped.includes('url(')
      ? mapped.replace(/#[a-f0-9]{3,8}\b|\b(?:rgba?|hsla?|ok(?:lch|lab)|lab|lch|hwb)\([0-9.,%\s/+-]+\)/gi, paint) : mapped) + ';';
  }).join('') + '}';
  const mobile = new Set(flow && [...flow.rules.keys()].map(item => item.node.id));
  const reused = new Map<string, string>();
  function styleClass(node: Node, scope?: string, picked?: string) {
    const cls = names.get(node.id)!;
    let styles = node.styles;
    if (node.id === nodeId) {
      styles = borderBox(styles.filter(([key]) => !/^(position|inset|top|right|bottom|left)$/.test(key)));
      styles = [['position','relative'], ['max-width','100%'], ...styles];
    }
    if (!scope && !mobile.has(node.id) && node.type !== 'svg' && node.id !== nodeId && styles.length) {
      const key = JSON.stringify(styles);
      if (reused.has(key)) return reused.get(key)!;
      reused.set(key, cls);
    }
    if (styles.length) css.push(rule('.' + cls, styles));
    if (node.type === 'svg') {
      const sizes: Style[] = [];
      for (const key of ['width','height']) if (styles.some(([k]) => k === key || k === 'min-' + key || k === 'max-' + key)) sizes.push([key,'100%']);
      if (sizes.length) css.push(rule('.' + cls + ' > svg', sizes));
    }
    if (scope) for (const [name, pairs] of Object.entries(node.states ?? {}).sort(([a], [b]) => stateRank(a) - stateRank(b) || (a < b ? -1 : a > b ? 1 : 0))) {
      if (name === picked || !stateName(name)) continue;
      const selectors = variants(name)[2].map(suffix => '.' + names.get(scope) + suffix + (node.id === scope ? '' : ' .' + cls));
      css.push(rule(selectors.join(','), pairs));
    }
    return cls;
  }
  const jsx = getJsx(doc, nodeId, markup, { includeNodeIds:false, includeTokens:false, pretty:true, styleClass });
  if (flow) for (const [item, props] of flow.rules) narrow.push(rule('.' + names.get(item.node.id), props));
  if (flow && narrow.length) css.push('@media (width < ' + flow.width + '){' + narrow.join('\n') + '}');
  return { jsx, css: css.join('\n'), palette: palette.size ? rule(':root', [...palette]) : '' };
}
