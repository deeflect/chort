import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { CodeArea, FramePick, FrameRect, OutlineNode } from '../../../shared/code.ts';
import type { Position } from './model.ts';

export type FrameEvent = { mountId: string } & (
  | { type: 'ready' | 'painted' | 'settled' | 'leave' | 'deselect' | 'escape' }
  | { type: 'metrics'; scrollWidth: number; scrollHeight: number; frame: number }
  | ({ type: 'hover' | 'selection' | 'inspect' } & FramePick)
  | ({ type: 'dblclick'; editable: boolean; text: string; hash: string } & FramePick)
  | { type: 'outline'; nodes: OutlineNode[] }
  | { type: 'positions'; nodes: Position[] }
  | { type: 'area'; phase: 'move'; rect: FrameRect }
  | { type: 'area'; phase: 'cancel' }
  | ({ type: 'area'; phase: 'end'; area: Omit<CodeArea, 'viewport'> } & FramePick)
  | { type: 'hold'; key: 'alt' | 'space'; down: boolean }
  | { type: 'shortcut'; key: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }
  | { type: 'wheel'; x: number; y: number; dx: number; dy: number; zoom: boolean }
);

// Bounded iframe boot queue: prevents System view from firing dozens of concurrent Vite iframe loads over HTTP/1.1.
const MAX_CONCURRENT = 4;
const SAFETY_MS = 4000;

type Entry = {
  id: number;
  priority: number; // higher starts first (on-screen > margin-preloaded)
  grant: () => void;
};

let nextId = 1;
const active = new Map<number, ReturnType<typeof setTimeout>>();
const pending: Entry[] = [];

function pump() {
  while (active.size < MAX_CONCURRENT && pending.length > 0) {
    let best = 0;
    for (let i = 1; i < pending.length; i++) {
      if (pending[i].priority > pending[best].priority) best = i;
    }
    const [next] = pending.splice(best, 1);
    const timer = setTimeout(() => releaseSlot(next.id), SAFETY_MS);
    active.set(next.id, timer);
    next.grant();
  }
}

export function requestSlot(priority: number, grant: () => void): number {
  const id = nextId++;
  pending.push({ id, priority, grant });
  pump();
  return id;
}

export function reprioritizeSlot(id: number, priority: number): void {
  const entry = pending.find((item) => item.id === id);
  if (entry) entry.priority = priority;
}

export function releaseSlot(id: number): void {
  const idx = pending.findIndex((item) => item.id === id);
  if (idx >= 0) pending.splice(idx, 1);
  const timer = active.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    active.delete(id);
  }
  pump();
}

// Test helper: clear module-level queue state between unit tests.
export function resetFrameQueue(): void {
  for (const timer of active.values()) clearTimeout(timer);
  active.clear();
  pending.length = 0;
}

// Viewport-gated, concurrency-limited mount trigger for preview iframes. Once granted, the iframe stays mounted;
// its concurrency slot releases as soon as the iframe reports `ready` (or after SAFETY_MS).
export function useFrameSlot(ref: RefObject<Element | null>, enabled: boolean, ready: boolean): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  const [visible, setVisible] = useState(false);
  const [mounted, setMounted] = useState(false);
  const slotRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled) {
      setMounted(false);
      if (slotRef.current !== null) {
        releaseSlot(slotRef.current);
        slotRef.current = null;
      }
      return;
    }
    if (mounted) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setNear(true);
      setVisible(true);
      return;
    }
    const nearObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { rootMargin: '250px 0px' },
    );
    const visObserver = new IntersectionObserver(
      (entries) => {
        setVisible(entries.some((e) => e.isIntersecting));
      },
      { rootMargin: '0px' },
    );
    nearObserver.observe(el);
    visObserver.observe(el);
    return () => {
      nearObserver.disconnect();
      visObserver.disconnect();
    };
  }, [ref, enabled, mounted]);

  useEffect(() => {
    if (!enabled || !near || mounted || slotRef.current !== null) return;
    slotRef.current = requestSlot(visible ? 2 : 1, () => setMounted(true));
  }, [enabled, near, mounted, visible]);

  useEffect(() => {
    if (slotRef.current !== null && !mounted) reprioritizeSlot(slotRef.current, visible ? 2 : 1);
  }, [visible, mounted]);

  useEffect(() => {
    if (ready && slotRef.current !== null) {
      releaseSlot(slotRef.current);
      slotRef.current = null;
    }
  }, [ready]);

  useEffect(() => () => {
    if (slotRef.current !== null) {
      releaseSlot(slotRef.current);
      slotRef.current = null;
    }
  }, []);

  return enabled && mounted;
}

