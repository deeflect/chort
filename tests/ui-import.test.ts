import { describe, expect, it } from 'vitest';
import { classifyPaste, clipMarker, fitSize, placeImport, readClipMarker, textNode } from '../src/web/app/editor/logic.ts';

const file = (name: string, type: string) => ({ name, type });
const data = (over: Partial<{ html: string; text: string; files: { name: string; type: string }[] }>) => ({ html: '', text: '', files: [], ...over });

describe('paste marker', () => {
  it('round trips the file and ids, also behind the meta charset Chrome prepends', () => {
    const mark = { file: 'Recipe demo', ids: ['n1', 'n2a'] };
    expect(readClipMarker(clipMarker(mark) + '<div>x</div>')).toEqual(mark);
    expect(readClipMarker(`<meta charset='utf-8'>${clipMarker({ file: 'a -->b', ids: [] })}<p>`)).toEqual({ file: 'a -->b', ids: [] });
  });
  it('rejects missing, malformed and mistyped markers', () => {
    expect(readClipMarker('<div>plain</div>')).toBeNull();
    expect(readClipMarker('<!--chort-clip:%7Bbroken-->')).toBeNull();
    expect(readClipMarker(`<!--chort-clip:${encodeURIComponent(JSON.stringify({ file: 1, ids: [] }))}-->`)).toBeNull();
    expect(readClipMarker(`<!--chort-clip:${encodeURIComponent(JSON.stringify({ file: 'a', ids: [2] }))}-->`)).toBeNull();
  });
});

describe('paste classification', () => {
  const ours = clipMarker({ file: 'f', ids: ['n1'] }) + '<div>copy</div>';
  it('takes our own marker as internal only while the internal copy holds it', () => {
    expect(classifyPaste(data({ html: ours, text: 'copy' }), () => true)).toEqual({ kind: 'internal' });
    expect(classifyPaste(data({ html: ours, text: 'copy' }), () => false)).toEqual({ kind: 'html', html: ours });
  });
  it('orders images, then svg files, then svg text, then html, then text', () => {
    const png = file('a.png', 'image/png'), gif = file('b.gif', 'image/gif'), svg = file('c.svg', 'image/svg+xml'), pdf = file('d.pdf', 'application/pdf');
    const ico = file('favicon.ico', 'image/x-icon'), icoMs = file('app.ico', 'image/vnd.microsoft.icon'), icoBlank = file('plain.ICO', '');
    expect(classifyPaste(data({ html: '<b>x</b>', files: [pdf, png, svg, gif] }), () => false)).toEqual({ kind: 'images', files: [png, gif] });
    expect(classifyPaste(data({ files: [ico, icoMs, icoBlank] }), () => false)).toEqual({ kind: 'images', files: [ico, icoMs, icoBlank] });
    expect(classifyPaste(data({ html: '<b>x</b>', files: [svg] }), () => false)).toEqual({ kind: 'svg', file: svg });
    expect(classifyPaste(data({ files: [file('icon.SVG', '')] }), () => false)).toMatchObject({ kind: 'svg' });
    const markup = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>\n';
    expect(classifyPaste(data({ text: markup, html: '<pre>escaped</pre>' }), () => false)).toEqual({ kind: 'svg', svg: markup });
    expect(classifyPaste(data({ html: "<meta charset='utf-8'><p>Hi</p>", text: 'Hi' }), () => false)).toMatchObject({ kind: 'html' });
    expect(classifyPaste(data({ html: "<meta charset='utf-8'><!--x-->", text: 'Hi' }), () => false)).toEqual({ kind: 'text', text: 'Hi' });
    expect(classifyPaste(data({ text: 'a <svg> b' }), () => false)).toEqual({ kind: 'text', text: 'a <svg> b' });
    expect(classifyPaste(data({ text: '  ', files: [pdf] }), () => false)).toBeNull();
  });
  it('reads each leading SVG comment once and stops on malformed markup', () => {
    const svg = '<?xml version="1.0"?>\n<!----> <!-- logo -->\n<!DOCTYPE svg><SVG></SVG>';
    expect(classifyPaste(data({ text: svg }), () => false)).toEqual({ kind: 'svg', svg });
    for (const text of ['<!-- unclosed <svg></svg>', '<!-- a -->x<!-- b --><svg></svg>', '<!-- -->'.repeat(6250) + '!']) {
      expect(classifyPaste(data({ text }), () => false)).toEqual({ kind: 'text', text });
    }
  });
  it('explains Figma layers instead of importing their private buffer', () => {
    expect(classifyPaste(data({ html: '<span data-metadata="<!--(figmeta)x(/figmeta)-->"></span><span data-buffer="<!--(figma)AAA(/figma)-->"></span>' }), () => false)).toMatchObject({ kind: 'unsupported' });
  });
});

describe('import placement', () => {
  const text = textNode('a < b\nnext');
  it('builds an escaped text node', () => {
    expect(text).toMatchObject({ type: 'text', text: 'a &lt; b<br>next', name: 'a < b\nnext' });
  });
  it('scales images down to fit, never up', () => {
    expect(fitSize({ width: 2000, height: 1000 }, { width: 500, height: 500 })).toEqual({ width: 500, height: 250 });
    expect(fitSize({ width: 20, height: 10 }, { width: 500, height: 500 })).toEqual({ width: 20, height: 10 });
    expect(fitSize({ width: 20, height: 10 })).toEqual({ width: 20, height: 10 });
  });
  it('goes into a node in flow, or absolute at a drop point', () => {
    expect(placeImport([text], { parent: 'n1', before: 'n2', page: false })).toEqual({ parent: 'n1', before: 'n2', nodes: [text] });
    expect(placeImport([text], { parent: 'n1', page: false, point: { x: 10.4, y: 20.6 } }).nodes[0].styles).toEqual([['position', 'absolute'], ['left', '10px'], ['top', '21px']]);
  });
  it('makes one artboard on the page, centred on the point when its size is known', () => {
    const board = { type: 'frame' as const, name: 'Hero', styles: [['width', '200px'], ['height', '100px']] as [string, string][] };
    expect(placeImport([board], { parent: 'p', page: true, point: { x: 500, y: 300 }, center: true })).toEqual({ parent: 'p', nodes: [{ ...board, styles: [...board.styles, ['color', '#000000'], ['left', '400px'], ['top', '250px']] }] });
    const image = { type: 'image' as const, name: 'Photo', src: 'assets/x.png', styles: [['width', '40px'], ['height', '30px']] as [string, string][] };
    const wrapped = placeImport([image], { parent: 'p', page: true, point: { x: 100, y: 100 } }).nodes[0];
    expect(wrapped).toEqual({ type: 'frame', name: 'Photo', styles: [['width', '40px'], ['height', '30px'], ['color', '#000000'], ['left', '100px'], ['top', '100px']], children: [image] });
    const hug = { type: 'frame' as const, name: 'Card', styles: [['width', '220px']] as [string, string][] };
    expect(placeImport([hug], { parent: 'p', page: true, point: { x: 100, y: 100 }, center: true }).nodes[0]).toEqual({ ...hug, styles: [['width', '220px'], ['color', '#000000'], ['left', '100px'], ['top', '100px']] });
    const loose = placeImport([text, image], { parent: 'p', page: true, point: { x: 100, y: 100 }, center: true }).nodes[0];
    expect(loose).toMatchObject({ type: 'frame', name: 'Pasted', styles: [['width', 'fit-content'], ['height', 'fit-content'], ['color', '#000000'], ['left', '100px'], ['top', '100px']] });
  });
});
