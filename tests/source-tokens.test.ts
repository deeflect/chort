import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';

test('a self-consistent draft can still diverge from the app', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chort-tokens-'));
  try {
    const doc = join(dir, 'doc.json'), css = join(dir, 'app.css');
    writeFileSync(css, ':root { --container-layers:240px; --font-sans:"Inter"; --unused:0; --font-book:serif; --color-ink:#ABC; } .dark { --extra:8px; }');
    const check = (tokens: Record<string, string>) => {
      writeFileSync(doc, JSON.stringify({ tokens }));
      return spawnSync(process.execPath, ['--experimental-strip-types', 'tools/check-tokens.ts', doc, css], { encoding: 'utf8' });
    };
    const linked = { '--container-layers': '240px', '--font-sans': 'Inter' };
    expect(check(linked).status).toBe(0);
    const drift = check({ ...linked, '--container-layers': '248px', '--extra': '8px' });
    expect(drift.status).toBe(1);
    expect(drift.stdout).toContain('changed --container-layers');
    expect(drift.stdout).toContain('missing --extra');
    expect(check({ '--font-book': '"serif"' }).status).toBe(1);
    expect(check({ '--color-ink': '#abc' }).status).toBe(0);
    expect(check({ '--Color-ink': '#abc' }).status).toBe(1);
    expect(check({}).status).toBe(2);
    writeFileSync(css, 'body { color: black; }');
    expect(check(linked).status).toBe(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
