import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { IconButtons } from '../src/web/app/ui/gallery/buttons.tsx';
import { Whole } from '../src/web/app/ui/gallery/parts.tsx';

const cells = (html: string) => html.split('class="gallery-cell"').length - 1;

it('mounts a gallery section alone as live controls and whole as a state sheet', () => {
  const alone = renderToStaticMarkup(createElement(IconButtons));
  expect(alone).not.toContain('gallery-title');
  expect(alone).not.toContain('>rest<');
  expect(cells(alone)).toBe(2); // the live button, selected (disabled lives in the card state strip)

  const sheet = renderToStaticMarkup(createElement(Whole.Provider, { value: true }, createElement(IconButtons)));
  expect(sheet).toContain('gallery-title');
  expect(cells(sheet)).toBe(6); // rest, hover, pressed, focus, disabled, selected
});
