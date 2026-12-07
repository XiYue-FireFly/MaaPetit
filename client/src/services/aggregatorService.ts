import { invoke } from '@tauri-apps/api/core';
import { apiGet, apiPost } from '@/utils/backendApi';
import { isTauri } from '@/utils/paths';
import type { AggregatorCacheStatus, AggregatorEndpoint, AggregatorFetchRequest, AggregatorFetchResponse, AggregatorItem } from '@/types/aggregator';

const paths: Record<AggregatorEndpoint, string> = {
  shop_items: '/shop/shop/items', shop_hot: '/shop/shop/items/hot',
  vegetable_preset: '/admin/vegetable-preset/public', vegetable_prices: '/tickets',
  featured_flowers: '/featured-flowers', consignment_items: '/shop/consignment/items', wanted_items: '/shop/wanted/items',
};
const clamp = (value: number | undefined, fallback: number, max: number) =>
  Math.max(1, Math.min(max, Number.isFinite(value) ? Math.trunc(value!) : fallback));
const text = (value: string | undefined, max: number) => Array.from(value?.trim() ?? '').slice(0, max).join('');
export function normalizeAggregatorRequest(r: AggregatorFetchRequest) {
  if (!Object.prototype.hasOwnProperty.call(paths, r.endpoint)) throw new Error('Unknown aggregator endpoint');
  const e = r.endpoint;
  const page = clamp(r.page, 1, 1000);
  const limit = clamp(r.limit, e === 'shop_hot' ? 10 : ['vegetable_prices', 'featured_flowers'].includes(e) ? 30 : 24, e === 'shop_hot' ? 20 : 50);
  const habitat = e === 'shop_items' && r.habitat === true;
  const query: Record<string, string> = {};
  if (e !== 'vegetable_preset' && e !== 'shop_hot') {
    query.page = String(habitat ? 1 : page); query.limit = String(habitat ? 50 : limit);
  }
  if (['shop_items', 'wanted_items', 'consignment_items'].includes(e) && text(r.search, 64)) query.search = text(r.search, 64);
  if (e === 'consignment_items' && text(r.cursor, 128)) query.cursor = text(r.cursor, 128);
  if (e === 'featured_flowers' && text(r.flower, 32)) query.flower = text(r.flower, 32);
  if (habitat) query.habitat = '1';
  if (e === 'shop_hot') { query.days = String(clamp(r.days, 7, 30)); query.limit = String(limit); }
  if (e === 'vegetable_prices') {
    if (r.sort && !['price', 'created_at'].includes(r.sort) || r.order && !['desc', 'asc'].includes(r.order)) throw new Error('Invalid sort/order');
    query.type = 'vegetable_price'; query.sort = r.sort ?? 'price'; query.order = r.order ?? 'desc';
    if (text(r.crop, 32)) query.crop = text(r.crop, 32);
  }
  const sorted = Object.fromEntries(Object.entries(query).sort(([a], [b]) => a.localeCompare(b)));
  const ttl = e === 'vegetable_preset' ? 600_000 : e === 'shop_hot' ? 300_000 : e === 'featured_flowers' || habitat ? 180_000 : 60_000;
  return { endpoint: e, query: sorted, key: `${e}:${JSON.stringify(sorted)}`, page, limit, habitat, ttl };
}

/** UTC+8 server clock; before 06:00 belongs to the previous evening/day. */
export function aggregatorWindowKey(endpoint: AggregatorEndpoint, now = Date.now()): string {
  if (!['shop_items', 'consignment_items', 'vegetable_prices', 'vegetable_preset'].includes(endpoint)) return '';
  const shifted = now + 8 * 3_600_000;
  const hour = new Date(shifted).getUTCHours();
  const day = new Date(shifted - (hour < 6 ? 86_400_000 : 0)).toISOString().slice(0, 10);
  return endpoint === 'shop_items' || endpoint === 'consignment_items' ? day : `${day}#${hour >= 6 && hour < 12 ? 'morning' : hour >= 12 && hour < 20 ? 'midday' : 'evening'}`;
}
/** UI owner may use this when scheduling a detected window rollover. No timer starts here. */
export const aggregatorWindowJitter = () => 3000 + Math.floor(Math.random() * 12_001);

export function sanitizeAggregatorData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeAggregatorData);
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (key.toLowerCase().endsWith('_token')) continue;
      result[key] = sanitizeAggregatorData(child);
    }
    if (result.pagination && typeof result.pagination === 'object') {
      const pagination = result.pagination as Record<string, unknown>;
      const total = Number(pagination.total);
      pagination.total = Number.isFinite(total) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(total))) : 0;
    }
    return result;
  }
  return value;
}
function normalizeBody(endpoint: AggregatorEndpoint, raw: unknown): unknown {
  const body = sanitizeAggregatorData(raw) as Record<string, unknown>;
  if (body?.success === false) throw new Error('Upstream rejected the request');
  const data = body?.data ?? body;
  if (endpoint === 'vegetable_preset') return { crops: Array.isArray(data) ? data : (data as Record<string, unknown>)?.crops ?? [], locked: body?.locked ?? (data as Record<string, unknown>)?.locked ?? false };
  if (endpoint === 'vegetable_prices' && data && typeof data === 'object') {
    const result = { ...data as Record<string, unknown> };
    result.items ??= result.tickets; delete result.tickets; return result;
  }
  return data;
}
function present(r: AggregatorFetchResponse, n: ReturnType<typeof normalizeAggregatorRequest>): AggregatorFetchResponse {
  const data = r.data as Record<string, unknown>;
  if (!n.habitat || !Array.isArray(data?.items)) return r;
  const total = data.items.length;
  return { ...r, data: { ...data, items: data.items.slice((n.page - 1) * n.limit, n.page * n.limit), pagination: { page: n.page, limit: n.limit, total, totalPages: Math.ceil(total / n.limit) } } };
}

