import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS } from '../src/core/mcp.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('download page is indexable', () => {
  it('does not opt out of indexing', () => {
    expect(read('site/src/pages/download.astro')).not.toMatch(/index=\{false\}/);
  });
  it('is listed in the sitemap', () => {
    expect(read('site/public/sitemap.xml')).toContain('<loc>https://chort.design/download</loc>');
  });
});

// The site quotes the core profile's size; keep every mention equal to the set the server actually serves.
describe('site copy matches the core MCP profile', () => {
  for (const page of ['site/src/fixtures.ts', 'site/public/llms.txt']) it(`${page} quotes ${CORE_TOOLS.size} core tools`, () => {
    const counts = [...read(page).matchAll(/(\d+) tools in (?:the core|about)/g)].map(match => Number(match[1]));
    expect(counts.length).toBeGreaterThan(0);
    expect(counts.every(count => count === CORE_TOOLS.size)).toBe(true);
  });
});
