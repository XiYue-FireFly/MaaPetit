import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AggregatorFetchRequest, AggregatorFetchResponse, AggregatorListData } from '../src/types/aggregator';

// A small hook adapter runs this hook's asynchronous state/effects in Node, with
// the same stable refs, dependency comparison and cleanup on each render. The
// request/clock behavior under test is the real useAggregatorFeed implementation.
const harness = vi.hoisted(() => {
  let cursor = 0, scheduled = false;
  const slots: { value?: unknown; deps?: unknown[]; cleanup?: () => void }[] = [];
  const effects: (() => void)[] = [];
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const h = {
    render: () => {},
    begin() { cursor = 0; },
    flush() { while (effects.length) effects.shift()!(); },
    clear() { for (const s of slots) s.cleanup?.(); slots.length = 0; effects.length = 0; scheduled = false; },
    useState(initial: unknown) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[index].value, (next: unknown) => {
        const current = slots[index].value;
        const value = typeof next === 'function' ? next(current) : next;
        if (Object.is(current, value)) return;
        slots[index].value = value;
        if (!scheduled) { scheduled = true; queueMicrotask(() => { scheduled = false; h.render(); }); }
      }];
    },
    useRef(value: unknown) { const index = cursor++; slots[index] ??= { value: { current: value } }; return slots[index].value; },
    useCallback(value: unknown, deps: unknown[]) { const index = cursor++; if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { value, deps }; return slots[index].value; },
    useEffect(effect: () => (() => void) | undefined, deps: unknown[]) {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].deps, deps)) {
        const previous = slots[index]?.cleanup; slots[index] = { deps };
        effects.push(() => { previous?.(); slots[index].cleanup = effect(); });
      }
    },
  };
  return h;
});
const network = vi.hoisted(() => ({ fetch: vi.fn(), status: vi.fn(), clear: vi.fn(), owners: vi.fn() }));
vi.mock('react', () => ({ useState: harness.useState, useRef: harness.useRef, useCallback: harness.useCallback, useEffect: harness.useEffect }));
vi.mock('../src/services/aggregatorService', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/services/aggregatorService')>();
  return { ...actual, aggregatorFetch: network.fetch, aggregatorCacheStatus: network.status, aggregatorClearCache: network.clear, clearAggregatorOwnerTokens: network.owners, aggregatorWindowJitter: () => 3000 };
});
import { useAggregatorFeed } from '../src/components/aggregator/useAggregatorFeed';
import { aggregatorWindowKey } from '../src/services/aggregatorService';
afterEach(() => { harness.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('F-01 real feed reset acceptance', () => {
  it('keeps reset through failed load/query change and clears it only on accepted new-window data', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(Date.parse('2026-12-08T11:59:59+08:00'));
    vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
    let fail = false;
    network.fetch.mockImplementation(async (request: AggregatorFetchRequest) => {
      if (request.endpoint === 'vegetable_preset') return { endpoint: request.endpoint, windowKey: aggregatorWindowKey(request.endpoint), data: { crops: [] } };
      if (fail) throw new Error('fixture new-window failure');
      return { endpoint: request.endpoint, windowKey: aggregatorWindowKey(request.endpoint), expiresAt: Date.now() + 60_000, data: { items: [], pagination: { total: 0 } } } as AggregatorFetchResponse<AggregatorListData>;
    });
    network.clear.mockResolvedValue({}); network.status.mockResolvedValue({});
    let request: AggregatorFetchRequest = { endpoint: 'vegetable_prices' };
    let feed!: ReturnType<typeof useAggregatorFeed>;
    harness.render = () => { harness.begin(); feed = useAggregatorFeed(request); harness.flush(); };
    harness.render(); await vi.advanceTimersByTimeAsync(0); expect(feed.reset).toBe(false);
    fail = true; await vi.advanceTimersByTimeAsync(1000); expect(feed.reset).toBe(true); expect(feed.response).toBeNull();
    await vi.advanceTimersByTimeAsync(3000); expect(feed.error).toContain('fixture'); expect(feed.reset).toBe(true);
    request = { endpoint: 'vegetable_prices', order: 'asc' }; harness.render(); await vi.advanceTimersByTimeAsync(0);
    expect(feed.reset).toBe(true);
    fail = false; await feed.load(true); await vi.advanceTimersByTimeAsync(0);
    expect(feed.response?.windowKey).toBe('2026-12-08#12'); expect(feed.reset).toBe(false); expect(feed.error).toBe('');
  });
});
