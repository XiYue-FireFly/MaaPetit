import { describe, expect, it, vi, afterEach } from 'vitest';
import { aggregatorFetch, aggregatorCacheStatus, aggregatorClearCache, aggregatorWindowKey, createAggregatorDevClient, mergeVegetablePlayers, normalizeAggregatorRequest, parseCropsData, sanitizeAggregatorData } from '../src/services/aggregatorService';
import type { AggregatorEndpoint } from '../src/types/aggregator';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), apiGet: vi.fn(), apiPost: vi.fn(), isTauri: vi.fn(() => false) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: bridge.invoke }));
vi.mock('@/utils/backendApi', () => ({ apiGet: bridge.apiGet, apiPost: bridge.apiPost }));
vi.mock('@/utils/paths', () => ({ isTauri: bridge.isTauri }));
afterEach(() => { vi.restoreAllMocks(); bridge.isTauri.mockReturnValue(false); });
const body = { data: { items: [{ id: 1, owner_token: 'secret', nested: [{ access_token: 'secret', name: 'safe' }] }], pagination: { total: '1' } } };
const fresh = (value: unknown = body) => new Response(JSON.stringify(value), { status: 200, headers: { ETag: '"v1"' } });

describe('aggregator normalization', () => {
  it('limits paths to seven endpoints and trims only their allowed parameters', () => {
    expect(() => normalizeAggregatorRequest({ endpoint: 'https://evil.test' as AggregatorEndpoint })).toThrow();
    expect(() => normalizeAggregatorRequest({ endpoint: '__proto__' as AggregatorEndpoint })).toThrow();
    const n = normalizeAggregatorRequest({ endpoint: 'shop_items', page: 9999, limit: 9999, search: '字'.repeat(80), crop: 'ignored' });
    expect(n.query).toEqual({ limit: '50', page: '1000', search: '字'.repeat(64) });
    expect(normalizeAggregatorRequest({ endpoint: 'shop_items' }).key).toBe(normalizeAggregatorRequest({ endpoint: 'shop_items', page: 1, limit: 24, crop: 'ignored', forceRefresh: true }).key);
    expect(() => normalizeAggregatorRequest({ endpoint: 'vegetable_prices', sort: 'evil' as 'price' })).toThrow();
  });
  it('recursively strips token fields and normalizes totals without mutating input', () => {
    const result = sanitizeAggregatorData(body) as typeof body;
    expect(result.data.items[0]).toEqual({ id: 1, nested: [{ name: 'safe' }] });
    expect(result.data.pagination.total).toBe(1);
    expect(body.data.items[0].owner_token).toBe('secret');
  });
  it('matches all UTC+8 boundaries including the previous evening', () => {
    const e = 'vegetable_prices';
    expect(aggregatorWindowKey(e, Date.parse('2026-12-08T05:59:59+08:00'))).toBe('2026-12-07#evening');
    expect(aggregatorWindowKey(e, Date.parse('2026-12-08T06:00:00+08:00'))).toBe('2026-12-08#morning');
    expect(aggregatorWindowKey(e, Date.parse('2026-12-08T12:00:00+08:00'))).toBe('2026-12-08#midday');
    expect(aggregatorWindowKey(e, Date.parse('2026-12-08T20:00:00+08:00'))).toBe('2026-12-08#evening');
    expect(aggregatorWindowKey('shop_items', Date.parse('2026-12-08T05:59:59+08:00'))).toBe('2026-12-07');
  });
});

