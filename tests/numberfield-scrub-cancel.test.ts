import { getEventListeners } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { NumberField } from '../src/web/app/editor/right/styles/NumberField.tsx';

const setDraft = vi.fn();
const cleanups: (() => void)[] = [];
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => [initial, setDraft],
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => () => void) => { cleanups.push(effect()); },
}));
vi.mock('../src/web/app/store.ts', () => ({}));

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
  setDraft.mockClear();
});

function startScrub() {
  const target = new EventTarget();
  const classes = new Set<string>();
  vi.stubGlobal('window', target);
  vi.stubGlobal('document', { body: { classList: { add: classes.add.bind(classes), remove: classes.delete.bind(classes) } } });
  const onPreview = vi.fn(), onCommit = vi.fn();
  const field = NumberField({ label: 'Width', lead: 'W', value: '20px', onPreview, onCommit });
  const [lead, input] = field.props.children;
  const down = (pointerId: number) => lead.props.onPointerDown({ button: 0, pointerId, clientX: 10, preventDefault: vi.fn() });
  const send = (type: string, pointerId = 1, clientX = 30) =>
    target.dispatchEvent(Object.assign(new Event(type), { pointerId, clientX }));
  down(1);
  send('pointermove');
  expect(classes.has('is-scrubbing')).toBe(true);
  expect(setDraft).toHaveBeenLastCalledWith('30');
  expect(onPreview).toHaveBeenCalledWith('30px');

  function expectStopped() {
    expect(classes.has('is-scrubbing')).toBe(false);
    expect(setDraft).toHaveBeenLastCalledWith(null);
    expect(onPreview.mock.calls).toEqual([['30px'], [null]]);
    for (const type of ['pointermove', 'pointerup', 'pointercancel', 'blur']) {
      expect(getEventListeners(target, type)).toHaveLength(0);
    }
  }
  return { target, classes, input, down, send, onCommit, onPreview, expectStopped };
}

it('commits the preview once on release of the original pointer', () => {
  const { send, onCommit, expectStopped } = startScrub();
  expect(onCommit).not.toHaveBeenCalled();
  send('pointerup');
  expectStopped();
  expect(onCommit.mock.calls).toEqual([['30px']]);
});

it('ignores other pointers throughout a scrub', () => {
  const { down, send, onCommit, onPreview, expectStopped } = startScrub();
  down(2);
  send('pointermove', 2, 110);
  send('pointercancel', 2);
  send('pointerup', 2);
  expect(onPreview.mock.calls).toEqual([['30px']]);
  expect(onCommit).not.toHaveBeenCalled();
  send('pointerup');
  expectStopped();
  expect(onCommit.mock.calls).toEqual([['30px']]);
});

it.each(['pointerup', 'pointercancel'])('keeps other fields idle until the owner receives %s', end => {
  const { classes, send, onPreview, onCommit, expectStopped } = startScrub();
  const previewB = vi.fn(), commitB = vi.fn();
  const fieldB = NumberField({ label: 'Height', lead: 'H', value: '40px', onPreview: previewB, onCommit: commitB });
  const scrubB = () => {
    fieldB.props.children[0].props.onPointerDown({ button: 0, pointerId: 2, clientX: 10, preventDefault: vi.fn() });
    send('pointermove', 2, 110);
    send('pointerup', 2, 110);
  };

  scrubB();
  expect(classes.has('is-scrubbing')).toBe(true);
  expect(previewB).not.toHaveBeenCalled();
  expect(commitB).not.toHaveBeenCalled();
  expect(onPreview.mock.calls).toEqual([['30px']]);
  expect(onCommit).not.toHaveBeenCalled();
  send(end);
  expectStopped();
  expect(onCommit.mock.calls).toEqual(end === 'pointerup' ? [['30px']] : []);

  scrubB();
  expect(previewB.mock.calls).toEqual([['90px'], [null]]);
  expect(commitB.mock.calls).toEqual([['90px']]);
  expectStopped();
});

it.each(['pointercancel', 'blur', 'unmount'])('rolls back on %s and ignores later events', reason => {
  const { target, input, send, onCommit, expectStopped } = startScrub();
  if (reason === 'unmount') cleanups.pop()!();
  else if (reason === 'blur') {
    input.props.onBlur({ currentTarget: { value: '30' } });
    target.dispatchEvent(new Event('blur'));
  } else send('pointercancel');
  send('pointermove', 2, 110);
  send('pointerup', 2);
  send('pointerup');
  expectStopped();
  expect(onCommit).not.toHaveBeenCalled();
});
