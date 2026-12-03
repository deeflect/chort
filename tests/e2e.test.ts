import { test } from 'vitest';

test('full backend end-to-end', async () => {
  await import('../tools/e2e.ts');
}, 60000);