/** Only used by standalone Vite development. No network occurs until fetch is called. */
export function createAggregatorDevClient(fetcher: typeof fetch = (...args) => fetch(...args), clock = () => Date.now()) {
  const cache = new Map<string, AggregatorFetchResponse>();
  const flights = new Map<string, Promise<AggregatorFetchResponse>>();
  const endpointGenerations = new Map<AggregatorEndpoint, number>();
  let backoffUntil = 0, backoffStatus: number | null = null, failures = 0, requests = 0, hits = 0, notModified = 0, generation = 0;
  const status = (): AggregatorCacheStatus => ({ memoryEntries: cache.size, diskEntries: 0, inFlightRequests: flights.size, backoffUntil: backoffUntil > clock() ? backoffUntil : null, totalUpstreamRequests: requests, totalCacheHits: hits, totalNotModifiedHits: notModified });
  const touch = (key: string, value: AggregatorFetchResponse) => { cache.delete(key); cache.set(key, value); while (cache.size > 120) cache.delete(cache.keys().next().value!); };
  const stale = (old: AggregatorFetchResponse | undefined, error: unknown, upstreamStatus: number | null): AggregatorFetchResponse => {
    if (!old) throw error;
    return { ...old, source: 'stale_fallback', stale: true, degradedReason: error instanceof Error ? error.message : String(error), upstreamStatus };
  };
  return {
    status,
    clear(endpoint?: AggregatorEndpoint) {
      if (endpoint && !Object.prototype.hasOwnProperty.call(paths, endpoint)) throw new Error('Unknown aggregator endpoint');
      if (endpoint) endpointGenerations.set(endpoint, (endpointGenerations.get(endpoint) ?? 0) + 1);
      else generation++;
      for (const [key, value] of cache) if (!endpoint || value.endpoint === endpoint) cache.delete(key);
      return status();
    },
    async fetch<T = unknown>(request: AggregatorFetchRequest): Promise<AggregatorFetchResponse<T>> {
      const n = normalizeAggregatorRequest(request), now = clock(), old = cache.get(n.key);
      if (backoffUntil > now) { if (old) hits++; return present(stale(old, new Error(`Upstream backoff until ${backoffUntil}`), backoffStatus), n) as AggregatorFetchResponse<T>; }
      if (old && old.windowKey !== aggregatorWindowKey(n.endpoint, now) && now < old.cooldownUntil) {
        hits++;
        return present({ ...old, source: 'stale_fallback', stale: true, expiresAt: Math.min(old.expiresAt, now), degradedReason: 'Server window changed; refresh cooldown' }, n) as AggregatorFetchResponse<T>;
      }
      if (old && old.windowKey === aggregatorWindowKey(n.endpoint, now) && ((!request.forceRefresh && now < old.expiresAt) || now < old.cooldownUntil)) {
        hits++; touch(n.key, old);
        return present({ ...old, source: 'memory_cache', stale: now >= old.expiresAt }, n) as AggregatorFetchResponse<T>;
      }
      let flight = flights.get(n.key);
      if (!flight) {
        const startedGeneration = generation;
        const startedEndpointGeneration = endpointGenerations.get(n.endpoint) ?? 0;
        flight = (async () => {
          requests++;
          let statusCode: number | null = null;
          try {
            const resp = await fetcher(`/xbgd-dev-api${paths[n.endpoint]}?${new URLSearchParams(n.query)}`, { headers: old?.etag ? { 'If-None-Match': old.etag } : {}, redirect: 'error', signal: AbortSignal.timeout(20_000) });
            statusCode = resp.status;
            backoffStatus = statusCode;
            if (!resp.ok && resp.status !== 304) {
              const seconds = Number(resp.headers.get('Retry-After'));
              const date = Date.parse(resp.headers.get('Retry-After') ?? '');
              const retry = Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : Number.isFinite(date) ? Math.max(0, date - clock()) : 0;
              backoffUntil = clock() + Math.max(retry, 15_000 * 2 ** Math.min(failures++, 3));
              throw new Error(`Aggregator upstream unavailable (${resp.status})`);
            }
            const timestamp = clock();
            const data = resp.status === 304 && old ? old.data : normalizeBody(n.endpoint, await resp.json());
            if (resp.status === 304) notModified++;
            const result: AggregatorFetchResponse = { endpoint: n.endpoint, cacheKey: n.key, source: resp.status === 304 ? 'network_304' : 'network_fresh', stale: false, degradedReason: null, fetchedAt: timestamp, expiresAt: timestamp + n.ttl, cooldownUntil: timestamp + 8000, etag: resp.headers.get('ETag') ?? (resp.status === 304 ? old?.etag ?? null : null), upstreamStatus: resp.status, windowKey: aggregatorWindowKey(n.endpoint, timestamp), data };
            failures = 0; backoffUntil = 0;
            if (generation === startedGeneration && (endpointGenerations.get(n.endpoint) ?? 0) === startedEndpointGeneration) touch(n.key, result);
            return result;
          } catch (error) {
            if (backoffUntil <= clock()) backoffUntil = clock() + 15_000 * 2 ** Math.min(failures++, 3);
            return stale(old, error, statusCode);
          }
        })();
        flights.set(n.key, flight);
        const pending = flight;
        void flight.finally(() => { if (flights.get(n.key) === pending) flights.delete(n.key); }).catch(() => {});
      }
      return present(await flight, n) as AggregatorFetchResponse<T>;
    },
  };
}

