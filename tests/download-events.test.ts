import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { render } from '../site/src/render.tsx';

it('keeps download-page navigation separate from release clicks', () => {
  const links = render().match(/<a [^>]*href="\/download"[^>]*>/g) ?? [];
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) expect(link).toContain('data-umami-event="cta"');
});

const page = readFileSync(new URL('../site/src/pages/download.astro', import.meta.url), 'utf8');

it('tracks both paths to GitHub Releases', () => {
  const links = page.match(/<a [^>]*href=\{releases\}[^>]*>/g) ?? [];
  expect(links).toHaveLength(2);
  for (const link of links) expect(link).toContain('data-umami-event="release_click"');
});

it('counts only successful Homebrew copies and never sends clipboard contents', async () => {
  const track = vi.fn(), writeText = vi.fn().mockRejectedValueOnce(Error('denied')).mockResolvedValueOnce(undefined);
  let click!: () => void;
  const button = { dataset: { copy: 'brew command' }, classList: { add: vi.fn() }, addEventListener: (_: string, fn: () => void) => { click = fn; } };
  runInNewContext(page.split('<script is:inline>')[1].split('</script>')[0], {
    navigator: { clipboard: { writeText } }, document: { querySelector: () => button }, window: { umami: { track } },
    clearTimeout: vi.fn(), setTimeout: vi.fn(),
  });
  click();
  await Promise.resolve();
  expect(track).not.toHaveBeenCalled();
  click();
  await Promise.resolve();
  expect(track.mock.calls).toEqual([['install_copy']]);
});
