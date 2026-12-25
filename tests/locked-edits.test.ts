import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
vi.mock('../src/web/app/store.ts', () => ({ client: {}, getUi: () => ({}) }));
vi.mock('../src/web/app/editor/state.ts', () => ({ run: vi.fn(), flash: vi.fn() }));
import { unlocked } from '../src/web/app/editor/editLayers.ts';
import type { Operation } from '../src/shared/ops.ts';
import type { Doc } from '../src/shared/types.ts';

const doc = { pages: { page: { id: 'page' } }, nodes: {
  group: { id: 'group', parent: 'page', locked: true }, child: { id: 'child', parent: 'group' }, free: { id: 'free', parent: 'page' },
} } as unknown as Doc;
const styles = (...ids: string[]) => ({ name: 'updateStyles', args: { updates: ids.map(id => ({ id, styles: { left: '1px' } })) } }) as unknown as Operation;
const token = { name: 'setTokens', args: { tokens: [] } } as unknown as Operation;
const batch = (...operations: Operation[]) => ({ name: 'batch', args: { operations } }) as Operation;

it('drops locked layers, and layers inside a locked one, from an inspector edit', () => {
  expect(unlocked(doc, styles('group'))).toBeNull();
  expect(unlocked(doc, styles('child'))).toBeNull();
  expect(unlocked(doc, styles('group', 'child', 'free'))).toEqual(styles('free'));
  expect(unlocked(doc, { name: 'setDepth', args: { id: 'child', depthSrc: null } })).toBeNull();
});

it('applies the rule inside a batch, and drops a token made only for a locked layer', () => {
  expect(unlocked(doc, batch(styles('group'), styles('free')))).toEqual(batch(styles('free')));
  expect(unlocked(doc, batch(token, styles('group')))).toBeNull();
  expect(unlocked(doc, batch(token))).toEqual(batch(token));
  expect(unlocked(doc, token)).toEqual(token);
  expect(unlocked(doc, styles('page'))).toEqual(styles('page'));
});

it('keeps the focus ring at 3:1 on the dark surfaces and on the light primary fill', () => {
  const css = readFileSync('src/web/app/tokens.css', 'utf8');
  const hex = (name: string) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))![1];
  const light = (colour: string) => [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a: string, b: string) => { const [low, high] = [light(a), light(b)].sort((x, y) => x - y); return (high + 0.05) / (low + 0.05); };
  for (const surface of ['color-bg', 'color-fg']) expect(ratio(hex('ring-color'), hex(surface)), surface).toBeGreaterThanOrEqual(3);
});
