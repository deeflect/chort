import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Menu, type MenuItem } from '../src/web/app/ui/Menu.tsx';

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: vi.fn(initial => [initial, vi.fn()]),
  useRef: () => ({ current: null }),
  useId: () => 'menu',
  useLayoutEffect: vi.fn(),
  useEffect: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

function press(items: MenuItem[], key: string, active = -1) {
  vi.stubGlobal('document', { getElementById: () => null });
  vi.mocked(useState).mockReturnValueOnce([active, index => { active = index as number; }]);
  const menu = Menu({ items, label: 'Copy as', anchor: {} as DOMRect, onClose: vi.fn(), onBack: vi.fn() });
  menu.props.onKeyDown({ key, target: null, stopPropagation: vi.fn(), preventDefault: vi.fn() });
  return active;
}

const disabled = { label: 'Unavailable', disabled: true };
const custom = { label: 'Control', content: null };
const items: MenuItem[] = [disabled, { label: 'JSX' }, 'separator', { label: 'Tailwind' }, disabled, custom, { label: 'PNG' }, disabled];

it.each(['ArrowUp', 'ArrowDown'])('%s handles zero or one enabled row', key => {
  expect(press([], key)).toBe(-1);
  expect(press([disabled, 'separator', custom], key)).toBe(-1);
  const single = [disabled, { label: 'PNG' }, disabled];
  expect(press(single, key)).toBe(1);
  expect(press(single, key, 1)).toBe(1);
});

it('starts at the last enabled row on ArrowUp and the first on ArrowDown', () => {
  expect(press(items, 'ArrowUp')).toBe(6);
  expect(press(items, 'ArrowDown')).toBe(1);
});

it('wraps both ways and skips non-navigable rows', () => {
  expect(press(items, 'ArrowUp', 1)).toBe(6);
  expect(press(items, 'ArrowDown', 6)).toBe(1);
  expect(press(items, 'ArrowUp', 6)).toBe(3);
  expect(press(items, 'ArrowDown', 1)).toBe(3);
});
