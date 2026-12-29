import { getEventListeners } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { useReorder } from '../src/web/app/editor/right/styles/rows.tsx';
import { Slider } from '../src/web/app/ui/Slider.tsx';

const cleanups: (() => void)[] = [];
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => [initial, vi.fn()],
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  },
}));
vi.mock('../src/web/app/editor/state.ts', () => ({}));

function unmount() {
  for (const cleanup of cleanups.splice(0)) cleanup();
}
afterEach(() => { unmount(); vi.unstubAllGlobals(); });

function send(target: EventTarget, type: string, position = 0, pointerId = 1) {
  target.dispatchEvent(Object.assign(new Event(type), { pointerId, clientX: position, clientY: position }));
}
function expectIdle(target: EventTarget) {
  for (const type of ['pointermove', 'pointerup', 'pointercancel', 'blur']) expect(getEventListeners(target, type)).toHaveLength(0);
}

function dragRow() {
  const target = new EventTarget(), move = vi.fn();
  vi.stubGlobal('window', target);
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  const drag = useReorder(2, move);
  drag.list.current = {
    querySelectorAll: () => [0, 20].map(top => ({ getBoundingClientRect: () => ({ top, height: 20 }) })),
  } as unknown as HTMLDivElement;
  const down = (pointerId: number) => drag.row(0).onPointerDown!({
    button: 0, pointerId, clientY: 0, target: { closest: () => null },
  } as unknown as React.PointerEvent);
  down(1);
  send(target, 'pointermove', 40);
  return { target, drag, down, move };
}

it.each(['unmount', 'pointercancel', 'blur', 'missing list on move', 'missing list on release'])('abandons row reorder on %s', reason => {
  const { target, drag, move } = dragRow();
  if (reason === 'unmount') unmount();
  else if (reason.startsWith('missing')) {
    drag.list.current = null;
    send(target, reason === 'missing list on move' ? 'pointermove' : 'pointerup', 40);
  } else send(target, reason);
  expectIdle(target);
  send(target, 'pointermove', 40);
  send(target, 'pointerup');
  expect(move).not.toHaveBeenCalled();
});

it('reorders once on release by the original pointer and suppresses the following click', () => {
  const { target, drag, down, move } = dragRow();
  down(2);
  send(target, 'pointermove', 0, 2);
  send(target, 'pointercancel', 0, 2);
  send(target, 'pointerup', 0, 2);
  expect(move).not.toHaveBeenCalled();
  send(target, 'pointerup');
  expect(move.mock.calls).toEqual([[0, 1]]);
  expectIdle(target);
  expect(drag.clicked()).toBe(false);
  expect(drag.clicked()).toBe(true);
});

function dragSlider() {
  const el = Object.assign(new EventTarget(), {
    setPointerCapture: vi.fn(), focus: vi.fn(), querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, width: 100 }),
  });
  const onCommit = vi.fn(), onPreview = vi.fn();
  const slider = Slider({ label: 'Radius', value: 10, min: 0, max: 100, onCommit, onPreview });
  const down = (pointerId: number) => slider.props.onPointerDown({ button: 0, pointerId, currentTarget: el, clientX: 10 });
  down(1);
  send(el, 'pointermove', 90);
  return { el, onCommit, onPreview, down };
}

it('restores a canceled preview and commits only the next completed slider drag', () => {
  const { el, onCommit, onPreview, down } = dragSlider();
  down(2);
  send(el, 'pointermove', 60, 2);
  send(el, 'pointercancel', 0, 2);
  send(el, 'pointerup', 0, 2);
  expect(onPreview.mock.calls).toEqual([[10], [90]]);
  send(el, 'pointercancel');
  expect(onCommit).not.toHaveBeenCalled();
  expect(onPreview.mock.calls.slice(-2)).toEqual([[10], [null]]);
  expectIdle(el);
  down(1);
  send(el, 'pointermove', 30);
  send(el, 'pointerup');
  expect(onCommit.mock.calls).toEqual([[30]]);
  expect(onPreview).toHaveBeenLastCalledWith(null);
  expectIdle(el);
});

it('clears the slider preview and detaches listeners on unmount', () => {
  const { el, onCommit, onPreview } = dragSlider();
  unmount();
  expectIdle(el);
  send(el, 'pointermove', 40);
  send(el, 'pointerup');
  expect(onPreview).toHaveBeenLastCalledWith(null);
  expect(onCommit).not.toHaveBeenCalled();
});
