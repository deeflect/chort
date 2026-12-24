import { describe, expect, it } from 'vitest';
import type { Node } from '../src/shared/types.ts';
import { align, authored, bind, detach, blank, byState, read, sections, shownExtras, toggleDeclaration, unclaimed, write } from '../src/web/inspect/model.ts';
import { parseTransform, readKind, writeKind } from '../src/web/inspect/transform.ts';
import { percentOf, readSize, sizeLabel, writeSize } from '../src/web/inspect/size.ts';
import { bindSides, boundSides, rawSides, tokenSides, decoration, expand, fold, readBorder, readBorderSides, readFeatures, readOutline, readSides, readSidesCss, writeLines, clamped, readStroke, readUnderline, removeBorder, toggleBorder, truncated, writeBorder, writeBorderSides, writeDecoration, writeFeature, writeOutline, writeSides, writeStroke, writeTruncate, writeWrap } from '../src/web/inspect/box.ts';
import { centerOffset, place, readPins, readScale } from '../src/web/inspect/position.ts';
import { removeMask } from '../src/web/inspect/mask.ts';
import { addFill, convertLayer, editFill, moveFill, parseGradient, readFill, removeFill, setFillTokens, solidText, textGradient, toggleFill, writeTextGradient, type Layer } from '../src/web/inspect/fill.ts';
import { formatCss, hexToHsv, hsvToHex, looseColor, parseCss, rgbToHex, shortCss } from '../src/web/inspect/color.ts';
import { effects, moveEffect, removeEffect, toggleEffect, writeEffect } from '../src/web/inspect/effects.ts';
import { markupColours, replaceColour, selectionColours } from '../src/web/inspect/palette.ts';
import { bounds, fit, fromD, toD, type Path } from '../src/web/inspect/path.ts';
import { editablePath, hitSegment, insertPoint, moveAnchor, moveHandle, pointAt, removePoint, replacePath, toggleSmooth, viewBoxOf } from '../src/web/inspect/pathedit.ts';
import { placeBeside } from '../src/web/inspect/presets.ts';
import { hasMark, MIXED, rangeValue, setRange, styleRange, toggleRange, toHtml, type Run } from '../src/web/inspect/richtext.ts';
import type { Doc } from '../src/shared/types.ts';
import { applyStyle, detachStyle, styleOf, textStyles } from '../src/web/inspect/textstyle.ts';

const node = (id: string, type: Node['type'], styles: Node['styles'] = []): Node => ({ id, type, name: id, parent: 'p', order: id, styles });

describe('inspector model', () => {
  it('returns the selection sections from the UI table', () => {
    expect(sections([])).toEqual(['page', 'tokens']);
    expect(sections([node('a', 'frame')])).toEqual(['notes', 'header', 'layout', 'flex', 'fill', 'grid', 'export']);
    expect(sections([node('f', 'frame', [['display', 'flex']])], { parent: node('a', 'frame') })).toEqual(['notes', 'header', 'layout', 'motion', 'flex', 'appearance', 'fill', 'border', 'outline', 'effects', 'mask', 'export']);
    expect(sections([node('t', 'text')], { parent: node('a', 'frame') })).toContain('text');
    expect(sections([node('s', 'svg')], { parent: node('a', 'frame') })).toContain('border');
    expect(sections([node('i', 'image')], { parent: node('a', 'frame') })).toContain('fill');
    const parent = { parent: node('a', 'frame') };
    expect(sections([node('f', 'frame')], parent)).toEqual(['notes', 'header', 'layout', 'motion', 'flex', 'appearance', 'fill', 'border', 'outline', 'effects', 'mask', 'export']);
    expect(sections([node('t', 'text')], parent)).toEqual(['notes', 'header', 'layout', 'motion', 'text', 'appearance', 'stroke', 'fill', 'background', 'border', 'outline', 'effects', 'mask']);
    expect(sections([node('t', 'text', [['text-decoration', 'underline']])], parent)).toEqual(['notes', 'header', 'layout', 'motion', 'text', 'appearance', 'underline', 'stroke', 'fill', 'background', 'border', 'outline', 'effects', 'mask']);
    expect(sections([node('i', 'image')], parent)).toEqual(['notes', 'header', 'layout', 'motion', 'image', 'appearance', 'fill', 'border', 'outline', 'effects', 'mask', 'export']);
    expect(sections([node('v', 'video')], parent)).toEqual(['notes', 'header', 'layout', 'motion', 'image', 'appearance', 'fill', 'border', 'outline', 'effects', 'mask', 'export']);
    expect(unclaimed(node('v', 'video', [['object-fit', 'cover']]))).toEqual([]);
    expect(sections([node('s', 'svg')], parent)).toEqual(['notes', 'header', 'layout', 'motion', 'appearance', 'fill', 'border', 'outline', 'effects', 'mask', 'export']);
    expect(sections([node('a', 'frame'), node('b', 'text')], parent)).toEqual(['header', 'align', 'layout', 'appearance', 'fill']);
    expect(sections([node('a', 'frame'), node('b', 'text')], parent, true)).toEqual(['header', 'align', 'layout', 'appearance', 'fill', 'colours']);
  });
  it('puts set sections first and the empty ones after, the tail last', () => {
    const ids = ['notes', 'header', 'layout', 'flex', 'fill', 'stroke', 'outline', 'shadow', 'inner', 'filters', 'mask', 'css', 'export'];
    const set = { ...node('f', 'frame', [['outline', '1px solid red'], ['box-shadow', 'inset 0 1px 2px #000']]), off: [['background-color', 'red']] as Node['styles'] };
    expect(byState(ids, id => blank(set, id))).toEqual(['notes', 'header', 'layout', 'fill', 'outline', 'inner', 'flex', 'stroke', 'shadow', 'filters', 'mask', 'css', 'export']);
  });
  it('shows Fill or Fit for W and H unless the size is fixed', () => {
    const row = node('r', 'frame', [['display', 'flex']]);
    expect(sizeLabel(readSize(node('n', 'frame', [['flex', '1']]), row, 'width'))).toBe('Fill');
    expect(sizeLabel(readSize(node('n', 'frame'), row, 'width'))).toBe('Fit');
    expect(sizeLabel(readSize(node('n', 'frame', [['width', '120px']]), row, 'width'))).toBeNull();
    expect(sizeLabel(readSize(node('n', 'frame', [['width', '50%']]), row, 'width'))).toBeNull();
  });
  it('preserves raw CSS no control can round trip and detaches token literals', () => {
    const n = node('f', 'frame', [['background', 'url(assets/a.png) center / cover'], ['box-shadow', '1px 1px red, 2px 2px blue'], ['background-color', 'var(--color-brand)']]);
    expect(unclaimed(n)).toEqual([]);
    expect(read('fill', [n], { computed: { f: { 'background-color': 'rgb(1, 2, 3)' } } }).token).toBe('--color-brand');
    expect(read('fill', [n], { computed: { f: { 'background-color': 'rgb(1, 2, 3)' } } }).value).toBe('rgb(1, 2, 3)');
    expect(write('fill', 'rgb(1, 2, 3)', [n])).toEqual({ ids: ['f'], set: [['background-color', 'rgb(1, 2, 3)']], remove: ['background-color'] });
    expect(bind('fill', '--color-brand', [n]).set).toEqual([['background-color', 'var(--color-brand)']]);
    // Mixed compares what is shown: two unsized nodes that measure differently are mixed.
    expect(read('width', [node('a', 'frame'), node('b', 'frame')], { computed: { a: { width: '10px' }, b: { width: '20px' } } }).mixed).toBe(true);
    // Agent dots: only properties edited on an existing node, never every field of a node the agent created.
    expect(read('width', [node('a', 'frame')], { touched: { a: '*' } }).byAgent).toBe(false);
    expect(read('width', [node('a', 'frame')], { touched: { a: ['width'] } }).byAgent).toBe(true);
    expect(detach('fill', [n], { computed: { f: { 'background-color': 'rgb(1, 2, 3)' } } }).set).toEqual([['background-color', 'rgb(1, 2, 3)']]);
  });
  it('reads a colour-only background as the fill and keeps represented declarations out of CSS', () => {
    const n = node('f', 'frame', [['display', 'flex'], ['flex-shrink', '0'], ['box-sizing', 'border-box'], ['background', '#fff'], ['justify-content', 'space-around'], ['align-items', 'center']]);
    // space-around and space-evenly are Distribute options in the Flex popover.
    expect(unclaimed(n)).toEqual([]);
    expect(unclaimed(node('b', 'frame', [['display', 'flex'], ['justify-content', 'space-between']]))).toEqual([]);
    // Off flex (grid, say) gap is a Layout field like padding.
    expect(unclaimed(node('b', 'frame', [['padding', '8px'], ['gap', '4px']]))).toEqual([]);
    expect(read('fill', [n]).value).toBe('#fff');
    const gradient = node('g', 'frame', [['background', 'linear-gradient(red,blue)']]);
    expect(write('fill', '#000', [n, gradient]).updates).toEqual([
      { id: 'f', set: [['background-color', '#000']], remove: ['background-color', 'background'] },
      { id: 'g', set: [['background-color', '#000']], remove: ['background-color'] }]);
    expect(toggleDeclaration(n, 'background-color').updates).toEqual([{ id: 'f', remove: ['background-color', 'background'], off: [['background-color', '#fff']] }]);
    expect(unclaimed(node('t', 'text', [['background', '#fff']]))).toEqual([]);
    expect(unclaimed(node('n', 'frame', [['background', 'none'], ['flex-shrink', '1']]))).toEqual([]);
  });
  it('claims a text button padding and background as fields, not while a text gradient is live', () => {
    expect(unclaimed(node('t', 'text', [['padding', '14px 20px'], ['background-color', '#D6453D']]))).toEqual([]);
    const live = node('t', 'text', [['background-image', 'linear-gradient(red, blue)'], ['background-clip', 'text'], ['background-color', '#D6453D']]);
    expect(unclaimed(live)).toContainEqual(['background-color', '#D6453D']);
    expect(sections([live], { parent: node('a', 'frame') })).not.toContain('background');
    expect(unclaimed(node('t', 'text', [['padding', '1rem']]))).toEqual([]);
  });
  it('uses distinct offsets for absolute and all six alignments', () => {
    const a = node('a', 'frame'), b = node('b', 'frame');
    const facts = { parentBox: { x: 10, y: 20, width: 200, height: 100 }, boxes: { a: { x: 30, y: 45, width: 20, height: 10 }, b: { x: 80, y: 55, width: 30, height: 15 } } };
    const absolute = write('position', 'absolute', [a, b], facts).updates!;
    expect(absolute.map(update => update.set)).toEqual([[['position', 'absolute'], ['left', '20px'], ['top', '25px']], [['position', 'absolute'], ['left', '70px'], ['top', '35px']]]);
    for (const direction of ['left', 'center', 'right', 'top', 'middle', 'bottom'] as const) expect(align(direction, [a, b], facts).updates).toHaveLength(2);
    // The containing block is often not the parent: offsets count from it, the alignment target stays the parent.
    const block = { ...facts, block: { x: 0, y: 0, width: 400, height: 300 } };
    expect(write('position', 'absolute', [a], block).updates![0].set).toEqual([['position', 'absolute'], ['left', '30px'], ['top', '45px']]);
    expect(align('left', [a], block).updates![0].set).toEqual([['left', '10px']]);
  });
  it('reads and writes size modes on both axes in row, column, and plain parents', () => {
    for (const axis of ['width', 'height'] as const) for (const direction of ['row', 'column'] as const) {
      const parent = node('p', 'frame', [['display', 'flex'], ['flex-direction', direction]]);
      const n = node('n', 'frame');
      const fill = writeSize(n, parent, axis, 'fill', 100);
      expect(fill.set).toHaveLength(1);
      expect(readSize(node('n', 'frame', fill.set!), parent, axis)).toBe('fill');
      const fixed = writeSize(n, parent, axis, 'fixed', 100);
      expect(fixed.remove).toContain(axis);
      expect(readSize(node('n', 'frame', fixed.set!), parent, axis)).toBe('fixed');
    }
    expect(writeSize(node('n', 'frame'), undefined, 'width', 'fill', 100).set).toEqual([['width', '100%']]);
  });
});