// One window message listener shared across all SampleFrame instances instead of N listeners.
type SampleListener = (event: MessageEvent) => void;
const sampleListeners = new Map<string, SampleListener>();
let sampleListening = false;
function dispatchSample(event: MessageEvent) {
  if (event.origin !== location.origin || typeof event.data?.mountId !== 'string') return;
  sampleListeners.get(event.data.mountId)?.(event);
}
export function subscribeSample(mountId: string, listener: SampleListener): () => void {
  sampleListeners.set(mountId, listener);
  if (!sampleListening && typeof window !== 'undefined') {
    window.addEventListener('message', dispatchSample);
    sampleListening = true;
  }
  return () => {
    if (sampleListeners.get(mountId) === listener) sampleListeners.delete(mountId);
    if (!sampleListeners.size && sampleListening && typeof window !== 'undefined') {
      window.removeEventListener('message', dispatchSample);
      sampleListening = false;
    }
  };
}

// Per-mountId dedupe cache so syncAll skips unchanged mode/playback/reducedMotion/anchors payloads.
export class SyncCache {
  private last = new Map<string, Map<string, string>>();
  shouldSend(mountId: string, type: string, detail: object): boolean {
    const encoded = JSON.stringify(detail);
    let perMount = this.last.get(mountId);
    if (!perMount) {
      perMount = new Map();
      this.last.set(mountId, perMount);
    }
    if (perMount.get(type) === encoded) return false;
    perMount.set(type, encoded);
    return true;
  }
  clear(mountId: string): void {
    this.last.delete(mountId);
  }
}

export type FrameMetric = { scrollWidth: number; scrollHeight: number };

// A drawn page can show. One with a picture over it waits until its late parts are in too.
const SETTLED = ':settled';
export const isRevealed = (ready: ReadonlySet<string>, mountId: string, pictured: boolean) => ready.has(pictured ? mountId + SETTLED : mountId);

// Batches iframe metrics and ready mountIds into one render per animation frame during System load bursts.
export function useFrameUpdates() {
  const [metrics, setMetrics] = useState<Record<string, FrameMetric>>({});
  const [readyMounts, setReadyMounts] = useState<ReadonlySet<string>>(() => new Set());
  const queuedMetrics = useRef<Record<string, FrameMetric>>({});
  const queuedReady = useRef<Map<string, boolean>>(new Map());
  const raf = useRef(0);

  const flush = useCallback(() => {
    raf.current = 0;
    const m = queuedMetrics.current;
    if (Object.keys(m).length) {
      queuedMetrics.current = {};
      setMetrics((prev) => {
        let changed = false;
        for (const [id, next] of Object.entries(m)) {
          if (prev[id]?.scrollWidth !== next.scrollWidth || prev[id]?.scrollHeight !== next.scrollHeight) {
            changed = true;
            break;
          }
        }
        return changed ? { ...prev, ...m } : prev;
      });
    }
    if (queuedReady.current.size) {
      const updates = queuedReady.current;
      queuedReady.current = new Map();
      setReadyMounts((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const [mountId, isReady] of updates) {
          if (isReady ? !next.has(mountId) : next.has(mountId)) {
            changed = true;
            if (isReady) next.add(mountId);
            else next.delete(mountId);
          }
        }
        return changed ? next : prev;
      });
    }
  }, []);

  const schedule = useCallback(() => {
    if (!raf.current) raf.current = requestAnimationFrame(flush);
  }, [flush]);

  const queueMetric = useCallback((id: string, scrollWidth: number, scrollHeight: number) => {
    queuedMetrics.current[id] = { scrollWidth, scrollHeight };
    schedule();
  }, [schedule]);

  const clearMetric = useCallback((id: string) => {
    delete queuedMetrics.current[id];
    setMetrics((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const setMountReady = useCallback((mountId: string, ready: boolean) => {
    queuedReady.current.set(mountId, ready);
    schedule();
  }, [schedule]);

  useEffect(() => () => { if (raf.current) cancelAnimationFrame(raf.current); }, []);

  const drawn = useRef(new WeakMap<HTMLIFrameElement, string>()), whole = useRef(new WeakSet<HTMLIFrameElement>());
  const early = useRef(new WeakMap<HTMLIFrameElement, MessageEvent<FrameEvent>>());
  const revealFrame = useCallback((el: HTMLIFrameElement, mountId: string) => {
    if (drawn.current.get(el) === mountId) setMountReady(mountId, true);
    if (whole.current.has(el)) setMountReady(mountId + SETTLED, true);
  }, [setMountReady]);
  const hideFrame = useCallback((mountId: string) => {
    setMountReady(mountId, false);
    setMountReady(mountId + SETTLED, false);
  }, [setMountReady]);
  // True when the message is dealt with. A picture also holds the board's height until the page under it is whole.
  const holdFrame = (el: HTMLIFrameElement, event: MessageEvent<FrameEvent>, pictured: boolean, receive: (event: MessageEvent<FrameEvent>) => void) => {
    const { type, mountId } = event.data;
    if (type === 'metrics' && pictured && !whole.current.has(el)) { early.current.set(el, event); return true; }
    if (type !== 'painted' && type !== 'settled') return false;
    if (type === 'painted') drawn.current.set(el, mountId); else whole.current.add(el);
    revealFrame(el, mountId);
    const held = type === 'settled' && early.current.get(el);
    if (held) receive(held);
    return true;
  };

  return { metrics, readyMounts, queueMetric, clearMetric, revealFrame, hideFrame, holdFrame };
}
