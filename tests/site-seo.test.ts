import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('download page is indexable', () => {
  it('does not opt out of indexing', () => {
    expect(read('site/src/pages/download.astro')).not.toMatch(/index=\{false\}/);
  });
  it('is listed in the sitemap', () => {
    expect(read('site/public/sitemap.xml')).toContain('<loc>https://chort.design/download</loc>');
  });
});