describe('inspector v2: sides, border, text extras', () => {
  it('expands 1 to 4 values and folds back to the fewest', () => {
    expect(expand('24px')).toEqual([24, 24, 24, 24]);
    expect(expand('24px 16px')).toEqual([24, 16, 24, 16]);
    expect(expand('24px 16px 8px')).toEqual([24, 16, 8, 16]);
    expect(expand('1px 2px 3px 4px')).toEqual([1, 2, 3, 4]);
    expect(expand('0 8px')).toEqual([0, 8, 0, 8]);
    expect(expand('1em')).toBeNull();
    expect(expand('1px 2px 3px 4px 5px')).toBeNull();
    expect(fold([24, 24, 24, 24])).toBe('24px');
    expect(fold([24, 16, 24, 16])).toBe('24px 16px');
    expect(fold([24, 16, 8, 16])).toBe('24px 16px 8px');
    expect(fold([1, 2, 3, 4])).toBe('1px 2px 3px 4px');
    expect(fold([0, 0, 0, 0])).toBe('0');
  });
  it('reads padding with longhand overrides in authored order and leaves unrepresentable values as CSS', () => {
    expect(readSides(node('a', 'frame', [['padding', '24px 16px'], ['padding-left', '4px']]), 'padding')).toEqual([24, 16, 24, 4]);
    // A longhand before the shorthand is overridden by it.
    expect(readSides(node('a', 'frame', [['padding-left', '4px'], ['padding', '8px']]), 'padding')).toEqual([8, 8, 8, 8]);
    expect(readSides(node('a', 'frame', [['padding-top', '4px']]), 'padding')).toEqual([4, 0, 0, 0]);
    expect(readSides(node('a', 'frame'), 'padding')).toBeNull();
    for (const bad of [['padding', '1rem'], ['padding', 'var(--space) 4px'], ['padding', 'calc(1px + 2px)'], ['padding-top', '10%']] as [string, string][]) {
      const n = node('a', 'frame', [['display', 'flex'], ['padding', '8px'], bad]);
      // Not px: the canvas handles step aside, the fields keep the authored units.
      expect(readSides(n, 'padding')).toBeNull();
      expect(readSidesCss(n, 'padding')).not.toBeNull();
      expect(unclaimed(n)).toEqual([]);
    }
    const ok = node('a', 'frame', [['display', 'flex'], ['padding', '8px'], ['padding-top', '2px']]);
    expect(unclaimed(ok)).toEqual([]);
  });
  it('writes padding in each mode as one folded declaration and removes the longhands', () => {
    const n = node('a', 'frame', [['padding', '8px'], ['padding-top', '2px']]);
    const remove = ['padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'padding-block', 'padding-inline', 'padding-block-start', 'padding-block-end', 'padding-inline-start', 'padding-inline-end'];
    expect(writeSides([n], 'padding', [24, 24, 24, 24])).toEqual({ ids: ['a'], set: [['padding', '24px']], remove });
    expect(writeSides([n], 'padding', [24, 16, 24, 16]).set).toEqual([['padding', '24px 16px']]);
    expect(writeSides([n], 'padding', [24, 16, 32, 16]).set).toEqual([['padding', '24px 16px 32px']]);
    expect(writeSides([n], 'padding', [24, 16, 32, 8]).set).toEqual([['padding', '24px 16px 32px 8px']]);
  });
  it('reads and writes radius per corner; a slash shows as the field text', () => {
    expect(readSides(node('a', 'frame', [['border-radius', '12px'], ['border-bottom-left-radius', '0']]), 'radius')).toEqual([12, 12, 12, 0]);
    expect(readSides(node('a', 'frame', [['border-radius', '12px / 4px']]), 'radius')).toBeNull();
    expect(unclaimed(node('a', 'frame', [['border-radius', '50%']]))).toHaveLength(0);
    expect(unclaimed(node('a', 'frame', [['border-radius', '12px / 4px']]))).toHaveLength(0);
    expect(rawSides(node('a', 'frame', [['border-radius', '12px / 4px']]), 'radius')).toBe('12px / 4px');
    expect(unclaimed(node('a', 'frame', [['border-radius', '12px / 4px'], ['border-top-left-radius', '2px']]))).toHaveLength(2);
    expect(unclaimed(node('a', 'frame', [['border-radius', '12px 12px 0 0']]))).toEqual([]);
    expect(writeSides([node('a', 'frame')], 'radius', [12, 12, 0, 0])).toEqual({ ids: ['a'], set: [['border-radius', '12px 12px 0 0']],
      remove: ['border-radius', 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'] });
  });
  it('reads border sides from the shorthand, border-width and side shorthands', () => {
    expect(readBorder([['border', '1px solid #000']])).toEqual({ widths: [1, 1, 1, 1], style: 'solid', color: '#000' });
    expect(readBorder([['border', '1px solid #000'], ['border-width', '0 1px 2px']])?.widths).toEqual([0, 1, 2, 1]);
    expect(readBorder([['border-top', '2px solid red'], ['border-bottom', '1px solid red']])).toEqual({ widths: [2, 0, 1, 0], style: 'solid', color: 'red' });
    // Differing styles or colours read side by side, through the cascade.
    const mixed = node('a', 'frame', [['border-top', '2px solid red'], ['border-bottom', '1px dashed red']]);
    expect(readBorder(mixed.styles)).toBeNull();
    expect(readBorderSides(mixed.styles)!.map(side => side.style)).toEqual(['solid', 'none', 'dashed', 'none']);
    expect(unclaimed(mixed)).toEqual([]);
    expect(readBorderSides([['border-color', 'red'], ['border-style', 'solid dashed'], ['border-width', 'thin']])!.map(({ width, style }) => `${width} ${style}`)).toEqual(['1 solid', '1 dashed', '1 solid', '1 dashed']);
    expect(writeBorderSides(mixed, readBorderSides(mixed.styles)!).updates![0].set).toEqual([['border-top', '2px solid red'], ['border-bottom', '1px dashed red']]);
    expect(unclaimed(node('a', 'frame', [['border', '1px solid #000'], ['border-width', '1em']]))).toEqual([['border-width', '1em']]);
    expect(unclaimed(node('a', 'frame', [['border', '1px solid #000'], ['border-width', '0 1px']]))).toEqual([]);
  });
  it('writes border to the storage form and normalises side shorthands; minus and eye cover the family', () => {
    const n = node('a', 'frame', [['border-top', '2px solid red'], ['border-left', '1px solid red']]);
    const family = ['border', 'border-width', 'border-style', 'border-color', 'border-top', 'border-right', 'border-bottom', 'border-left', ...['top', 'right', 'bottom', 'left'].flatMap(side => ['width', 'style', 'color'].map(part => `border-${side}-${part}`))];
    expect(writeBorder(n, { ...readBorder(n.styles)!, widths: [2, 0, 1, 1] }).updates).toEqual([{ id: 'a', set: [['border', '1px solid red'], ['border-width', '2px 0 1px 1px']], remove: family }]);
    expect(writeBorder(n, { widths: [3, 3, 3, 3], style: 'dashed', color: 'red' }).updates![0].set).toEqual([['border', '3px dashed red']]);
    const off = { ...node('b', 'frame', [['border', '1px solid #000'], ['border-width', '0 1px']]), off: [['color', 'red'], ['border', '2px solid blue']] as [string, string][] };
    expect(removeBorder(off).updates).toEqual([{ id: 'b', remove: family, off: [['color', 'red']] }]);
    const hide = toggleBorder(off).updates![0];
    expect(hide.off).toEqual([['color', 'red'], ['border', '1px solid #000'], ['border-width', '0 1px']]);
    const hidden = { ...node('b', 'frame'), off: hide.off };
    expect(toggleBorder(hidden).updates![0]).toEqual({ id: 'b', set: [['border', '1px solid #000'], ['border-width', '0 1px']], off: [['color', 'red']] });
  });
  it('claims only the text-decoration forms the toggles write, and truncate only when complete', () => {
    expect(decoration('underline line-through')).toEqual({ underline: true, strike: true });
    expect(decoration('none')).toEqual({ underline: false, strike: false });
    expect(decoration('underline wavy red')).toEqual({ underline: true, strike: false, style: 'wavy', color: 'red' });
    expect(decoration('underline wavy dotted')).toBeNull();
    expect(unclaimed(node('t', 'text', [['text-decoration', 'underline'], ['font-style', 'italic'], ['text-transform', 'uppercase'], ['text-align', 'justify']]))).toEqual([]);
    expect(unclaimed(node('t', 'text', [['text-decoration', 'underline dotted']]))).toEqual([]);
    expect(unclaimed(node('t', 'text', [['text-decoration', 'line-through dotted']]))).toEqual([]);
    expect(sections([node('t', 'text', [['text-decoration', 'line-through 9px #111']])], { parent: node('a', 'frame') })).toContain('underline');
    expect(writeDecoration([node('t', 'text')], { underline: true, strike: true }).updates![0].set).toEqual([['text-decoration', 'underline line-through']]);
    expect(writeDecoration([node('t', 'text')], { underline: false, strike: false }).updates![0]).toEqual({ id: 't', set: [], remove: ['text-decoration', 'text-decoration-style', 'text-decoration-thickness', 'text-underline-offset', 'text-decoration-color'] });
    const full = node('t', 'text', [['white-space', 'nowrap'], ['overflow', 'hidden'], ['text-overflow', 'ellipsis']]);
    expect(truncated(full)).toBe(true);
    expect(unclaimed(full)).toEqual([]);
    const part = node('t', 'text', [['white-space', 'nowrap'], ['text-overflow', 'ellipsis']]);
    expect(truncated(part)).toBe(false);
    // Not truncated: white-space is the White space option, a lone text-overflow draws nothing and is claimed silently.
    expect(unclaimed(part)).toEqual([]);
    expect(writeTruncate([full], false).updates![0]).toMatchObject({ id: 't', set: [], remove: expect.arrayContaining(['white-space', 'overflow', 'text-overflow', '-webkit-line-clamp']) });
    expect(writeTruncate([part], true).updates![0].set).toEqual([['white-space', 'nowrap'], ['overflow', 'hidden'], ['text-overflow', 'ellipsis']]);
    expect(writeTruncate([part], true).updates![0].remove).toContain('text-wrap');
    // Wrap and Balance turn truncate off; No wrap keeps it.
    expect(writeWrap([full], 'balance').updates![0]).toEqual({ id: 't', set: [['text-wrap', 'balance']], remove: ['text-wrap', 'white-space', 'overflow', 'text-overflow', '-webkit-line-clamp', 'line-clamp', '-webkit-box-orient'] });
    expect(writeWrap([full], 'nowrap').updates![0].remove).toEqual(['text-wrap']);
    expect(writeWrap([part], 'wrap').updates).toEqual([{ id: 't', set: [], remove: ['text-wrap'] }]);
  });
  it('reads underline details from the shorthand and longhands, writes longhands, drops them with the underline', () => {
    const t = node('t', 'text', [['text-decoration', 'underline wavy red'], ['text-underline-offset', '3px'], ['text-decoration-thickness', '1.5px']]);
    expect(readUnderline(t)).toEqual({ style: 'wavy', color: 'red', offset: '3px', thickness: '1.5px' });
    expect(unclaimed(t)).toEqual([]);
    expect(writeDecoration([t], { underline: true, strike: false }, { style: 'dashed' }).updates![0].set).toEqual([['text-decoration', 'underline'], ['text-decoration-style', 'dashed'], ['text-decoration-thickness', '1.5px'], ['text-underline-offset', '3px'], ['text-decoration-color', 'red']]);
    expect(writeDecoration([t], { underline: false, strike: true }).updates![0].set).toEqual([['text-decoration', 'line-through']]);
    // Strike details survive an edit and go with the strike.
    const strike = node('t', 'text', [['text-decoration', 'line-through 3px #e33']]);
    expect(writeDecoration([strike], { underline: false, strike: true }, { thickness: '6px' }).updates![0].set).toEqual([['text-decoration', 'line-through'], ['text-decoration-thickness', '6px'], ['text-decoration-color', '#e33']]);
    expect(writeDecoration([strike], { underline: false, strike: false }).updates![0].set).toEqual([]);
    // A detail the fields cannot show stays a CSS row and is kept on every write.
    const odd = node('t', 'text', [['text-decoration', 'underline'], ['text-underline-offset', '0.2em']]);
    expect(unclaimed(odd)).toEqual([['text-underline-offset', '0.2em']]);
    expect(writeDecoration([odd], { underline: true, strike: true }).updates![0].set).toContainEqual(['text-underline-offset', '0.2em']);
    // Without underline the longhands are not shown, so they stay CSS rows.
    expect(unclaimed(node('t', 'text', [['text-decoration-color', 'red']]))).toHaveLength(1);
  });
  it('writes OpenType features as one list and keeps features it does not know', () => {
    expect(readFeatures('')).toEqual({ tnum: false, liga: true, smcp: false });
    expect(readFeatures(`'tnum', "liga" 0`)).toEqual({ tnum: true, liga: false, smcp: false });
    expect(readFeatures('"ss01"')).toEqual({ tnum: false, liga: false, smcp: false });
    const t = node('t', 'text');
    expect(writeFeature([t], '', 'tnum', true).set).toEqual([['font-feature-settings', '"tnum"']]);
    expect(writeFeature([t], '"tnum"', 'liga', false).set).toEqual([['font-feature-settings', '"tnum", "liga" 0']]);
    expect(writeFeature([t], '"tnum", "liga" 0', 'liga', true).set).toEqual([['font-feature-settings', '"tnum"']]);
    expect(writeFeature([t], '"tnum"', 'tnum', false)).toEqual({ ids: ['t'], set: [], remove: ['font-feature-settings'] });
    expect(writeFeature([t], '"ss01" on', 'smcp', true).set).toEqual([['font-feature-settings', '"ss01" on, "smcp"']]);
    expect(unclaimed(node('t', 'text', [['font-feature-settings', '"tnum", "liga" 0'], ['text-wrap', 'balance'], ['align-content', 'center'], ['line-height', 'normal']]))).toEqual([]);
    expect(unclaimed(node('t', 'text', [['font-feature-settings', '"ss01"'], ['text-wrap', 'pretty'], ['align-content', 'space-between']]))).toHaveLength(2); // other features: the Features text field
  });
  it('reads outline and text stroke shorthands, writes longhands', () => {
    expect(readOutline([['outline', '2px dashed red'], ['outline-offset', '4px']])).toEqual({ color: 'red', width: '2px', style: 'dashed', offset: '4px' });
    expect(readOutline([['outline-offset', '4px'], ['outline', '1px solid']])).toEqual({ color: 'currentcolor', width: '1px', style: 'solid', offset: '4px' });
    expect(readOutline([['outline', 'auto']])).toBeNull();
    expect(readOutline([['outline', 'none']])).toBeNull();
    const f = node('f', 'frame', [['outline', '2px dashed red']]);
    expect(unclaimed(f)).toEqual([]);
    expect(writeOutline(f, { ...readOutline(f.styles)!, offset: '-2px' }).updates![0]).toEqual({ id: 'f', set: [['outline-style', 'dashed'], ['outline-width', '2px'], ['outline-color', 'red'], ['outline-offset', '-2px']], remove: ['outline', 'outline-color', 'outline-width', 'outline-style', 'outline-offset'], off: [] });
    expect(() => writeOutline(f, { color: 'red', width: 'abc', style: 'solid', offset: '0' })).toThrow();
    expect(unclaimed(node('t', 'text', [['outline', '1px solid red']]))).toEqual([]);
    expect(unclaimed(node('f', 'frame', [['outline', '1px solid red']]), null)).toHaveLength(1);
    expect(readStroke([['-webkit-text-stroke', '1px red'], ['-webkit-text-stroke-width', '2px']])).toEqual({ color: 'red', width: '2px' });
    const t = node('t', 'text', [['-webkit-text-stroke', '1px red']]);
    expect(unclaimed(t)).toEqual([]);
    expect(writeStroke(t, { color: 'blue', width: '1px' }).updates![0].set).toEqual([['-webkit-text-stroke-width', '1px'], ['-webkit-text-stroke-color', 'blue']]);
    expect(unclaimed(node('t', 'text', [['-webkit-text-stroke', 'thin red']]))).toHaveLength(1);
  });
  it('claims one gradient clipped to text, and switches back to a solid colour', () => {
    const t = node('t', 'text', [['background-image', 'linear-gradient(90deg, red, blue)'], ['background-clip', 'text'], ['-webkit-background-clip', 'text'], ['color', 'transparent']]);
    expect(textGradient(t.styles)?.stops.map(stop => stop.color)).toEqual(['red', 'blue']);
    expect(unclaimed(t)).toEqual([]);
    expect(textGradient([['background-image', 'linear-gradient(red, blue)']])).toBeNull();
    expect(textGradient([...t.styles, ['background-size', '50%']])).toBeNull();
    expect(unclaimed(node('t', 'text', [['background-image', 'linear-gradient(red, blue)']]))).toEqual([]);
    expect(writeTextGradient(t, textGradient(t.styles)!).updates![0].set).toEqual([['background-image', 'linear-gradient(90deg, red, blue)'], ['background-clip', 'text'], ['-webkit-background-clip', 'text'], ['color', 'transparent']]);
    expect(solidText(t, 'red').updates![0]).toEqual({ id: 't', set: [['color', 'red']], remove: ['background', 'background-image', 'background-clip', '-webkit-background-clip', '-webkit-text-fill-color', 'color'], off: [] });
  });
  it('claims rotate, min and max, wrap; writes and removes them', () => {
    const n = node('f', 'frame', [['display', 'flex'], ['rotate', '12deg'], ['min-width', '320px'], ['max-height', '640px'], ['flex-wrap', 'wrap'], ['min-height', '50%'], ['flex-wrap', 'wrap-reverse'], ['max-width', 'auto']]);
    expect(unclaimed(n)).toEqual([['max-width', 'auto']]);
    expect(write('rotate', '', [n])).toEqual({ ids: ['f'], set: [], remove: ['rotate'] });
    expect(write('min-width', '368px', [n]).set).toEqual([['min-width', '368px']]);
    expect(unclaimed(node('f', 'frame', [['transform', 'rotate(4deg)']]))).toHaveLength(0);
  });
  it('removes the mask with its hidden copy', () => {
    const n = { ...node('m', 'frame', [['mask-image', 'linear-gradient(180deg, #000 0%, transparent 100%)']]), off: [['mask-mode', 'alpha'], ['color', 'red']] as [string, string][] };
    expect(removeMask(n).updates![0].off).toEqual([['color', 'red']]);
  });
});

describe('inspector v2: fill rows', () => {
  const layers = (n: Node) => readFill(n)!.map(row => row.on ? row.layer.type : `off:${row.layer.type}`);
  const apply = (n: Node, args: ReturnType<typeof addFill>): Node => {
    const { set = [], remove = [], off } = args.updates![0];
    return { ...n, styles: [...n.styles.filter(([name]) => !remove.includes(name)), ...set], ...(off ? { off } : {}) };
  };
  it('reads a gradient over a solid and writes a new top solid as a one-colour gradient', () => {
    const n = node('f', 'frame', [['background-image', 'linear-gradient(90deg, #fff 0%, #000 100%)'], ['background-color', '#1C1C1C']]);
    expect(layers(n)).toEqual(['gradient', 'solid']);
    expect(unclaimed(n)).toEqual([]);
    const next = addFill(n, { type: 'solid', color: '#FF0000' });
    expect(next.updates![0].set).toEqual([['background-image', 'linear-gradient(#FF0000, #FF0000), linear-gradient(90deg, #fff 0%, #000 100%)'], ['background-color', '#1C1C1C']]);
    expect(layers(apply(n, next))).toEqual(['solid', 'gradient', 'solid']);
  });
  it('reads `background: var()` as the solid row and adds a fill on top of it', () => {
    setFillTokens({ '--accent': 'var(--red)', '--red': '#FF0000', '--hero': 'linear-gradient(red, blue)', '--photo': 'url(assets/a.png)' });
    const n = node('f', 'frame', [['background', 'var(--accent)']]);
    expect(readFill(n)!.map(row => row.layer)).toEqual([{ type: 'solid', color: 'var(--accent)' }]);
    const next = apply(n, addFill(n, { type: 'solid', color: '#FF0000' }));
    expect(next.styles).toEqual([['background-image', 'linear-gradient(#FF0000, #FF0000)'], ['background-color', 'var(--accent)']]);
    expect(readFill(node('g', 'frame', [['background', 'var(--a) var(--b)']]))).toBeNull();
    for (const token of ['--hero', '--photo', '--missing']) expect(readFill(node('h', 'frame', [['background', `var(${token})`]]))).toBeNull();
    setFillTokens({});
  });
  it('converts a row between solid and gradient in place and reorders rows', () => {
    const n = node('f', 'frame', [['background-image', 'linear-gradient(90deg, #fff 0%, #000 100%)'], ['background-color', '#1C1C1C']]);
    const toGradient = apply(n, editFill(n, 1, convertLayer(readFill(n)![1].layer, 'gradient')));
    expect(layers(toGradient)).toEqual(['gradient', 'gradient']);
    expect((readFill(toGradient)![1].layer as Extract<Layer, { type: 'gradient' }>).gradient.stops[0]).toEqual({ color: '#1C1C1C', at: 0 });
    const back = apply(toGradient, editFill(toGradient, 1, convertLayer(readFill(toGradient)![1].layer, 'solid')));
    expect(readFill(back)!.map(row => row.layer)).toEqual(readFill(n)!.map(row => row.layer));
    expect(convertLayer(readFill(n)![0].layer, 'solid')).toEqual({ type: 'solid', color: '#fff' });
    const moved = apply(back, moveFill(back, 1, 0));
    expect(readFill(moved)!.map(row => row.layer.type)).toEqual(['solid', 'gradient']);
  });
  it('claims a colour or gradient shorthand and normalises it on the first write', () => {
    const colour = node('f', 'frame', [['background', '#fff']]);
    expect(layers(colour)).toEqual(['solid']);
    const write = editFill(colour, 0, { type: 'solid', color: '#000000' }).updates![0];
    expect(write.set).toEqual([['background-color', '#000000']]);
    expect(write.remove).toContain('background');
    const gradient = node('g', 'frame', [['background', 'linear-gradient(to right, red, blue 80%)']]);
    expect(unclaimed(gradient)).toEqual([]);
    const g = readFill(gradient)![0].layer as Extract<Layer, { type: 'gradient' }>;
    expect(g.gradient).toMatchObject({ kind: 'linear', angle: 90, positioned: true, stops: [{ color: 'red', at: 0 }, { color: 'blue', at: 80 }] });
    expect(toggleFill(gradient, 0).updates![0]).toMatchObject({ set: [], off: [['background', 'linear-gradient(90deg, red 0%, blue 80%)', 0]] });
    // A url with position and size in the shorthand reads as an image row with its place.
    const raw = node('r', 'frame', [['background', 'url(assets/a.png) center / 10px']]);
    expect(readFill(raw)![0].place).toMatchObject({ size: '10px', position: 'center' });
    expect(unclaimed(raw)).toEqual([]);
  });
  it('keeps unparsed gradients verbatim and spreads unpositioned stops', () => {
    const css = 'repeating-linear-gradient(45deg, red 0 10px, blue 10px 20px)';
    const n = node('f', 'frame', [['background-image', `${css}, linear-gradient(to top right, red, blue)`], ['background-color', 'white']]);
    expect(layers(n)).toEqual(['raw', 'raw', 'solid']);
    expect(editFill(n, 2, { type: 'solid', color: '#000000' }).updates![0].set).toEqual([['background-image', `${css}, linear-gradient(to top right, red, blue)`], ['background-color', '#000000']]);
    expect(parseGradient('radial-gradient(circle at center, red, blue)')).toBeNull();
    expect(parseGradient('linear-gradient(red, green, blue)')).toMatchObject({ angle: 180, positioned: false, stops: [{ at: 0 }, { at: 50 }, { at: 100 }] });
    expect(parseGradient('conic-gradient(from 45deg, red, blue)')).toMatchObject({ kind: 'conic', angle: 45 });
  });
  it('writes image layers with per-layer size, repeat and position', () => {
    const n = node('f', 'frame', [['background-color', '#fff']]);
    const tile = apply(n, addFill(n, { type: 'image', url: 'url("assets/a.png")' }, { size: 'auto', position: '0% 0%', repeat: 'repeat' }));
    const fit = apply(tile, addFill(tile, { type: 'image', url: 'url("assets/b.png")' }, { size: 'contain', position: 'center', repeat: 'no-repeat' }));
    expect(fit.styles).toContainEqual(['background-size', 'contain, auto']);
    expect(fit.styles).toContainEqual(['background-repeat', 'no-repeat, repeat']);
    expect(fit.styles).toContainEqual(['background-position', 'center, 0% 0%']);
    expect(unclaimed(fit)).toEqual([]);
    const cover = apply(fit, editFill(fit, 1, { type: 'image', url: 'url("assets/a.png")' }, { size: 'cover', position: 'center', repeat: 'no-repeat' }));
    expect(cover.styles).toContainEqual(['background-size', 'contain, cover']);
    // A size list the rows did not write is read into the rows and rewritten aligned with them.
    const own = node('o', 'frame', [['background-image', 'linear-gradient(red, blue)'], ['background-size', '10px 10px']]);
    expect(unclaimed(own)).toEqual([]);
    expect(readFill(own)![0].place.size).toBe('10px 10px');
  });
  it('removes a middle row and keeps hidden rows in their place', () => {
    const n = { ...node('f', 'frame', [['background-image', 'linear-gradient(#111111, #111111), linear-gradient(90deg, red 0%, blue 100%)'], ['background-color', '#333333']]), off: [['background', '#222222', 1], ['color', 'red']] as [string, string, number?][] };
    expect(layers(n)).toEqual(['solid', 'off:solid', 'gradient', 'solid']);
    const next = removeFill(n, 2).updates![0];
    expect(next.set).toEqual([['background-image', 'linear-gradient(#111111, #111111)'], ['background-color', '#333333']]);
    expect(next.off).toEqual([['color', 'red'], ['background', '#222222', 1]]);
    expect(layers(apply(n, removeFill(n, 2)))).toEqual(['solid', 'off:solid', 'solid']);
  });
  it('round trips hsv and hex', () => {
    for (const hex of ['#000000', '#FFFFFF', '#FF0000', '#EFE6D2', '#1F1B16', '#6B6257', '#00FF80', '#123456']) expect(hsvToHex(hexToHsv(hex))).toBe(hex);
    expect(hexToHsv('#FF0000')).toEqual({ h: 0, s: 1, v: 1 });
    expect(hsvToHex({ h: 120, s: 1, v: 1 })).toBe('#00FF00');
  });
});

describe('loose colour input', () => {
  const seen: string[] = [];
  const platform = (css: string) => { seen.push(css); return /^(?:#[0-9a-f]+|red|hsl\(.*\)|rgb\(.*\))$/i.test(css) ? css.toLowerCase() : null; };
  it('adds # to bare hex, passes the rest to the platform, and rejects empty or unknown input', () => {
    expect(looseColor(' f00 ', platform)).toBe('#f00');
    expect(looseColor('f00a', platform)).toBe('#f00a');
    expect(looseColor('C0FFEE', platform)).toBe('#c0ffee');
    expect(looseColor('Red', platform)).toBe('red');
    expect(looseColor('hsl(0 100% 50%)', platform)).toBe('hsl(0 100% 50%)');
    expect(looseColor('12345', platform)).toBeNull();
    expect(looseColor('nope', platform)).toBeNull();
    expect(looseColor('  ', platform)).toBeNull();
    expect(seen).not.toContain('');
  });
});

describe('inspector v3: position pins, relative size, token-bound sides', () => {
  const box = { x: 20, y: 30, width: 100, height: 40 }, room = { width: 400, height: 200 };
  const abs = (styles: Node['styles'] = []) => node('n', 'frame', [['position', 'absolute'], ...styles]);
  it('reads each pin mode and claims only the exact translate and scale shapes', () => {
    expect(readPins(abs([['left', '4px'], ['top', '4px']]))).toEqual({ x: 'start', y: 'start' });
    expect(readPins(abs([['right', '4px'], ['bottom', '4px']]))).toEqual({ x: 'end', y: 'end' });
    expect(readPins(abs([['left', '0'], ['right', '0'], ['top', '0'], ['bottom', '0']]))).toEqual({ x: 'both', y: 'both' });
    const centred = abs([['left', 'calc(50% - 30px)'], ['top', '50%'], ['translate', '-50% -50%']]);
    expect(readPins(centred)).toEqual({ x: 'center', y: 'center' });
    expect(unclaimed(centred)).toEqual([]);
    // Without the matching translate a 50% is a plain start offset; the X field shows the measured value.
    expect(readPins(abs([['left', 'calc(50% - 30px)'], ['translate', '0 -50%']])).x).toBe('start');
    expect(unclaimed(abs([['left', 'calc(50% - 30px)']]))).toHaveLength(0);
    // Any other translate is the Layout Offset field.
    expect(unclaimed(abs([['translate', '10px 0']]))).toHaveLength(0);
    expect(unclaimed(abs([['scale', '-1 1']]))).toEqual([]);
    expect(unclaimed(abs([['scale', '2']]))).toHaveLength(0);
    expect(readScale(abs([['scale', '1 -1']]))).toEqual([1, -1]);
    expect(readScale(abs([['scale', '2']]))).toBeNull();
    expect(centerOffset('calc(50% - 30px)')).toBe(-30);
  });
  it('places a box in every mode so it stays where it is', () => {
    const n = abs([['left', '20px'], ['top', '30px']]);
    expect(place(n, { x: 'start', y: 'start' }, box, room)).toEqual({ set: [['left', '20px'], ['top', '30px']], remove: ['left', 'right', 'top', 'bottom'] });
    expect(place(n, { x: 'end', y: 'end' }, box, room).set).toEqual([['right', '280px'], ['bottom', '130px']]);
    const both = place(n, { x: 'both', y: 'both' }, box, room);
    expect(both.set).toEqual([['left', '20px'], ['right', '280px'], ['top', '30px'], ['bottom', '130px']]);
    expect(both.remove).toEqual(expect.arrayContaining(['width', 'height']));
    const center = place(n, { x: 'center', y: 'center' }, box, room);
    expect(center.set).toEqual([['left', 'calc(50% - 130px)'], ['top', 'calc(50% - 50px)'], ['translate', '-50% -50%']]);
    expect(place(n, { x: 'center', y: 'start' }, { ...box, x: 150 }, room).set).toEqual([['left', '50%'], ['top', '30px'], ['translate', '-50% 0']]);
    // Leaving centre removes the claimed translate; an unclaimed one is kept.
    expect(place(abs([['translate', '-50% -50%']]), { x: 'start', y: 'start' }, box, room).remove).toContain('translate');
    expect(place(abs([['translate', '4px 0']]), { x: 'start', y: 'start' }, box, room).remove).not.toContain('translate');
  });
  it('reads and writes a relative size as a whole percent', () => {
    expect(readSize(node('n', 'frame', [['width', '40%']]), undefined, 'width')).toBe('relative');
    expect(readSize(node('n', 'frame', [['width', '100%']]), undefined, 'width')).toBe('fill');
    expect(writeSize(node('n', 'frame'), undefined, 'width', 'relative', 40).set).toEqual([['width', '40%']]);
    expect(percentOf(133, 400)).toBe(33);
  });
  it('binds the uniform padding and radius to a whole var and keeps them out of CSS', () => {
    const n = node('a', 'frame', [['display', 'flex'], ['padding', 'var(--spacing-4)'], ['border-radius', 'var(--radius-md)'], ['gap', 'var(--spacing-2)']]);
    expect(boundSides(n, 'padding')).toBe('--spacing-4');
    expect(boundSides(n, 'radius')).toBe('--radius-md');
    expect(unclaimed(n)).toEqual([]);
    expect(read('gap', [n]).token).toBe('--spacing-2');
    expect(boundSides(node('a', 'frame', [['padding', 'var(--s)'], ['padding-top', '2px']]), 'padding')).toBeNull();
    expect(bindSides([n], 'radius', '--radius-lg').set).toEqual([['border-radius', 'var(--radius-lg)']]);
    expect(unclaimed(node('f', 'frame', [['display', 'flex'], ['align-items', 'baseline'], ['flex-wrap', 'nowrap'], ['row-gap', '4px'], ['column-gap', '8px']]))).toEqual([]);
  });
  it('detaches a bound padding to the token value, through an alias, and writes it as a literal', () => {
    const tokens = { '--sp-32': '32px', '--gutter': 'var(--sp-32)', '--odd': 'auto' };
    expect(tokenSides(tokens, '--sp-32', 'padding')).toEqual(['32px', '32px', '32px', '32px']);
    expect(tokenSides(tokens, '--gutter', 'padding')).toEqual(['32px', '32px', '32px', '32px']);
    expect(tokenSides(tokens, '--odd', 'padding')).toBeNull();
    expect(writeSides([node('a', 'frame', [['padding', 'var(--sp-32)']])], 'padding', tokenSides(tokens, '--sp-32', 'padding')!).set).toEqual([['padding', '32px']]);
  });
});

describe('colour formats', () => {
  it('round-trips hex, oklch, hsl and P3', () => {
    const red = parseCss('#FF0000')!;
    expect(formatCss(red.rgb, 1, 'oklch', 'srgb')).toBe('oklch(62.8% 0.2577 29.23)');
    expect(rgbToHex(parseCss('oklch(62.8% 0.2577 29.23)')!.rgb)).toBe('#FF0000');
    expect(formatCss(red.rgb, 0.5, 'rgb', 'srgb')).toBe('rgb(255 0 0 / 0.5)');
    expect(formatCss(red.rgb, 1, 'hsl', 'srgb')).toBe('hsl(0 100% 50%)');
    expect(formatCss(red.rgb, 0.5, 'hex', 'srgb')).toBe('#FF000080');
    expect(rgbToHex(parseCss('hsl(210 50% 40%)')!.rgb)).toBe(rgbToHex(parseCss(formatCss(parseCss('hsl(210 50% 40%)')!.rgb, 1, 'hex', 'srgb'))!.rgb));
    expect(rgbToHex(parseCss('hsl(-90 100% 50%)')!.rgb)).toBe(rgbToHex(parseCss('hsl(270 100% 50%)')!.rgb));
    const p3 = parseCss('color(display-p3 1 0 0)')!;
    expect(p3).toMatchObject({ format: 'hex', gamut: 'p3' });
    expect(formatCss(p3.rgb, 1, 'hex', 'p3')).toBe('color(display-p3 1 0 0)');
    expect(formatCss(red.rgb, 1, 'rgb', 'p3')).toMatch(/^color\(display-p3 0\.91\d* 0\.\d+ 0\.\d+\)$/);
    expect(shortCss(parseCss('oklch(62.8% 0.2577 29.23)')!)).toBe('oklch(63% 0.26 29)');
  });
  it('opens an oklch() outside sRGB in P3 and clamps chroma to the gamut', () => {
    expect(parseCss('oklch(62.8% 0.2577 29.23)')!.gamut).toBe('srgb');
    const wide = parseCss('oklch(65% 0.3 30)')!;
    expect(wide.gamut).toBe('p3');
    expect(Number(/ ([\d.]+) /.exec(formatCss(wide.rgb, 1, 'oklch', 'srgb'))![1])).toBeLessThan(0.26);
    expect(parseCss('red')).toBeNull();
  });
});

describe('filters and shadow order', () => {
  const node = (styles: [string, string][], off: [string, string, number?][] = []): Node => ({ id: 'n', type: 'frame', name: 'N', parent: 'p', order: 'a', styles, off } as Node);
  const after = (original: Node, args: ReturnType<typeof writeEffect>): Node => {
    const update = args.updates![0];
    return { ...original, styles: [...original.styles.filter(([property]) => !update.remove?.includes(property)), ...(update.set ?? [])], off: update.off ?? original.off };
  };
  it('reads any function list as filter rows, repeats and foreign functions included; anything else is one raw row', () => {
    for (const value of ['blur(2px) url(#f)', 'drop-shadow(0 0 2px red)', 'brightness(var(--b))', 'contrast(1) contrast(2)']) {
      expect(unclaimed(node([['filter', value]]), node([]))).toEqual([]);
      expect(effects(node([['filter', value]])).every(row => row.type === 'filter')).toBe(true);
    }
    for (const value of ['none', 'var(--f)']) expect(effects(node([['filter', value]]))).toEqual([{ key: 'raw:filter', type: 'raw', value: { property: 'filter', css: value }, on: true }]);
  });
  it('edits, hides and removes one filter function in authored order, and removes an empty declaration', () => {
    const start = node([['filter', 'contrast(90%) blur(4px) brightness(1.2)']]);
    expect(effects(start).map(row => row.value)).toEqual([{ name: 'contrast', arg: '90%' }, { name: 'blur', arg: '4px' }, { name: 'brightness', arg: '1.2' }]);
    const edited = after(start, writeEffect(start, 'filter:0', { name: 'contrast', arg: '100%' }));
    expect(edited.styles).toEqual([['filter', 'contrast(100%) blur(4px) brightness(1.2)']]);
    const hidden = after(edited, toggleEffect(edited, 'filter:1'));
    expect(hidden.styles).toEqual([['filter', 'contrast(100%) brightness(1.2)']]);
    expect(hidden.off).toEqual([['filter', 'blur(4px)', 1]]);
    const shown = after(hidden, toggleEffect(hidden, 'off-filter:0:0'));
    expect(shown.styles).toEqual(edited.styles);
    const removed = after(shown, removeEffect(shown, 'filter:1'));
    const one = after(removed, removeEffect(removed, 'filter:1'));
    expect(one.styles).toEqual([['filter', 'contrast(100%)']]);
    expect(removeEffect(one, 'filter:0').updates![0]).toMatchObject({ set: [], remove: ['filter'] });
  });
  it('reorders live shadow layers around a hidden one', () => {
    const start = node([['box-shadow', '1px 1px 0 red, 3px 3px 0 blue']], [['box-shadow', '2px 2px 0 green', 1]]);
    const moved = after(start, moveEffect(start, 'shadow:1', 0));
    expect(moved.styles).toEqual([['box-shadow', '3px 3px 0 blue, 1px 1px 0 red']]);
    expect(moved.off).toEqual(start.off);
    expect(() => moveEffect(start, 'shadow:0', 2)).toThrow();
  });
});

describe('selection colours', () => {
  const docOf = (...nodes: Node[]): Doc => ({ schema: 1, nextId: 1, pages: {}, dividers: {}, tokens: { '--color-fg': '#EDEDED' }, tokenMeta: {}, comments: {}, nodes: Object.fromEntries(nodes.map(n => [n.id, n])) });
  const child = (id: string, styles: Node['styles'], type: Node['type'] = 'text'): Node => ({ ...node(id, type, styles), parent: 'card' });
  const card = node('card', 'frame', [['background-color', '#e2463c']]);
  const shadow = '0 1px 2px rgba(226, 70, 60, 0.5), 0 4px 8px #00000066';
  const gradient = 'linear-gradient(90deg, #E2463C 0%, rgb(0 0 255) 100%)';
  const doc = docOf(card,
    child('a', [['color', 'rgb(226, 70, 60)'], ['box-shadow', shadow], ['width', '10px']]),
    child('b', [['background-image', gradient], ['background-color', 'var(--color-fg)']], 'frame'),
    child('c', [['color', 'var(--color-fg)'], ['grid-template-areas', '"#E2463C"'], ['outline', 'calc(1px) solid #E2463C']]));

  it('lists each colour once, most used first, across spellings', () => {
    const rows = selectionColours(doc, [card]);
    expect(rows[0]).toMatchObject({ key: '#E2463C', count: 3, ids: ['card', 'a', 'b'] });
    expect(rows.find(row => row.token === '--color-fg')).toMatchObject({ key: 'var(--color-fg)', count: 2, ids: ['b', 'c'] });
    expect(rows.map(row => row.key)).toEqual(['#E2463C', 'var(--color-fg)', '#E2463C80', '#00000066', '#0000FF']);
    expect(selectionColours(doc, [doc.nodes.a])).toEqual([]);
  });
  it('counts shadow colours, text-shadow included, and swaps them in place', () => {
    const t = { ...child('t', [['color', '#112233'], ['text-shadow', '0px 1px 2px #112233, 0px 0px 4px #445566']]), type: 'text' as const };
    const boxed = child('s', [['box-shadow', '0px 4px 12px 0px #445566, inset 0px 0px 2px 0px #112233']], 'frame');
    const shadows = docOf(card, t, boxed);
    expect(selectionColours(shadows, [card]).map(row => [row.key, row.count, row.ids])).toEqual([['#112233', 3, ['t', 's']], ['#445566', 2, ['t', 's']], ['#E2463C', 1, ['card']]]);
    const swapped = replaceColour(shadows, [card], '#445566', '#FF0000').updates;
    expect(swapped.find(update => update.id === 't')!.set).toEqual([['text-shadow', '0px 1px 2px #112233, 0px 0px 4px #FF0000']]);
  });
  it('lists every layer using a colour, whatever property or notation it is written in', () => {
    const at = (id: string, parent: string, styles: Node['styles']) => ({ ...node(id, 'frame', styles), parent });
    const nodes = { board: at('board', 'p', [['background-color', '#ECECEC']]), fill: at('fill', 'board', [['background-color', '#E5484D']]),
      text: { ...at('text', 'board', [['color', '#E5484D']]), type: 'text' as const }, line: at('line', 'board', [['border', '4px solid #e5484d']]),
      group: at('group', 'board', []), nested: at('nested', 'group', [['background-color', 'rgb(229, 72, 77)']]) };
    const red = selectionColours({ ...doc, nodes }, [nodes.board]).find(row => row.key === '#E5484D');
    expect(red?.ids).toEqual(['fill', 'text', 'line', 'nested']);
  });
  it('replaces only the colour text, in one update per node, keeping the cascade order', () => {
    const { updates } = replaceColour(doc, [card], '#E2463C', '#00FF00');
    expect(updates!.map(update => update.id)).toEqual(['card', 'a', 'b']);
    expect(updates![1].set).toEqual([['color', '#00FF00'], ['box-shadow', shadow], ['width', '10px']]);
    const shadowOnly = replaceColour(doc, [card], '#00000066', 'var(--color-fg)').updates!;
    expect(shadowOnly).toEqual([{ id: 'a', set: [['box-shadow', '0 1px 2px rgba(226, 70, 60, 0.5), 0 4px 8px var(--color-fg)'], ['width', '10px']] }]);
    expect(replaceColour(doc, [card], '#0000FF', '#FFF').updates![0].set).toEqual([['background-image', 'linear-gradient(90deg, #E2463C 0%, #FFF 100%)'], ['background-color', 'var(--color-fg)']]);
  });
  it('replaces a token row with a literal and leaves unclaimed declarations alone', () => {
    const { updates } = replaceColour(doc, [card], 'var(--color-fg)', '#123456');
    expect(updates!.map(update => [update.id, update.set])).toEqual([['b', [['background-color', '#123456']]], ['c', [['color', '#123456'], ['grid-template-areas', '"#E2463C"'], ['outline', 'calc(1px) solid #E2463C']]]]);
    // The outline with calc() is not claimed: its #E2463C is neither listed nor rewritten.
    expect(replaceColour(doc, [card], '#E2463C', '#000').updates!.some(update => update.id === 'c')).toBe(false);
  });
});

describe('svg markup colours', () => {
  const svg = '<svg viewBox="0 0 10 10"><path fill="#E2463C" stroke=\'none\' d="M0 0L1 1"/><circle style="fill: currentColor; stroke:#e2463c;stroke-width:2" fill="url(#g)"/><stop stop-color="rgb(0 0 255)"/><rect fill-opacity="0.5" data-fill="#111111"/></svg>';
  const vector: Node = { ...node('v', 'svg', [['stroke', '#E2463C']]), svg };
  it('lists paint attributes and style properties, skipping none, currentColor and url()', () => {
    expect(markupColours(svg)).toEqual(['#E2463C', '#e2463c', 'rgb(0 0 255)']);
    const doc: Doc = { schema: 1, nextId: 1, pages: {}, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: { v: vector } };
    expect(selectionColours(doc, [vector]).map(row => [row.key, row.count])).toEqual([['#E2463C', 3], ['#0000FF', 1]]);
    expect(selectionColours(doc, [{ ...vector, svg: '<svg><path d="M0 0"/></svg>' }])).toEqual([]);
  });
  it('rewrites markup and styles together, string in and string out', () => {
    const doc: Doc = { schema: 1, nextId: 1, pages: {}, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: { v: vector } };
    const out = replaceColour(doc, [vector], '#E2463C', '#00FF00');
    expect(out.updates).toEqual([{ id: 'v', set: [['stroke', '#00FF00']] }]);
    expect(out.svg).toEqual([{ id: 'v', svg: svg.replace('fill="#E2463C"', 'fill="#00FF00"').replace('stroke:#e2463c', 'stroke:#00FF00') }]);
    expect(replaceColour(doc, [vector], '#0000FF', '#000').svg[0].svg).toContain('stop-color="#000"');
  });
});

describe('vector paths', () => {
  const corner: Path = { closed: false, points: [{ x: 0, y: 0 }, { x: 10.004, y: 0 }, { x: 10, y: 20 }] };
  const curve: Path = { closed: false, points: [{ x: 0, y: 0, out: { x: 0, y: -10 } }, { x: 10, y: 0, in: { x: 10, y: -10 } }] };
  it('writes M, L for straight segments, C when a handle is set, Z when closed', () => {
    expect(toD(corner)).toBe('M0 0L10 0L10 20');
    expect(toD(curve)).toBe('M0 0C0 -10 10 -10 10 0');
    expect(toD({ ...corner, closed: true })).toBe('M0 0L10 0L10 20Z');
    expect(toD({ closed: true, points: [{ x: 0, y: 0, in: { x: -5, y: 5 } }, { x: 10, y: 0 }] })).toBe('M0 0L10 0C10 0 -5 5 0 0Z');
    expect(toD({ closed: false, points: [] })).toBe('');
  });
  it('reads every supported command, absolute and relative, back to one path', () => {
    expect(fromD(toD(curve))).toEqual(curve);
    expect(fromD('m0 0 l10 0 v20 H0 z')).toEqual({ closed: true, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 }, { x: 0, y: 20 }] });
    expect(fromD('M0,0 10,0')).toEqual({ closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] });
    // S reflects the last control point; Q becomes a cubic at 2/3; T reflects the quadratic control.
    expect(fromD('M0 0C0 -10 10 -10 10 0S20 10 20 0')!.points[1].out).toEqual({ x: 10, y: 10 });
    expect(fromD('M0 0Q15 15 30 0')!.points).toEqual([{ x: 0, y: 0, out: { x: 10, y: 10 } }, { x: 30, y: 0, in: { x: 20, y: 10 } }]);
    expect(fromD('M0 0Q15 15 30 0T60 0')!.points[2].in).toEqual({ x: 50, y: -10 });
    expect(fromD('M0 0C0 -10 10 -10 10 0s10 10 10 0')!.points[2]).toEqual({ x: 20, y: 0, in: { x: 20, y: 10 } });
    // A curve back to the start then Z: the end handle moves to the first point.
    const round = { closed: true, points: [{ x: 0, y: 0, in: { x: -5, y: 5 } }, { x: 10, y: 0 }] };
    expect(fromD(toD(round))).toEqual(round);
    for (const bad of ['M0 0A5 5 0 0 1 10 10', 'M0 0L1 1M5 5L6 6', 'M0 0L1 1Z L2 2', 'L1 1', 'M0 0L1', 'M0 0 X', '']) expect(fromD(bad), bad).toBeNull();
  });
  it('bounds a curve by its extrema, not its handles', () => {
    expect(bounds(corner)).toEqual({ x: 0, y: 0, width: 10.004, height: 20 });
    const box = bounds(curve);
    expect(box.y).toBeCloseTo(-7.5);
    expect({ ...box, y: 0 }).toEqual({ x: 0, y: 0, width: 10, height: 7.5 });
  });
  it('fits a path to start at the padding and returns the grown box', () => {
    const { path, box } = fit({ closed: false, points: [{ x: 20, y: 30, out: { x: 25, y: 30 } }, { x: 40, y: 50 }] }, 1);
    expect(box).toEqual({ x: 19, y: 29, width: 22, height: 22 });
    expect(path.points).toEqual([{ x: 1, y: 1, out: { x: 6, y: 1 } }, { x: 21, y: 21 }]);
  });
});

describe('vector point editing', () => {
  const smooth: Path = { closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 0, in: { x: 5, y: 0 }, out: { x: 20, y: 0 } }, { x: 30, y: 10 }] };
  it('moves an anchor with its handles', () => {
    expect(moveAnchor(smooth, 1, { x: 12, y: 3 }).points[1]).toEqual({ x: 12, y: 3, in: { x: 7, y: 3 }, out: { x: 22, y: 3 } });
  });
  it('mirrors the opposite handle at its own length, or leaves it with alt', () => {
    const mirrored = moveHandle(smooth, 1, 'out', { x: 10, y: 20 }, false).points[1];
    expect(mirrored.out).toEqual({ x: 10, y: 20 });
    expect(mirrored.in!.x).toBeCloseTo(10); expect(mirrored.in!.y).toBeCloseTo(-5);
    expect(moveHandle(smooth, 1, 'out', { x: 10, y: 20 }, true).points[1].in).toEqual({ x: 5, y: 0 });
    expect(moveHandle(smooth, 1, 'in', { x: 10, y: 0 }, false).points[1].in).toBeUndefined();
  });
  it('splits a curve on the hit segment without changing its shape', () => {
    const curve: Path = { closed: true, points: [{ x: 0, y: 0, out: { x: 0, y: -30 } }, { x: 40, y: 0, in: { x: 40, y: -30 } }, { x: 20, y: 30 }] };
    const hit = hitSegment(curve, pointAt(curve, 0, 0.3), 1)!;
    expect(hit.index).toBe(0); expect(hit.t).toBeCloseTo(0.3);
    const split = insertPoint(curve, hit.index, hit.t);
    expect(split.points).toHaveLength(4);
    expect(split.points[1]).toMatchObject(pointAt(curve, 0, 0.3));
    for (let s = 0; s <= 10; s++) {
      const t = s / 10;
      const before = t <= 0.3 ? pointAt(split, 0, t / 0.3) : pointAt(split, 1, (t - 0.3) / 0.7), after = pointAt(curve, 0, t);
      expect(before.x).toBeCloseTo(after.x); expect(before.y).toBeCloseTo(after.y);
    }
    // A straight segment (the closing one here) gets a plain point; nothing far from the path is a hit.
    expect(insertPoint(curve, 2, 0.5).points[3]).toEqual({ x: 10, y: 15 });
    expect(hitSegment(curve, { x: 100, y: 100 }, 6)).toBeNull();
  });
  it('removes a point and toggles corner and smooth', () => {
    expect(removePoint(smooth, 1).points).toEqual([{ x: 0, y: 0 }, { x: 30, y: 10 }]);
    expect(toggleSmooth(smooth, 1).points[1]).toEqual({ x: 10, y: 0 });
    const corner: Path = { closed: false, points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 60, y: 0 }] };
    expect(toggleSmooth(corner, 1).points[1]).toEqual({ x: 30, y: 0, in: { x: 20, y: 0 }, out: { x: 40, y: 0 } });
    expect(toggleSmooth(corner, 0).points[0]).toEqual({ x: 0, y: 0, out: { x: 10, y: 0 } });
  });
  it('edits only the d and viewBox of single-path markup', () => {
    const svg = '<svg viewBox="0 0 22 2" width="100%" overflow="visible"><path stroke-linecap="round" d="M1 1L21 1" data-x=\'1\'/></svg>';
    expect(editablePath(svg)).toEqual({ closed: false, points: [{ x: 1, y: 1 }, { x: 21, y: 1 }] });
    expect(viewBoxOf(svg)).toEqual({ x: 0, y: 0, width: 22, height: 2 });
    expect(replacePath(svg, 'M0 0L5 5', '0 0 5 5')).toBe('<svg viewBox="0 0 5 5" width="100%" overflow="visible"><path stroke-linecap="round" d="M0 0L5 5" data-x=\'1\'/></svg>');
    expect(replacePath(svg, 'M0 0L5 5')).toContain('viewBox="0 0 22 2"');
    for (const bad of ['<svg><path d="M0 0L1 1"/><path d="M0 0L2 2"/></svg>', '<svg><path d="M0 0A1 1 0 0 1 2 2"/></svg>', '<svg><path d="M0 0L1 1"/><circle r="2"/></svg>', '<svg><rect/></svg>'])
      expect(editablePath(bad), bad).toBeNull();
  });
});

