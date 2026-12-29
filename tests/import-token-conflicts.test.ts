import { expect, it } from 'vitest';
import { applyOperation } from '../src/core/doc/ops.ts';
import { createTemplateDoc, importFromDoc } from '../src/core/templates.ts';

it('keeps inherited theme values for skipped tokens while importing new tokens', () => {
  const target = createTemplateDoc('blank');
  target.tokens = { '--space': '24px', '--ink': '#000' };
  target.themes = { compact: { '--ink': '#111' } };
  target.tokenMeta = { '--space': { description: 'Local spacing' } };
  const source = createTemplateDoc('blank');
  source.tokens = { '--space': '20px', '--size': '18px' };
  source.themes = { compact: { '--space': '2px', '--size': '11px' } };
  source.tokenMeta = { '--space': { description: 'Source spacing' }, '--size': { description: 'Label' } };

  const plan = importFromDoc(target, source, { tokens: true });
  expect(plan).toMatchObject({ tokensImported: 1, tokensSkipped: 1 });
  for (const op of plan.operations) applyOperation(target, op);
  expect(target.themes).toEqual({ compact: { '--ink': '#111', '--size': '11px' } });
  expect(target.tokenMeta).toEqual({ '--space': { description: 'Local spacing' }, '--size': { description: 'Label' } });
  expect(importFromDoc(target, source, { tokens: true }).operations).toEqual([]);
});
