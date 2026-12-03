import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);

describe('library and layer boundaries', () => {
  it('keeps library imports and layer directions isolated', () => {
    const allowed: Record<string, string> = {
      mutative: 'src/core/doc/store.ts',
      'fractional-indexing': 'src/core/doc/order.ts',
      'puppeteer-core': 'src/core/worker/browser.ts',
      ws: 'src/core/socket.ts',
      dompurify: 'src/web/worker/normalize.ts',
      '@modelcontextprotocol': 'src/core/mcp.ts',
    };
    for (const path of files('src').filter(name => name.endsWith('.ts'))) {
      const file = path.split(sep).join('/');
      const imports = [...readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\s*\()['"]([^'"]+)['"]/g)].map(m => m[1]);
      for (const name of imports) {
        for (const [lib, owner] of Object.entries(allowed)) if (name === lib || name.startsWith(`${lib}/`)) expect(file).toBe(owner);
        if (file.startsWith('src/shared/')) expect(name).not.toMatch(/^\.\.\/|^\.\/.*core|^\.\/.*web/);
        if (file.startsWith('src/core/doc/')) expect(name).not.toContain('/web/');
        if (file.startsWith('src/core/')) expect(name).not.toContain('/web/');
        if (file.startsWith('src/web/')) expect(name).not.toContain('/core/');
      }
    }
  });
});