describe('frame presets', () => {
  it('places a new artboard right of the rightmost and level with the topmost', () => {
    expect(placeBeside([{ x: 0, y: 40, width: 1280, height: 960 }, { x: 1380, y: -20, width: 393, height: 852 }])).toEqual({ x: 1873, y: -20 });
    expect(placeBeside([])).toEqual({ x: 0, y: 0 });
  });
});

describe('rich text runs', () => {
  const runs = (...parts: [string, Record<string, string>?][]): Run[] => parts.map(([text, style = {}]) => ({ text, style }));
  it('serialises runs as safeInline output', () => {
    expect(toHtml(runs(['a & <b>\nc']))).toBe('a &amp; &lt;b&gt;<br>c');
    expect(toHtml(runs(['x', { 'font-weight': '700' }], ['y', { 'font-weight': '700' }], ['z']))).toBe('<span style="font-weight:700">xy</span>z');
    expect(toHtml(runs(['q', { 'font-family': '"Inter Tight", sans-serif' }]))).toBe('<span style="font-family:&quot;Inter Tight&quot;, sans-serif">q</span>');
    expect(toHtml(runs(['plain text']))).toBe('plain text');
  });
  it('styles a range and reads its value', () => {
    const base = runs(['Hello world']);
    const bold = styleRange(base, 6, 11, { 'font-weight': '700' });
    expect(bold).toEqual(runs(['Hello '], ['world', { 'font-weight': '700' }]));
    expect(rangeValue(bold, 6, 11, 'font-weight')).toBe('700');
    expect(rangeValue(bold, 0, 5, 'font-weight')).toBe('');
    expect(rangeValue(bold, 4, 8, 'font-weight')).toBe(MIXED);
    expect(styleRange(bold, 0, 11, {}, ['font-weight'])).toEqual(base);
  });
  it('toggles marks: off when the whole range has it, on otherwise; lines keep each other', () => {
    const base = runs(['ab', { 'font-weight': '700' }], ['cd']);
    expect(toggleRange(base, 0, 4, 'bold', { 'font-weight': '400' })).toEqual(runs(['abcd', { 'font-weight': '700' }]));
    expect(toggleRange(base, 0, 2, 'bold', { 'font-weight': '400' })).toEqual(runs(['abcd']));
    // A bold node: bold off writes 400 on the run, bold on drops it again.
    const off = toggleRange(runs(['abcd']), 1, 3, 'bold', { 'font-weight': '700' });
    expect(off).toEqual(runs(['a'], ['bc', { 'font-weight': '400' }], ['d']));
    expect(toggleRange(off, 1, 3, 'bold', { 'font-weight': '700' })).toEqual(runs(['abcd']));
    const struck = toggleRange(runs(['abcd']), 0, 4, 'strike');
    const both = toggleRange(struck, 0, 2, 'underline');
    expect(both).toEqual(runs(['ab', { 'text-decoration-line': 'underline line-through' }], ['cd', { 'text-decoration-line': 'line-through' }]));
    expect(toggleRange(both, 0, 2, 'underline')).toEqual(runs(['abcd', { 'text-decoration-line': 'line-through' }]));
    expect(toggleRange(both, 0, 4, 'strike')).toEqual(runs(['ab', { 'text-decoration-line': 'underline' }], ['cd']));
    expect(hasMark(both, 0, 2, 'underline')).toBe(true);
    expect(hasMark(both, 0, 4, 'underline')).toBe(false);
  });
  it('drops a range value the node already has', () => {
    const red = setRange(runs(['abc']), 0, 2, 'color', '#FF0000', ['#000000', 'rgb(0, 0, 0)']);
    expect(red).toEqual(runs(['ab', { color: '#FF0000' }], ['c']));
    expect(setRange(red, 0, 2, 'color', '#000000', ['#000000', 'rgb(0, 0, 0)'])).toEqual(runs(['abc']));
    expect(setRange(runs(['abc']), 0, 1, 'font-style', '', ['italic', 'italic'])).toEqual(runs(['a', { 'font-style': 'normal' }], ['bc']));
    expect(setRange(runs(['a', { 'font-style': 'italic' }]), 0, 1, 'font-style', '', ['', 'normal'])).toEqual(runs(['a']));
  });
});

