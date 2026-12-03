import { mergeRuns, type Run } from '../../inspect/richtext.ts';

// The edited element as runs, plus where each character sits so a DOM selection maps to offsets and back.
// Tags map to declarations (b/strong, i/em, u, s, font, span style); a block boundary or <br> is `\n`; nbsp is a space.
type Atom = { node: globalThis.Node; start: number; length: number };
export type Read = { runs: Run[]; els: Element[]; atoms: Atom[]; length: number };

const BLOCK = /^(?:DIV|P|LI|H[1-6]|BLOCKQUOTE|PRE|UL|OL)$/;
// A style attribute split into declarations, keeping the authored text (el.style would expand shorthands).
function declarations(css: string): [string, string][] {
  const result: [string, string][] = [];
  let depth = 0, quote = '', from = 0;
  const push = (part: string) => { const colon = part.indexOf(':'); if (colon > 0) { const name = part.slice(0, colon).trim().toLowerCase(), value = part.slice(colon + 1).trim(); if (name && value) result.push([name, value]); } };
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c; else if (c === '(') depth++; else if (c === ')') depth--;
    else if (c === ';' && !depth) { push(css.slice(from, i)); from = i + 1; }
  }
  push(css.slice(from));
  return result;
}
const addLine = (style: Record<string, string>, keyword: string) => {
  const parts = new Set((style['text-decoration-line'] ?? '').split(/\s+/).filter(Boolean));
  parts.delete('none'); parts.add(keyword);
  style['text-decoration-line'] = ['underline', 'line-through'].filter(part => parts.has(part)).join(' ');
};

export function readRuns(root: HTMLElement): Read {
  const raw: Run[] = [], els: Element[] = [], atoms: Atom[] = [];
  let length = 0;
  const push = (text: string, style: Record<string, string>, el: Element, node: globalThis.Node | null) => {
    if (node) atoms.push({ node, start: length, length: text.length });
    raw.push({ text, style }); els.push(el); length += text.length;
  };
  const ends = () => !raw.length || raw[raw.length - 1].text.endsWith('\n');
  const walk = (el: Element, inherited: Record<string, string>) => {
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3) { const text = (child.nodeValue ?? '').replace(/ /g, ' ').replace(/\r?\n/g, ' '); if (text) push(text, inherited, el, child); continue; }
      if (!(child instanceof Element)) continue;
      if (child.tagName === 'BR') {
        // Chrome's placeholder <br> closing a block is not a line.
        if (!(child === el.lastChild && el !== root && BLOCK.test(el.tagName))) push('\n', inherited, el, child);
        continue;
      }
      const style = { ...inherited };
      const tag = child.tagName;
      if (tag === 'B' || tag === 'STRONG') style['font-weight'] = '700';
      if (tag === 'I' || tag === 'EM') style['font-style'] = 'italic';
      if (tag === 'U') addLine(style, 'underline');
      if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') addLine(style, 'line-through');
      if (tag === 'FONT') { const color = child.getAttribute('color'), face = child.getAttribute('face'); if (color) style.color = color; if (face) style['font-family'] = face; }
      for (const [name, value] of declarations(child.getAttribute('style') ?? '')) {
        if (name === 'text-decoration-line' || name === 'text-decoration' && /^(?:underline|line-through|\s)+$/.test(value)) value.split(/\s+/).forEach(part => addLine(style, part));
        else style[name] = value;
      }
      const block = BLOCK.test(tag);
      if (block && !ends()) push('\n', inherited, el, null);
      walk(child, style);
      if (block && !ends()) push('\n', inherited, el, null);
    }
  };
  walk(root, {});
  // A trailing line break shows nothing in HTML; Chrome adds one so the caret can sit on an empty last line.
  if (raw.length && raw[raw.length - 1].text === '\n') {
    const atom = atoms[atoms.length - 1];
    if (atom?.node.nodeName === 'BR' && atom.start === length - 1) atoms.pop();
    raw.pop(); els.pop(); length--;
  }
  // Keep the element of the first run of each merged group for computed styles.
  const runs = mergeRuns(raw), keep: Element[] = [];
  let index = 0;
  for (const run of runs) { keep.push(els[index]); let taken = 0; while (taken < run.text.length && index < raw.length) taken += raw[index++].text.length; }
  return { runs, els: keep, atoms, length };
}

// A DOM point as a character offset in `read`.
export function offsetOf(read: Read, container: globalThis.Node, offset: number): number {
  const range = document.createRange();
  range.setStart(container, offset);
  for (const atom of read.atoms) {
    if (atom.node === container && atom.node.nodeType === 3) return atom.start + Math.min(offset, atom.length);
    if (range.comparePoint(atom.node, 0) >= 0) return atom.start;
  }
  return read.length;
}

function pointAt(read: Read, root: HTMLElement, offset: number): [globalThis.Node, number] {
  for (const atom of read.atoms) {
    if (offset < atom.start || atom.node.nodeType !== 3 && offset === atom.start) return [atom.node.parentNode!, Array.prototype.indexOf.call(atom.node.parentNode!.childNodes, atom.node)];
    if (atom.node.nodeType === 3 && offset <= atom.start + atom.length) return [atom.node, offset - atom.start];
  }
  return [root, root.childNodes.length];
}

// Text nodes render inside artboard shadow roots; Chrome reports that selection only through the shadow root.
const selectionOf = (root: HTMLElement) => (root.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.() ?? getSelection();

export function selectOffsets(root: HTMLElement, start: number, end: number): void {
  const read = readRuns(root);
  const range = document.createRange();
  range.setStart(...pointAt(read, root, start));
  range.setEnd(...pointAt(read, root, end));
  const selection = selectionOf(root);
  selection?.removeAllRanges();
  selection?.addRange(range);
}

// The selection as offsets inside root, or null when it is not in root.
export function selectionOffsets(root: HTMLElement): { start: number; end: number } | null {
  const selection = selectionOf(root);
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const read = readRuns(root);
  return { start: offsetOf(read, range.startContainer, range.startOffset), end: offsetOf(read, range.endContainer, range.endOffset) };
}
