/** Contract v1.0.0: keep camelCase DTO fields aligned with commands/aggregator.rs. */
export type AggregatorEndpoint = 'shop_items' | 'shop_hot' | 'vegetable_preset' | 'vegetable_prices' | 'featured_flowers' | 'consignment_items' | 'wanted_items';
export type AggregatorChannel = 'shop' | 'vegetable_price' | 'featured_flower' | 'consignment' | 'wanted';
export interface AggregatorFetchRequest {
  endpoint: AggregatorEndpoint;
  page?: number; limit?: number; search?: string; crop?: string; flower?: string;
  sort?: 'price' | 'created_at'; order?: 'desc' | 'asc'; habitat?: boolean;
  cursor?: string; days?: number; forceRefresh?: boolean;
}
export type SyncSource = 'memory_cache' | 'disk_cache' | 'network_fresh' | 'network_304' | 'stale_fallback';
export interface AggregatorFetchResponse<T = unknown> {
  endpoint: AggregatorEndpoint; cacheKey: string; source: SyncSource; stale: boolean;
  degradedReason: string | null; fetchedAt: number; expiresAt: number;
  cooldownUntil: number; etag: string | null; upstreamStatus: number | null;
  windowKey: string; data: T;
}
export interface AggregatorCacheStatus {
  memoryEntries: number; diskEntries: number; inFlightRequests: number;
  backoffUntil: number | null; totalUpstreamRequests: number;
  totalCacheHits: number; totalNotModifiedHits: number;
}
export interface AggregatorPagination { page: number; limit: number; total: number; totalPages?: number }
/** Unknown upstream columns remain optional; UI should use guarded fallbacks. */
export interface AggregatorItem {
  id: string | number; star_code?: string; author_name?: string; author_uid?: string;
  item_name?: string; item_count?: number; price?: number | string; notes?: string;
  description?: string; crops_data?: string; related_name?: string; related_value?: string | number;
  flower?: string; created_at?: string; published_at?: string;
  [key: string]: unknown;
}
export interface AggregatorListData<T = AggregatorItem> {
  items: T[]; pagination: AggregatorPagination; nextCursor?: string | null; hasMore?: boolean;
}
export interface VegetablePresetData { crops: string[]; locked: boolean }
export interface ShopHotData {
  searched: { keyword: string; count: number }[];
  copied: { itemName: string; starCode: string; count: number }[];
}