describe('leftover CSS as fields', () => {
  const row = node('r', 'frame', [['display', 'flex']]), column = node('c', 'frame', [['display', 'flex'], ['flex-direction', 'column']]);
  it('hides the CSS section until a row is unclaimed', () => {
    expect(sections([node('f', 'frame', [['padding', '8px']])], { parent: row })).not.toContain('css');
    expect(sections([node('f', 'frame', [['cursor', 'pointer']])], { parent: row })).toContain('css');
    expect(sections([node('f', 'frame'), node('g', 'frame', [['cursor', 'pointer']])], { parent: row })).not.toContain('css');
  });
  it('reads logical padding as sides and writes physical padding', () => {
    const n = node('f', 'frame', [['padding-inline', '40px'], ['padding-block', '8px 4px'], ['padding-inline-end', '2px']]);
    expect(readSides(n, 'padding')).toEqual([8, 2, 4, 40]);
    expect(unclaimed(n)).toEqual([]);
    expect(writeSides([n], 'padding', [8, 8, 8, 8]).remove).toEqual(expect.arrayContaining(['padding-inline', 'padding-block', 'padding-inline-end']));
    const rem = node('f', 'frame', [['padding-inline', '1rem']]);
    expect(unclaimed(rem)).toEqual([]);
    expect(readSidesCss(rem, 'padding')).toEqual(['0', '1rem', '0', '1rem']);
  });
  it('gives a frame authoring text properties a Text section with those fields', () => {
    const f = node('f', 'frame', [['font-size', '12px'], ['color', '#8A857A'], ['line-height', '16px'], ['font-family', 'Geist'], ['font-weight', '600'], ['letter-spacing', '0.02em'], ['text-align', 'center']]);
    expect(sections([f], { parent: row })).toContain('text');
    expect(sections([node('f', 'frame', [['padding', '8px']])], { parent: row })).not.toContain('text');
    expect(unclaimed(f, row)).toEqual([]);
    expect(read('textColor', [f]).value).toBe('#8A857A');
    expect(write('textColor', '#000', [f])).toEqual({ ids: ['f'], set: [['color', '#000']], remove: ['color'] });
    // calc() in a length is text in its field; a colour function the picker cannot read is the colour field's text.
    expect(unclaimed(node('f', 'frame', [['font-size', 'calc(1rem + 2px)']]))).toHaveLength(0);
    expect(unclaimed(node('f', 'frame', [['color', 'color-mix(in srgb, var(--a), white)']]))).toHaveLength(0);
  });
  it('puts a frame\'s text colour in Fill, not Text', () => {
    const f = node('f', 'frame', [['color', '#8A857A']]);
    expect(sections([f], { parent: row })).not.toContain('text');
    expect(blank(f, 'fill')).toBe(false);
    expect(blank(node('f', 'frame', [['font-size', '12px']]), 'fill')).toBe(true);
  });
  it('reads a text style as a --text-<name>- group bound on every member', () => {
    const tokens = { '--text-body-size': '15px', '--text-body-line': '24px', '--text-body-family': 'Inter', '--text-h1-size': '32px', '--text-h1-weight': '700', '--text-caption-line': '16px', '--text-sm': '12px' };
    expect(textStyles({ tokens }).map(style => style.name)).toEqual(['body', 'h1']);
    const body = node('t', 'text', [['font-family', 'var(--text-body-family)'], ['font-size', 'var(--text-body-size)'], ['line-height', 'var(--text-body-line)']]);
    expect(styleOf(body, { tokens })?.name).toBe('body');
    expect(styleOf(node('t', 'text', [['font-family', 'Inter'], ['font-size', 'var(--text-body-size)'], ['line-height', 'var(--text-body-line)']]), { tokens })).toBeNull();
    expect(styleOf(node('t', 'text', [['line-height', 'var(--text-caption-line)']]), { tokens })).toBeNull();
    const h1 = textStyles({ tokens })[1];
    expect(styleOf(node('t', 'text', [['font-size', 'var(--text-h1-size)'], ['font-weight', 'var(--text-h1-weight)']]), { tokens })?.name).toBe('h1');
    expect(applyStyle(body, h1, styleOf(body, { tokens }))).toEqual({ ids: ['t'], set: [['font-size', 'var(--text-h1-size)'], ['font-weight', 'var(--text-h1-weight)']], remove: ['font-size', 'font-weight', 'line-height', 'font-family'] });
    expect(detachStyle(body, styleOf(body, { tokens })!, { tokens }).set).toEqual([['font-size', '15px'], ['line-height', '24px'], ['font-family', 'Inter']]);
  });
  it('claims position relative and static as Absolute off, except on an artboard', () => {
    const n = node('f', 'frame', [['position', 'relative']]);
    expect(unclaimed(n, row)).toEqual([]);
    expect(unclaimed(n, null)).toEqual(n.styles);
    expect(unclaimed(node('f', 'frame', [['position', 'sticky']]), row)).toHaveLength(1);
  });
  it('claims flex-grow and flex-basis when the size model reads Fill on the main axis', () => {
    const t = node('t', 'text', [['flex-basis', '0%'], ['flex-grow', '1']]);
    expect(readSize(t, row, 'width')).toBe('fill');
    expect(unclaimed(t, row)).toEqual([]);
    expect(unclaimed(t, column)).toEqual([]);
    expect(readSize(node('t', 'text', [['flex-grow', '1']]), row, 'width')).toBe('fill');
    // Not fill: a px basis, or a parent that is not flex.
    expect(unclaimed(node('t', 'text', [['flex-grow', '1'], ['flex-basis', '200px']]), row)).toHaveLength(0);
    expect(unclaimed(t, node('b', 'frame'))).toHaveLength(0);
    expect(writeSize(t, row, 'width', 'fixed', 80).remove).toEqual(['width', 'flex-grow', 'flex-basis']);
  });
  it('reads one-sided border longhands into the Border field when the sides share colour and style', () => {
    const n = node('f', 'frame', [['border-top-color', '#1F1B1614'], ['border-top-style', 'solid'], ['border-top-width', '1px'], ['border-bottom-color', '#1F1B1614'], ['border-bottom-style', 'solid'], ['border-bottom-width', '2px']]);
    expect(readBorder(n.styles)).toEqual({ widths: [1, 0, 2, 0], style: 'solid', color: '#1F1B1614' });
    expect(unclaimed(n, row)).toEqual([]);
    expect(writeBorder(n, { ...readBorder(n.styles)!, widths: [1, 0, 1, 0] }).updates![0].remove).toContain('border-top-color');
    const odd = node('f', 'frame', [['border-top-color', 'red'], ['border-top-style', 'solid'], ['border-top-width', '1px'], ['border-bottom-color', 'blue'], ['border-bottom-style', 'solid'], ['border-bottom-width', '1px']]);
    expect(readBorder(odd.styles)).toBeNull();
    expect(unclaimed(odd, row)).toEqual([]);
    // A side missing its style draws nothing; the declaration is claimed silently.
    expect(readBorder([['border-top-width', '1px']])).toBeNull();
    expect(unclaimed(node('f', 'frame', [['border-top-width', '1px']]), row)).toEqual([]);
    // A token colour or rgba() is still one colour; text has a Border section too, an artboard does not.
    expect(unclaimed(node('f', 'frame', [['border', '1px solid var(--line)']]), row)).toEqual([]);
    expect(unclaimed(node('t', 'text', [['border-bottom', '1px solid rgba(0, 0, 0, 0.1)']]), row)).toEqual([]);
    expect(unclaimed(node('f', 'frame', [['border', '1px solid #000']]), null)).toHaveLength(1);
  });
  it('reads svg display: inline-block into the Display select', () => {
    expect(unclaimed(node('s', 'svg', [['display', 'inline-block']]), row)).toHaveLength(0);
    expect(unclaimed(node('s', 'svg', [['display', 'table']]), row)).toHaveLength(1);
  });
  it('reads margin as sides, negatives allowed, auto stays a row', () => {
    const n = node('f', 'frame', [['margin', '0 80px 88px'], ['margin-inline-start', '-4px']]);
    expect(readSides(n, 'margin')).toEqual([0, 80, 88, -4]);
    expect(unclaimed(n, row)).toEqual([]);
    expect(writeSides([n], 'margin', [0, -8, 0, 0]).set).toEqual([['margin', '0 -8px 0 0']]);
    expect(() => writeSides([n], 'padding', [0, -8, 0, 0])).toThrow();
    const auto = node('f', 'frame', [['margin', '0 auto']]);
    expect(unclaimed(auto, row)).toEqual([]);
    expect(readSidesCss(auto, 'margin')).toEqual(['0', 'auto', '0', 'auto']);
    expect(writeSides([auto], 'margin', ['0', 'auto', '8px', 'auto']).set).toEqual([['margin', '0 auto 8px']]);
  });
  it('claims the text rendering options the selects offer', () => {
    const t = node('t', 'text', [['-webkit-font-smoothing', 'antialiased'], ['font-synthesis', 'none'], ['overflow-wrap', 'anywhere'], ['word-break', 'break-all'], ['white-space', 'pre-wrap'], ['font-variant-numeric', 'tabular-nums'], ['paint-order', 'stroke fill']]);
    expect(unclaimed(t, row)).toEqual([]);
    expect(sections([node('f', 'frame', [['-webkit-font-smoothing', 'antialiased']])], { parent: row })).toContain('text');
    expect(unclaimed(node('t', 'text', [['font-synthesis', 'weight']]), row)).toHaveLength(1);
    expect(write('whiteSpace', '', [t]).remove).toEqual(['white-space']);
  });
  it('claims overflow clip as Clip content and image-rendering on images', () => {
    expect(unclaimed(node('f', 'frame', [['overflow', 'clip']]), row)).toEqual([]);
    expect(unclaimed(node('i', 'image', [['image-rendering', 'pixelated']]), row)).toEqual([]);
  });
  it('claims align-self and integer z-index for their Layout fields', () => {
    expect(unclaimed(node('t', 'text', [['align-self', 'flex-end'], ['z-index', '2']]), row)).toEqual([]);
    expect(unclaimed(node('t', 'text', [['align-self', 'start'], ['z-index', 'auto']]), row)).toHaveLength(1);
  });

  // Pass 2: one case per decision (read, write round trip, the unparseable form staying visible).
  it('1 units: keeps rem, auto and calc as text, a bare number is px', () => {
    const t = node('t', 'text', [['padding', '1rem calc(2px + 1em)']]);
    expect(readSidesCss(t, 'padding')).toEqual(['1rem', 'calc(2px + 1em)', '1rem', 'calc(2px + 1em)']);
    expect(writeSides([t], 'padding', ['1rem', '8px', '1rem', '8px']).set).toEqual([['padding', '1rem 8px']]);
    expect(unclaimed(node('t', 'text', [['padding', '1rem nonsense']]))).toHaveLength(0);
    expect(rawSides(node('t', 'text', [['padding', '1rem nonsense']]), 'padding')).toBe('1rem nonsense');
  });
  it('2 shorthands: font and flex read into fields, a write unfolds them', () => {
    const t = node('t', 'text', [['font', 'italic 600 18px/24px Georgia, serif']]);
    expect([authored(t, 'font-size'), authored(t, 'font-weight'), authored(t, 'line-height'), authored(t, 'font-style')]).toEqual(['18px', '600', '24px', 'italic']);
    expect(unclaimed(t)).toEqual([]);
    const args = write('fontSize', '22px', [t]).updates![0];
    expect(args.remove).toContain('font');
    expect(args.set).toContainEqual(['font-size', '22px']);
    expect(args.set).toContainEqual(['font-family', 'Georgia, serif']);
    expect(authored(node('f', 'frame', [['flex', '2 0 120px']]), 'flex-basis')).toBe('120px');
    expect(unclaimed(node('t', 'text', [['font', 'caption']]))).toHaveLength(1);
  });
  it('4 shadows: text-shadow layers are rows, an unparseable shadow is one text row', () => {
    const t = node('t', 'text', [['text-shadow', '0 1px 2px #00000080, 0 0 8px red']]);
    expect(effects(t).map(item => item.type)).toEqual(['text-shadow', 'text-shadow']);
    expect(writeEffect(t, effects(t)[0].key, { x: '0px', y: '6px', blur: '2px', spread: '0px', color: '#00000080' } as never).updates![0].set).toEqual([['text-shadow', '0px 6px 2px #00000080, 0 0 8px red']]);
    expect(effects(node('f', 'frame', [['box-shadow', 'weird 1px']])).map(item => item.type)).toEqual(['raw']);
  });
  it('5 backdrop-filter: mixed functions are one row each', () => {
    const f = node('f', 'frame', [['backdrop-filter', 'blur(8px) saturate(1.5)']]);
    expect(effects(f)).toEqual([{ key: 'backdrop-filter:0', type: 'filter', group: 'backdrop', value: { name: 'blur', arg: '8px' }, on: true },
      { key: 'backdrop-filter:1', type: 'filter', group: 'backdrop', value: { name: 'saturate', arg: '1.5' }, on: true }]);
    expect(unclaimed(f, node('p', 'frame'))).toEqual([]);
  });
  it('6 flex: stretch is an alignment, grow/shrink/basis show when not Fill, gap off flex is a field', () => {
    expect(unclaimed(node('f', 'frame', [['display', 'flex'], ['align-items', 'stretch']]))).toEqual([]);
    const child = node('c', 'frame', [['flex-grow', '2'], ['flex-shrink', '0']]);
    expect(shownExtras(child, 'layout', node('p', 'frame')).map(extra => extra.id)).toEqual(['flexGrow', 'flexShrink']);
    expect(write('flexGrow', '3', [child]).set).toEqual([['flex-grow', '3']]);
    expect(shownExtras(node('g', 'frame', [['display', 'grid'], ['gap', '8px']]), 'layout').map(extra => extra.id)).toEqual(['display', 'layoutGap']);
    expect(unclaimed(node('c', 'frame', [['flex-grow', 'x']]))).toHaveLength(1);
  });
  it('7 transform: functions in any order become rows, writes keep the order, matrix stays text', () => {
    const fns = parseTransform('scale(1.2) translate(10px, 4px)')!;
    expect(readKind(fns, 'offset')).toEqual(['10px', '4px']);
    expect(readKind(fns, 'scale')).toEqual(['1.2', '1.2']);
    expect(writeKind('scale(1.2) translate(10px, 4px)', 'offset', ['40px', '4px'])).toBe('scale(1.2) translate(40px, 4px)');
    expect(writeKind('scale(1.2) translate(10px, 4px)', 'scale', ['1', '1'])).toBe('translate(10px, 4px)');
    expect(parseTransform('matrix(1, 0, 0, 1, 0, 0)')).toBeNull();
    expect(() => writeKind('matrix(1, 0, 0, 1, 0, 0)', 'offset', ['4px', '0px'])).toThrow('Unsupported transform');
    expect(writeKind('none', 'offset', ['4px', '0px'])).toBe('translate(4px, 0px)');
    expect(shownExtras(node('f', 'frame', [['transform', 'matrix(1, 0, 0, 1, 0, 0)']]), 'layout').map(extra => extra.id)).toEqual(['transform']);
  });
  it('8 display: a select for values the Flex section does not imply', () => {
    expect(shownExtras(node('f', 'frame', [['display', 'inline-block']]), 'layout').map(extra => extra.id)).toEqual(['display']);
    expect(shownExtras(node('f', 'frame', [['display', 'block']]), 'layout')).toEqual([]);
    expect(unclaimed(node('f', 'frame', [['display', 'table']]))).toHaveLength(1);
  });
  it('9 min/max: any length on images and text, auto stays a row', () => {
    expect(unclaimed(node('i', 'image', [['max-width', '50%'], ['min-height', '2rem']]))).toEqual([]);
    expect(unclaimed(node('t', 'text', [['max-width', 'auto']]))).toHaveLength(1);
  });
  it('10 clamp: the whole set reads as Lines, a write replaces it', () => {
    const t = node('t', 'text', [['display', '-webkit-box'], ['-webkit-line-clamp', '2'], ['-webkit-box-orient', 'vertical'], ['overflow', 'hidden']]);
    expect(clamped(t)).toBe(2);
    expect(unclaimed(t)).toEqual([]);
    expect(writeLines([t], 3).updates![0].set).toContainEqual(['-webkit-line-clamp', '3']);
    expect(writeLines([t], 1).updates![0].set).toContainEqual(['white-space', 'nowrap']);
  });
});