const devClient = createAggregatorDevClient();
let devFallback = false;
function backendUnavailable(error: unknown) {
  // Business/validation errors must never trigger an extra upstream request.
  return error instanceof TypeError || error instanceof Error && /failed \((404|500|502|503|504)\):/.test(error.message) && !error.message.includes('"error"');
}
export async function aggregatorFetch<T = unknown>(request: AggregatorFetchRequest): Promise<AggregatorFetchResponse<T>> {
  normalizeAggregatorRequest(request);
  if (isTauri()) return invoke('aggregator_fetch', { request });
  if (import.meta.env.DEV && devFallback) return devClient.fetch<T>(request);
  try { return await apiPost('/aggregator/fetch', request); }
  catch (error) {
    if (!import.meta.env.DEV || !backendUnavailable(error)) throw error;
    devFallback = true; return devClient.fetch<T>(request);
  }
}
export async function aggregatorCacheStatus(): Promise<AggregatorCacheStatus> {
  if (isTauri()) return invoke('aggregator_cache_status');
  if (import.meta.env.DEV && devFallback) return devClient.status();
  try { return await apiGet('/aggregator/status'); }
  catch (error) {
    if (!import.meta.env.DEV || !backendUnavailable(error)) throw error;
    devFallback = true; return devClient.status();
  }
}
export async function aggregatorClearCache(endpoint?: AggregatorEndpoint): Promise<AggregatorCacheStatus> {
  if (isTauri()) return invoke('aggregator_clear_cache', { endpoint: endpoint ?? null });
  if (import.meta.env.DEV && devFallback) return devClient.clear(endpoint);
  try { return await apiPost('/aggregator/cache/clear', { endpoint }); }
  catch (error) {
    if (!import.meta.env.DEV || !backendUnavailable(error)) throw error;
    devFallback = true; return devClient.clear(endpoint);
  }
}

export interface CropPrice { crop: string; price: number }
/** Accept the site's crop:price strings and JSON forms without evaluating content. */
export function parseCropsData(value: unknown): CropPrice[] {
  if (typeof value === 'string') {
    try { const parsed: unknown = JSON.parse(value); if (parsed && typeof parsed === 'object') return parseCropsData(parsed); } catch { /* compact text format */ }
    return value.split(/[,，;；\n|]+/).flatMap(part => {
      const match = part.trim().match(/^(.+?)\s*[:：]\s*(\d+(?:\.\d+)?)$/);
      return match ? [{ crop: match[1].trim(), price: Number(match[2]) }] : [];
    });
  }
  if (Array.isArray(value)) return value.flatMap(parseCropsData);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.crop === 'string' && Number.isFinite(Number(record.price))) return [{ crop: record.crop, price: Number(record.price) }];
    return Object.entries(record).flatMap(([crop, price]) => Number.isFinite(Number(price)) && Number(price) >= 0 ? [{ crop, price: Number(price) }] : []);
  }
  return [];
}
export interface MergedVegetablePlayer { key: string; authorName: string; authorUid: string; starCode: string; crops: CropPrice[]; items: AggregatorItem[] }
export function mergeVegetablePlayers(items: AggregatorItem[]): MergedVegetablePlayer[] {
  const groups = new Map<string, MergedVegetablePlayer>();
  for (const item of items) {
    const key = item.author_uid ? `uid:${item.author_uid}` : item.star_code ? `star:${item.star_code}` : `item:${item.id}`;
    const group = groups.get(key) ?? { key, authorName: item.author_name ?? '', authorUid: item.author_uid ?? '', starCode: item.star_code ?? '', crops: [], items: [] };
    const prices = parseCropsData(item.crops_data);
    if (!prices.length && item.related_name && Number.isFinite(Number(item.related_value))) prices.push({ crop: item.related_name, price: Number(item.related_value) });
    // Input is sorted by the selected server ordering; preserve its first observation.
    for (const price of prices) if (!group.crops.some(c => c.crop === price.crop)) group.crops.push(price);
    group.items.push(item); groups.set(key, group);
  }
  return [...groups.values()];
}
