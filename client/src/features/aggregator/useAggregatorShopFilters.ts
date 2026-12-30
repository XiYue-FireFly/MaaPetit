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

interface ShopSnapshot {
  scopeKey: string;
  response: AggregatorFetchResponse<AggregatorListData> | null;
  items: AggregatorItem[];
  aggregated: boolean;
}

const EMPTY_SHOP_SNAPSHOT: ShopSnapshot = {
  scopeKey: '',
  response: null,
  items: [],
  aggregated: false,
};

const SHOP_INTERNAL = Symbol('shopFiltersInternal');

export function useAggregatorShopFilters({
  channel,
  source,
}: {
  channel: AggregatorChannel;
  source: AggregatorSource;
}) {
  const [trackedSource, setTrackedSource] = useState(source);
  const [filters, setFilters] = useState<AggregatorShopFilters>(EMPTY_SHOP_FILTERS);
  const [uncollectedOnly, setUncollectedOnly] = useState(false);
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<ShopSnapshot>(EMPTY_SHOP_SNAPSHOT);

  const sourceChanged = trackedSource !== source;
  if (sourceChanged) {
    setTrackedSource(source);
    setFilters(EMPTY_SHOP_FILTERS);
    setUncollectedOnly(false);
    setOpen(false);
    setSnapshot(EMPTY_SHOP_SNAPSHOT);
  }

  const activeFilters = sourceChanged ? EMPTY_SHOP_FILTERS : filters;
  const activeUncollectedOnly = sourceChanged ? false : uncollectedOnly;
  const activeOpen = sourceChanged ? false : open;
  const activeSnapshot = sourceChanged ? EMPTY_SHOP_SNAPSHOT : snapshot;

  const isShop = channel === 'shop';
  const canFilterCollection = isShop && source === 'cn';
  const filterCollection = canFilterCollection && activeUncollectedOnly;
  const collection = useShopCollection(filterCollection);
  const hasFilters = isShop && (filterCollection || hasActiveShopFilters(activeFilters));

  const reset = useCallback((closePanel = false) => {
    setFilters(EMPTY_SHOP_FILTERS);
    setUncollectedOnly(false);
    if (closePanel) setOpen(false);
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
      activeSnapshot.scopeKey === params.scopeKey &&
      activeSnapshot.response !== null &&
      responseBelongsToWindow(activeSnapshot.response, params.now, source);
    return {
      displayResponse: params.response ?? (keepSnapshot ? activeSnapshot.response : null),
      effectiveLocalSearchPaginated: keepSnapshot ? activeSnapshot.aggregated : params.aggregateAllPages,
    };
  };

  return {
    filters: activeFilters,
    canFilterCollection,
    filterCollection,
    collection,
    open: activeOpen,
    setOpen,
    setUncollectedOnly,
    hasFilters,
    reset,
    resolveDisplay,
    [SHOP_INTERNAL]: { snapshot: activeSnapshot, setSnapshot, setFilters },
  };
}

type ShopFilterHandle = ReturnType<typeof useAggregatorShopFilters>;

export function useShopSnapshotAndFacets({
  shop,
  isShop,
  groupedProducts,
  scopeKey,
  response,
  baseItems,
  debounced,
  habitat,
  aggregated,
}: {
  shop: ShopFilterHandle;
  isShop: boolean;
  groupedProducts: boolean;
  scopeKey: string;
  response: AggregatorFetchResponse<AggregatorListData> | null;
  baseItems: AggregatorItem[];
  debounced: string;
  habitat: boolean;
  aggregated: boolean;
}) {
  const { snapshot, setSnapshot, setFilters } = shop[SHOP_INTERNAL];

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

  const facetSourceItems = useMemo(() => {
    if (!isShop) return [];
    const loaded = response ? baseItems : snapshot.scopeKey === scopeKey ? snapshot.items : [];
    return groupedProducts ? loaded.concat(shopCatalogItems) : loaded;
  }, [isShop, groupedProducts, response, baseItems, snapshot, scopeKey]);

  const facets = useMemo(
    () =>
      isShop
        ? collectAggregatorShopFacets(facetSourceItems, shop.filters, {
            defaultCategories: !debounced && !habitat && !(response && aggregated) ? CORE_SHOP_CATEGORIES : undefined,
          })
        : EMPTY_SHOP_FACETS,
    [isShop, facetSourceItems, shop.filters, debounced, habitat, response, aggregated],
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
