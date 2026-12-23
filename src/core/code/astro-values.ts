import { MEDIA_ASSET_PATH } from '../../shared/config.ts';

// Only emit document values as string literals. Keep template delimiters out of Astro source; `$` is inert without `{`.
export const literal = (value: string) => JSON.stringify(value).replace(/[<>{}`\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

export function assetPath(value: string) {
  const path = value.replace(/^\//, '');
  if (!MEDIA_ASSET_PATH.test(path)) throw Error('Astro export requires a local Draft asset');
  return '/' + path;
}

export function declaration([property, value]: [string, string]): [string, string] {
  const unsafe = () => Error(`Unsafe or unsupported Astro CSS declaration: ${property}`);
  if (!/^(?:--[\w-]+|-?[a-zA-Z][\w-]*)$/.test(property) || /[;{}\\`<>@&$\x00-\x1f]|\/\*|(?:expression|image-set|image|src|paint)\s*\(|javascript\s*:/i.test(value)) throw unsafe();
  const stack: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '"' || c === "'") { i = value.indexOf(c, i + 1); if (i < 0) throw unsafe(); }
    else if (c === '(' || c === '[') stack.push(c === '(' ? ')' : ']');
    else if ((c === ')' || c === ']') && stack.pop() !== c) throw unsafe();
  }
  if (stack.length) throw unsafe();
  const css = value.replace(/url\s*\(\s*(['"]?)([^'")\s]+)\1\s*\)/gi, (_, _quote, path: string) =>
    /^#[\w-]+$/.test(path) ? `url(${path})` : `url("${assetPath(path)}")`);
  if (/url\s*\(/i.test(css.replace(/url\((?:#[\w-]+|"\/assets\/[\w.]+")\)/g, ''))) throw unsafe();
  return [property, css];
}

const inlineTags = new Set('span b strong i em u s br'.split(' '));
const svgTags = new Set('svg g path circle ellipse rect line polyline polygon defs clipPath mask linearGradient radialGradient stop title desc'.split(' '));
const svgAttrs = new Set(('xmlns viewBox preserveAspectRatio width height transform d points pathLength id role aria-hidden aria-label focusable ' +
  'x y x1 y1 x2 y2 cx cy rx ry r fx fy fr fill fill-rule fill-opacity color opacity stroke stroke-width stroke-linecap stroke-linejoin ' +
  'stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits ' +
  'vector-effect gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity').split(' '));

// Worker output is HTML, not an Astro template. Accept only a balanced static subset, even when
// sourceSnapshot had no worker. Rebuild tags so no directives, spreads or expressions can enter.
export function staticMarkup(html: string, svg: boolean) {
  const unsupported = () => Error(`Unsafe or unsupported Astro ${svg ? 'SVG' : 'inline text'}`);
  const stack: string[] = [];
  let out = '', root = false;
  const tags = /<\/?([a-zA-Z]+)((?:\s+[\w-]+=(?:"[^"<>]*"|'[^'<>]*'))*)\s*(\/?)>/y;
  for (let i = 0; i < html.length;) {
    if (html[i] !== '<') {
      const next = html.indexOf('<', i);
      const text = html.slice(i, next < 0 ? html.length : next);
      if (svg && !stack.length && text.trim()) throw unsupported();
      out += text.replace(/[{}`$\\]/g, c => `&#${c.charCodeAt(0)};`);
      i += text.length;
      continue;
    }
    tags.lastIndex = i;
    const match = tags.exec(html);
    if (!match) throw unsupported();
    const [raw, tag, attrs, closed] = match;
    i += raw.length;
    if (!(svg ? svgTags : inlineTags).has(tag)) throw unsupported();
    if (raw.startsWith('</')) {
      if (attrs || closed || stack.pop() !== tag) throw unsupported();
      out += `</${tag}>`;
      continue;
    }
    if (svg && !stack.length) {
      if (root || tag !== 'svg') throw unsupported();
      root = true;
    }
    out += '<' + tag;
    for (const [, name, , value] of attrs.matchAll(/([\w-]+)=(["'])(.*?)\2/gs)) {
      if (name === 'style') {
        const styles = value.replaceAll('&quot;', '"').split(';').filter(s => s.trim()).map(pair => {
          const at = pair.indexOf(':');
          if (at < 1) throw unsupported();
          return declaration([pair.slice(0, at).trim(), pair.slice(at + 1).trim()]).join(': ');
        });
        out += ` style="${styles.join('; ').replaceAll('"', '&quot;')}"`;
      } else {
        if (!svg || !svgAttrs.has(name) || /["<>&{}`$\\]|javascript:|url\s*\((?!#[\w-]+\))/i.test(value)) throw unsupported();
        out += ` ${name}="${value}"`;
      }
    }
    if (closed || tag === 'br') out += ' />';
    else { stack.push(tag); out += '>'; }
  }
  if (stack.length || (svg && !root)) throw unsupported();
  return out;
}