describe('standalone dev cache host', () => {
  it('does not fetch on creation; single-flights concurrent callers, TTL hits and cooldown', async () => {
    let now = Date.parse('2026-12-08T07:00:00+08:00');
    const fetcher = vi.fn(async () => fresh());
    const client = createAggregatorDevClient(fetcher, () => now);
    expect(fetcher).not.toHaveBeenCalled();
    const results = await Promise.all(Array.from({ length: 20 }, () => client.fetch({ endpoint: 'shop_items' })));
    expect(fetcher).toHaveBeenCalledTimes(1); expect(results.every(r => r.source === 'network_fresh')).toBe(true);
    expect(JSON.stringify(results)).not.toContain('secret');
    const cached = await client.fetch({ endpoint: 'shop_items', forceRefresh: true });
    expect(cached.source).toBe('memory_cache'); expect(cached.cooldownUntil).toBe(now + 8000);
    now += 8000;
    await client.fetch({ endpoint: 'shop_items' }); expect(fetcher).toHaveBeenCalledTimes(1);
    await client.fetch({ endpoint: 'shop_items', forceRefresh: true }); expect(fetcher).toHaveBeenCalledTimes(2);
    expect(client.status().inFlightRequests).toBe(0);
  });
  it('sends ETag on expiration and renews 304 without reading a body', async () => {
    let now = Date.parse('2026-12-08T07:00:00+08:00');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(fresh()).mockResolvedValueOnce(new Response(null, { status: 304 }));
    const client = createAggregatorDevClient(fetcher, () => now);
    const first = await client.fetch({ endpoint: 'wanted_items' }); now += 60_000;
    const second = await client.fetch({ endpoint: 'wanted_items' });
    expect(fetcher.mock.calls[1][1]?.headers).toEqual({ 'If-None-Match': '"v1"' });
    expect(second).toMatchObject({ source: 'network_304', fetchedAt: now, expiresAt: now + 60_000, data: first.data });
    expect(client.status().totalNotModifiedHits).toBe(1);
  });
  it('shares full habitat data for pages with different page sizes', async () => {
    const fetcher = vi.fn(async () => fresh({ data: { items: Array.from({ length: 75 }, (_, id) => ({ id: id + 1 })), pagination: { total: '75' } } }));
    const client = createAggregatorDevClient(fetcher);
    await client.fetch({ endpoint: 'shop_items', habitat: true, limit: 20 });
    const second = await client.fetch<{ items: { id: number }[]; pagination: { total: number } }>({ endpoint: 'shop_items', habitat: true, page: 2, limit: 25 });
    expect(second.data.items[0].id).toBe(26); expect(second.data.items).toHaveLength(25); expect(second.data.pagination.total).toBe(75);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('normalizes preset and vegetable duplicate shapes', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(fresh({ data: ['辣椒'], locked: true })).mockResolvedValueOnce(fresh({ tickets: [{ id: 1 }], items: [{ id: 1 }], pagination: { total: '1' } }));
    const client = createAggregatorDevClient(fetcher);
    expect((await client.fetch({ endpoint: 'vegetable_preset' })).data).toEqual({ crops: ['辣椒'], locked: true });
    expect((await client.fetch({ endpoint: 'vegetable_prices' })).data).toEqual({ items: [{ id: 1 }], pagination: { total: 1 } });
  });
  it('invalidates fresh cache exactly on a window boundary', async () => {
    let now = Date.parse('2026-12-08T11:59:59+08:00');
    const fetcher = vi.fn(async () => fresh()); const client = createAggregatorDevClient(fetcher, () => now);
    await client.fetch({ endpoint: 'vegetable_preset' }); now += 1000;
    expect((await client.fetch({ endpoint: 'vegetable_preset' })).source).toBe('stale_fallback');
    expect(fetcher).toHaveBeenCalledTimes(1); now += 7000;
    expect((await client.fetch({ endpoint: 'vegetable_preset' })).windowKey).toBe('2026-12-08#midday');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('honors Retry-After, backs off 5xx and returns stale during failure', async () => {
    let now = Date.parse('2026-12-08T07:00:00+08:00');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(fresh()).mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '45' } })).mockResolvedValue(new Response(null, { status: 503 }));
    const client = createAggregatorDevClient(fetcher, () => now);
    await client.fetch({ endpoint: 'wanted_items' }); now += 60_000;
    expect(await client.fetch({ endpoint: 'wanted_items' })).toMatchObject({ source: 'stale_fallback', stale: true, upstreamStatus: 429 });
    expect(client.status().backoffUntil).toBe(now + 45_000);
    await client.fetch({ endpoint: 'wanted_items', forceRefresh: true }); expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(client.fetch({ endpoint: 'shop_hot' })).rejects.toThrow('backoff');
    now += 45_000; await client.fetch({ endpoint: 'wanted_items' }); expect(client.status().backoffUntil).toBe(now + 30_000);
    now += 30_000; await client.fetch({ endpoint: 'wanted_items' }); expect(client.status().backoffUntil).toBe(now + 60_000);
    now += 60_000; await client.fetch({ endpoint: 'wanted_items' }); expect(client.status().backoffUntil).toBe(now + 120_000);
  });
  it('handles offline errors without repeated upstream attempts and clears per endpoint', async () => {
    let now = Date.now(); const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(fresh()).mockRejectedValue(new TypeError('offline'));
    const client = createAggregatorDevClient(fetcher, () => now); await client.fetch({ endpoint: 'wanted_items' }); now += 60_000;
    expect((await client.fetch({ endpoint: 'wanted_items' })).source).toBe('stale_fallback');
    expect((await client.fetch({ endpoint: 'wanted_items' })).source).toBe('stale_fallback'); expect(fetcher).toHaveBeenCalledTimes(2);
    expect(client.clear('shop_items').memoryEntries).toBe(1); expect(client.clear('wanted_items').memoryEntries).toBe(0);
  });
  it('bounds LRU to 120 and cannot resurrect cache cleared during a flight', async () => {
    const fetcher = vi.fn(async () => fresh()); const client = createAggregatorDevClient(fetcher);
    for (let page = 1; page <= 121; page++) await client.fetch({ endpoint: 'wanted_items', page });
    expect(client.status().memoryEntries).toBe(120); await client.fetch({ endpoint: 'wanted_items', page: 1 }); expect(fetcher).toHaveBeenCalledTimes(122);
    let resolve!: (r: Response) => void;
    const pending = createAggregatorDevClient(vi.fn(() => new Promise<Response>(r => { resolve = r; })));
    const flight = pending.fetch({ endpoint: 'shop_items' }); pending.clear(); resolve(fresh()); await flight;
    expect(pending.status().memoryEntries).toBe(0);
  });
  it('keeps an unrelated endpoint flight when clearing one endpoint', async () => {
    let resolve!: (r: Response) => void;
    const client = createAggregatorDevClient(vi.fn(() => new Promise<Response>(r => { resolve = r; })));
    const flight = client.fetch({ endpoint: 'wanted_items' }); client.clear('shop_items'); resolve(fresh()); await flight;
    expect(client.status().memoryEntries).toBe(1);
  });
});

