import { afterEach, describe, expect, it, vi } from 'vitest';
import { releaseSlot, reprioritizeSlot, requestSlot, resetFrameQueue, SyncCache } from '../src/web/app/code/frameQueue.ts';

describe('frameQueue', () => {
  afterEach(() => {
    resetFrameQueue();
    vi.useRealTimers();
  });

  it('caps concurrent iframe boots at 4 and starts higher-priority visible cards first', () => {
    const started: string[] = [];
    const slots: number[] = [];
    for (let i = 1; i <= 4; i++) slots.push(requestSlot(1, () => started.push(`initial-${i}`)));
    const margin = requestSlot(1, () => started.push('margin'));
    const visible = requestSlot(2, () => started.push('visible'));
    const promoted = requestSlot(1, () => started.push('promoted'));
    reprioritizeSlot(promoted, 3);

    expect(started).toEqual(['initial-1', 'initial-2', 'initial-3', 'initial-4']);
    releaseSlot(slots[0]);
    expect(started).toEqual(['initial-1', 'initial-2', 'initial-3', 'initial-4', 'promoted']);
    releaseSlot(slots[1]);
    expect(started).toEqual(['initial-1', 'initial-2', 'initial-3', 'initial-4', 'promoted', 'visible']);
    releaseSlot(slots[2]);
    expect(started).toEqual(['initial-1', 'initial-2', 'initial-3', 'initial-4', 'promoted', 'visible', 'margin']);
    releaseSlot(margin);
    releaseSlot(visible);
    releaseSlot(promoted);
  });

  it('auto-releases stalled slots after the safety timeout so queued cards never deadlock', () => {
    vi.useFakeTimers();
    const started: string[] = [];
    for (let i = 1; i <= 5; i++) requestSlot(1, () => started.push(`card-${i}`));
    expect(started).toHaveLength(4);
    vi.advanceTimersByTime(4000);
    expect(started).toEqual(['card-1', 'card-2', 'card-3', 'card-4', 'card-5']);
  });

  it('deduplicates unchanged sync payloads per mountId and resets on clear', () => {
    const cache = new SyncCache();
    expect(cache.shouldSend('m1', 'mode', { mode: 'design', wheel: 'forward' })).toBe(true);
    expect(cache.shouldSend('m1', 'mode', { mode: 'design', wheel: 'forward' })).toBe(false);
    expect(cache.shouldSend('m1', 'mode', { mode: 'interact', wheel: 'forward' })).toBe(true);
    expect(cache.shouldSend('m2', 'mode', { mode: 'design', wheel: 'forward' })).toBe(true);
    cache.clear('m1');
    expect(cache.shouldSend('m1', 'mode', { mode: 'interact', wheel: 'forward' })).toBe(true);
  });
});
