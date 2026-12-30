import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  clearShopFilterGroup,
  collectAggregatorShopFacets,
  CORE_SHOP_CATEGORIES,
  EMPTY_SHOP_FACETS,
  EMPTY_SHOP_FILTERS,
  hasActiveShopFilters,
  removeShopFilterChip,
  toggleShopFilterValue,
  type AggregatorShopFilters,
  type ShopFilterGroupKey,
} from '@/components/aggregator/aggregatorShopFilters';
import { shopCatalogItems } from '@/components/aggregator/shopCatalogFallback';
import { useShopCollection } from '@/components/aggregator/shopCollection';
import { responseBelongsToWindow } from '@/components/aggregator/useAggregatorFeed';
import type { AggregatorChannel, AggregatorFetchResponse, AggregatorItem, AggregatorListData } from '@/market/contract';
import type { AggregatorSource } from '@/types/config';
import { EMPTY_SHOP_SNAPSHOT, type ShopSnapshot } from './channelState';

export function useAggregatorShopFilters({
  channel,
  source,
}: {
  channel: AggregatorChannel;
  source: AggregatorSource;
}) {
  const [filters, setFilters] = useState<AggregatorShopFilters>(EMPTY_SHOP_FILTERS);
  const [uncollectedOnly, setUncollectedOnly] = useState(false);
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<ShopSnapshot>(EMPTY_SHOP_SNAPSHOT);

  const isShop = channel === 'shop';
  const canFilterCollection = isShop && source === 'cn';
  const filterCollection = canFilterCollection && uncollectedOnly;
  const collection = useShopCollection(filterCollection);
  const hasFilters = isShop && (filterCollection || hasActiveShopFilters(filters));

  const clearFilters = useCallback(() => {
    setFilters(EMPTY_SHOP_FILTERS);
    setUncollectedOnly(false);
  }, []);

  const resetAll = useCallback(() => {
    setFilters(EMPTY_SHOP_FILTERS);
    setUncollectedOnly(false);
    setOpen(false);
  }, []);

  const resolveDisplay = (params: {
    scopeKey: string;
    response: AggregatorFetchResponse<AggregatorListData> | null;
    now: number;
    error: string;
    reset: boolean;
    aggregateAllPages: boolean;
  }) => {
    const keepSnapshot =
      isShop &&
      !params.response &&
      !hasFilters &&
      !params.error &&
      !params.reset &&
      snapshot.scopeKey === params.scopeKey &&
      snapshot.response !== null &&
      responseBelongsToWindow(snapshot.response, params.now, source);
    return {
      displayResponse: params.response ?? (keepSnapshot ? snapshot.response : null),
      effectiveLocalSearchPaginated: keepSnapshot ? snapshot.aggregated : params.aggregateAllPages,
    };
  };

  return {
    filters,
    setFilters,
    uncollectedOnly,
    setUncollectedOnly,
    canFilterCollection,
    filterCollection,
    collection,
    open,
    setOpen,
    hasFilters,
    snapshot,
    setSnapshot,
    clearFilters,
    resetAll,
    resolveDisplay,
  };
}

export function useShopSnapshotSync({
  isShop,
  scopeKey,
  response,
  baseItems,
  aggregated,
  setSnapshot,
}: {
  isShop: boolean;
  scopeKey: string;
  response: AggregatorFetchResponse<AggregatorListData> | null;
  baseItems: AggregatorItem[];
  aggregated: boolean;
  setSnapshot: React.Dispatch<React.SetStateAction<ShopSnapshot>>;
}) {
  useEffect(() => {
    if (!isShop) {
      setSnapshot((prev) =>
        prev.scopeKey === '' && prev.response === null && prev.items.length === 0 ? prev : EMPTY_SHOP_SNAPSHOT,
      );
      return;
    }
    if (response) {
      setSnapshot({ scopeKey, response, items: baseItems, aggregated });
    } else {
      setSnapshot((prev) =>
        prev.scopeKey === scopeKey ? prev : { scopeKey, response: null, items: [], aggregated: false },
      );
    }
  }, [isShop, scopeKey, response, baseItems, aggregated, setSnapshot]);
}

export function useShopFacets({
  isShop,
  groupedProducts,
  scopeKey,
  response,
  baseItems,
  snapshot,
  filters,
  setFilters,
  debounced,
  habitat,
  aggregated,
}: {
  isShop: boolean;
  groupedProducts: boolean;
  scopeKey: string;
  response: AggregatorFetchResponse<AggregatorListData> | null;
  baseItems: AggregatorItem[];
  snapshot: ShopSnapshot;
  filters: AggregatorShopFilters;
  setFilters: React.Dispatch<React.SetStateAction<AggregatorShopFilters>>;
  debounced: string;
  habitat: boolean;
  aggregated: boolean;
}) {
  const facetSourceItems = useMemo(() => {
    if (!isShop) return [];
    const loaded = response ? baseItems : snapshot.scopeKey === scopeKey ? snapshot.items : [];
    return groupedProducts ? loaded.concat(shopCatalogItems) : loaded;
  }, [isShop, groupedProducts, response, baseItems, snapshot, scopeKey]);

  const facets = useMemo(
    () =>
      isShop
        ? collectAggregatorShopFacets(facetSourceItems, filters, {
            defaultCategories: !debounced && !habitat && !(response && aggregated) ? CORE_SHOP_CATEGORIES : undefined,
          })
        : EMPTY_SHOP_FACETS,
    [isShop, facetSourceItems, filters, debounced, habitat, response, aggregated],
  );

  const toggleTag = (group: ShopFilterGroupKey, value: string) => {
    const normalized = value.trim();
    if (!normalized) return;
    setFilters((current) => toggleShopFilterValue(current, group, normalized, facetSourceItems));
  };
  const clearGroup = (group: ShopFilterGroupKey) => {
    setFilters((current) => clearShopFilterGroup(current, group, facetSourceItems));
  };
  const removeChip = (group: ShopFilterGroupKey, value: string) => {
    setFilters((current) => removeShopFilterChip(current, group, value, facetSourceItems));
  };

  return { facets, toggleTag, clearGroup, removeChip };
}
