import { expect, it } from 'vitest';
import { sliderKey } from '../src/web/app/ui/Slider.tsx';

it('steps with the arrows, ten steps with Shift, and stops at the ends', () => {
  const press = (key: string, value: number, shiftKey = false) => sliderKey({ key, shiftKey }, value, 0, 360);
  expect([press('ArrowRight', 10), press('ArrowUp', 10), press('ArrowLeft', 10), press('ArrowDown', 10)]).toEqual([11, 11, 9, 9]);
  expect([press('ArrowRight', 10, true), press('ArrowRight', 355, true), press('ArrowLeft', 5, true)]).toEqual([20, 360, 0]);
  expect([press('Home', 10), press('End', 10), press('Tab', 10)]).toEqual([0, 360, null]);
});