describe('crop data helpers and production transport', () => {
  it('parses crops_data formats and merges by stable player identity', () => {
    expect(parseCropsData('辣椒:19, 小麦：12')).toEqual([{ crop: '辣椒', price: 19 }, { crop: '小麦', price: 12 }]);
    expect(parseCropsData('{"辣椒":19}')).toEqual([{ crop: '辣椒', price: 19 }]);
    const result = mergeVegetablePlayers([{ id: 1, author_uid: '1', crops_data: '辣椒:19' }, { id: 2, author_uid: '1', crops_data: '小麦:12' }, { id: 3, author_name: 'same' }, { id: 4, author_name: 'same' }]);
    expect(result).toHaveLength(3); expect(result[0].crops).toHaveLength(2);
  });
  it('uses IPC for desktop, API for WebUI, preserving the request DTO', async () => {
    const request = { endpoint: 'shop_items' as const }; bridge.isTauri.mockReturnValue(true); bridge.invoke.mockResolvedValue({ source: 'network_fresh' });
    await aggregatorFetch(request); await aggregatorCacheStatus(); await aggregatorClearCache('shop_items');
    expect(bridge.invoke).toHaveBeenCalledWith('aggregator_fetch', { request });
    expect(bridge.invoke).toHaveBeenCalledWith('aggregator_cache_status');
    expect(bridge.invoke).toHaveBeenCalledWith('aggregator_clear_cache', { endpoint: 'shop_items' });
    bridge.isTauri.mockReturnValue(false); bridge.apiPost.mockResolvedValue({ source: 'memory_cache' });
    await aggregatorFetch(request); expect(bridge.apiPost).toHaveBeenCalledWith('/aggregator/fetch', request);
  });
  it('does not bypass structured host failures through the dev proxy', async () => {
    bridge.apiPost.mockRejectedValue(new Error('API POST /aggregator/fetch failed (502): {"error":{"code":"UPSTREAM_UNAVAILABLE"}}'));
    await expect(aggregatorFetch({ endpoint: 'shop_items' })).rejects.toThrow('UPSTREAM_UNAVAILABLE');
  });
  it('falls back for a standalone Vite proxy connection failure, including status/clear', async () => {
    const fetcher = vi.fn(async () => fresh()); vi.stubGlobal('fetch', fetcher);
    bridge.apiPost.mockRejectedValue(new Error('API POST /aggregator/fetch failed (500): '));
    try {
      expect((await aggregatorFetch({ endpoint: 'shop_items' })).source).toBe('network_fresh');
      expect(fetcher.mock.calls[0][0]).toMatch(/^\/xbgd-dev-api\/shop\/shop\/items\?/);
      expect((await aggregatorCacheStatus()).memoryEntries).toBe(1);
      expect((await aggregatorClearCache()).memoryEntries).toBe(0);
    } finally { vi.unstubAllGlobals(); }
  });
});
