import type { TFunction } from 'i18next';
import type { SortField } from '@/components/ui/SortControl';
import { marketItemName } from '@/components/aggregator/aggregatorLocale';
import { marketFor } from '@/components/aggregator/useMarketFeed';
import type { LocalItemOrder } from '@/components/aggregator/aggregatorUtils';
import type {
  AggregatorChannel,
  AggregatorFetchResponse,
  AggregatorItem,
  AggregatorListData,
  AggregatorMutateRequest,
} from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import type { ShoppingItem } from '@/aggregator/shoppingList';

export type AggregatorPanel = 'channel' | 'shoppingList' | 'priceSubscriptions';

export type AggregatorOverlay =
  | { type: 'removeShoppingItem'; product: Omit<ShoppingItem, 'quantity'> }
  | { type: 'identity' }
  | { type: 'my_posts' }
  | { type: 'publish' }
  | { type: 'confirm'; item: AggregatorItem; action: AggregatorMutateRequest }
  | { type: 'help'; item: AggregatorItem }
  | { type: 'offers'; item: AggregatorItem }
  | { type: 'matches'; items: AggregatorItem[] }
  | { type: 'report_risk'; item: AggregatorItem }
  | null;

export interface ExactShopTarget {
  display: string;
  canonical: string;
}

export interface ShopSnapshot {
  scopeKey: string;
  response: AggregatorFetchResponse<AggregatorListData> | null;
  items: AggregatorItem[];
  aggregated: boolean;
}

export const EMPTY_SHOP_SNAPSHOT: ShopSnapshot = {
  scopeKey: '',
  response: null,
  items: [],
  aggregated: false,
};

export function activeListingStatus(item: AggregatorItem): boolean {
  return !['closed', 'fulfilled', 'sold_out', 'sold', 'completed'].includes(String(item.status ?? 'active'));
}

export function fallbackChannelForSource(source: AggregatorSource, current: AggregatorChannel): AggregatorChannel {
  return marketFor(source).channels.includes(current) ? current : 'shop';
}

export function resolveInitialExactShopTarget(initialSearch: string, displayQuery: string): ExactShopTarget | null {
  const canonical = initialSearch.trim();
  const display = displayQuery.trim();
  return canonical && display ? { display, canonical } : null;
}

export function buildLocalOrderFields(
  useShopCatalog: boolean,
  canPost: boolean,
  t: TFunction,
): SortField<LocalItemOrder>[] {
  const byName: SortField<LocalItemOrder> = {
    label: t('sorting.name'),
    value: 'name',
    direction: 'asc',
    reverse: 'nameDesc',
  };
  if (useShopCatalog) {
    return [
      { label: t('aggregator.catalogPlanets'), value: 'planetsDesc', direction: 'desc', reverse: 'planetsAsc' },
      byName,
      { label: t('aggregator.price'), value: 'priceAsc', direction: 'asc', reverse: 'priceDesc' },
    ];
  }
  const fields: SortField<LocalItemOrder>[] = [
    { label: t('sorting.published'), value: 'recent', direction: 'desc', reverse: 'oldest' },
    byName,
  ];
  if (canPost) {
    fields.push({ label: t('sorting.likes'), value: 'likes', direction: 'desc', reverse: 'likesAsc' });
  }
  return fields;
}

export function buildVegetablePriceFields(season: readonly string[], language: string) {
  return season.map((crop) => ({
    crop,
    label: marketItemName(crop, language),
    value: `desc:${crop}`,
    reverse: `asc:${crop}`,
    direction: 'desc' as const,
  }));
}
