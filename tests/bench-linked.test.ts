import { expect, it } from 'vitest';
import { runLinkedRepoBenchmark } from '../bench/linked-repos.ts';

it('onboards the built-in linked-repo archetypes', async () => {
  const { results, passed, total } = await runLinkedRepoBenchmark();
  const by = Object.fromEntries(results.map(r => [r.name, r]));
  expect(total).toBe(5);
  expect(passed, results.map(r => `${r.name}: ${r.notes}`).join('\n')).toBeGreaterThanOrEqual(4);
  expect(results.filter(r => /crashed/.test(r.notes))).toEqual([]);

  const shadcn = by['shadcn-tsconfig-app'];
  expect(shadcn.lint.filter(i => i.rule === 'banned-dependency' && i.file === 'src/api/client.ts')).toEqual([]);
  expect(shadcn.usedBy.button).toContain('dashboard-board');

  const shared = by['multi-board-src-shared'];
  expect(shared.repeatSources).toContain('src/components/Card.tsx');

  expect(by['css-modules-bem'].editStyleMode).toBe('inline');
}, 120_000);
