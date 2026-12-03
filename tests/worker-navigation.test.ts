import { expect, test, vi } from 'vitest';
import type { Page } from 'puppeteer-core';
import { gotoWorker } from '../src/core/worker/browser.ts';

test('worker navigation retries transient Vite reloads only', async () => {
  const url = 'http://127.0.0.1:1234/worker.html';
  const goto = vi.fn().mockRejectedValueOnce(Error(`net::ERR_ABORTED at ${url}`)).mockResolvedValue(null);
  await expect(gotoWorker({ goto } as unknown as Page, url)).resolves.toBeNull();
  expect(goto).toHaveBeenCalledTimes(2);
  goto.mockClear().mockRejectedValue(Error('net::ERR_CONNECTION_REFUSED'));
  await expect(gotoWorker({ goto } as unknown as Page, url)).rejects.toThrow('ERR_CONNECTION_REFUSED');
  expect(goto).toHaveBeenCalledTimes(1);
});
