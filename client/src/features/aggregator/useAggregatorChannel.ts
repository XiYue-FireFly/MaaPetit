import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import { selectedSort } from '@/components/ui/SortControl';
import { marketItemName } from '@/components/aggregator/aggregatorLocale';
import {
  buildAggregatorPageView,
  CHANNEL_OWNER_ENDPOINT,
  feedFailureDetail,
  getChannelSiteUrl,
  getWantedMatchChannel,
  loadSavedViewMode,
  nextChannelResetMs,
  saveViewMode,
  type AggregatorViewMode,
  type LocalItemOrder,
} from '@/components/aggregator/aggregatorUtils';
import { responseBelongsToWindow } from '@/components/aggregator/useAggregatorFeed';
import { marketFor, useMarketFeed } from '@/components/aggregator/useMarketFeed';
import type { AggregatorChannel, AggregatorItem } from '@/market/contract';
import { aggregatorWindowStartMs } from '@/market/listingRules';
import { getAggregatorOwnerTokens, vegetablePrices } from '@/services/aggregatorService';
import { useAppStore } from '@/stores/appStore';
import { marketSource, serverForSource, type AggregatorSource } from '@/types/config';
import {
  buildLocalOrderFields,
  buildVegetablePriceFields,
  fallbackChannelForSource,
  resolveInitialExactShopTarget,
  type AggregatorOverlay,
  type AggregatorPanel,
  type ExactShopTarget,
} from './channelState';
import { useAggregatorActions } from './useAggregatorActions';
import { useAggregatorShopFilters, useShopFacets, useShopSnapshotSync } from './useAggregatorShopFilters';

const EMPTY_OWNERS: Record<string, string> = {};

export function useAggregatorChannel({
  initialSearch,
  initialPanel,
  clearInitialSearch,
  isDesktopRuntime,
  language,
  t,
}: {
  initialSearch: string;
  initialPanel?: AggregatorPanel;
  clearInitialSearch?: () => void;
  isDesktopRuntime: boolean;
  language: string;
  t: TFunction;
}) {
  const source = useAppStore((state) => marketSource(state.gameServer));
  const market = marketFor(source);
  const initialQuery = initialSearch ? marketItemName(initialSearch, language) : '';
  const [channel, setChannel] = useState<AggregatorChannel>('shop');
  const [activePanel, setActivePanel] = useState<AggregatorPanel>(
    isDesktopRuntime && initialPanel ? initialPanel : 'channel',
  );
  const [search, setSearch] = useState(initialQuery);
  const [debounced, setDebounced] = useState(initialQuery);
  const [exactShopTarget, setExactShopTarget] = useState<ExactShopTarget | null>(() =>
    resolveInitialExactShopTarget(initialSearch, initialQuery),
  );
  const [serverSearchFallback, setServerSearchFallback] = useState(false);
  const [flower, setFlower] = useState('');
  const [habitat, setHabitat] = useState(false);
  const [priceSort, setPriceSort] = useState('');
  const [view, setView] = useState<AggregatorViewMode>(loadSavedViewMode);
  const [overlay, setOverlay] = useState<AggregatorOverlay>(null);
  const [selectedOrder, setLocalOrder] = useState<LocalItemOrder>('recent');

  const shop = useAggregatorShopFilters({ channel, source });
  const resetShopAll = shop.resetAll;
  const clearShopFilters = shop.clearFilters;

  const searchTimer = useRef<number | null>(null);
  const cancelSearchDebounce = useCallback(() => {
    if (searchTimer.current !== null) {
      window.clearTimeout(searchTimer.current);
      searchTimer.current = null;
    }
  }, []);

  const applySearchImmediate = useCallback((next: string, exactCanonical?: string) => {
    cancelSearchDebounce();
    const trimmed = next.trim();
    setServerSearchFallback(false);
    setExactShopTarget(exactCanonical && trimmed ? { display: trimmed, canonical: exactCanonical } : null);
    setSearch(next);
    setDebounced(trimmed);
  }, [cancelSearchDebounce]);

  const prevSourceRef = useRef(source);
  const resetForSource = useCallback((nextSource: AggregatorSource) => {
    prevSourceRef.current = nextSource;
    cancelSearchDebounce();
    setSearch('');
    setDebounced('');
    setPriceSort('');
    setFlower('');
    setHabitat(false);
    resetShopAll();
    setExactShopTarget(null);
    setServerSearchFallback(false);
    setLocalOrder('recent');
    setOverlay(null);
    setChannel((current) => fallbackChannelForSource(nextSource, current));
  }, [cancelSearchDebounce, resetShopAll]);

  useEffect(() => {
    if (prevSourceRef.current !== source) resetForSource(source);
  }, [source, resetForSource]);

  const switchSource = (nextSource: AggregatorSource) => {
    if (nextSource === source) return;
    resetForSource(nextSource);
    useAppStore.getState().setGameServer(serverForSource(nextSource));
  };

  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === debounced) return;
    searchTimer.current = window.setTimeout(() => {
      searchTimer.current = null;
      setDebounced(trimmed);
    }, 350);
    return cancelSearchDebounce;
  }, [search, debounced, cancelSearchDebounce]);

  // 每次非空 initialSearch 只消费一次，避免 clearInitialSearch 缺省时手动切换频道被拉回 shop
  const lastConsumedSearchRef = useRef(initialSearch);
  const initialMountClearedRef = useRef(false);
  useEffect(() => {
    if (!initialSearch || initialMountClearedRef.current) return;
    if (lastConsumedSearchRef.current === initialSearch) {
      initialMountClearedRef.current = true;
      clearInitialSearch?.();
    }
  }, [initialSearch, clearInitialSearch]);

  useEffect(() => {
    if (!initialSearch) {
      lastConsumedSearchRef.current = '';
      return;
    }
    if (lastConsumedSearchRef.current === initialSearch) return;
    lastConsumedSearchRef.current = initialSearch;
    cancelSearchDebounce();
    setChannel('shop');
    setActivePanel('channel');
    setOverlay(null);
    setLocalOrder('recent');
    setPriceSort('');
    setFlower('');
    setHabitat(false);
    resetShopAll();
    applySearchImmediate(initialQuery, initialSearch);
    clearInitialSearch?.();
  }, [initialSearch, initialQuery, cancelSearchDebounce, resetShopAll, applySearchImmediate, clearInitialSearch]);

  const trade = channel === 'consignment' || channel === 'wanted' || channel === 'featured_flower';
  const useShopCatalog = channel === 'shop';
  const fields = buildLocalOrderFields(useShopCatalog, market.canPost, t);
  const localOrder = selectedSort(fields, selectedOrder) ? selectedOrder : fields[0].value;

  const { query, feed, localFilters, aggregateAllPages, localPinyinSearch, habitatLocalPinyin, clientSearch } =
    useMarketFeed({
      source,
      channel,
      language,
      search: debounced,
      exact: exactShopTarget?.display === debounced ? exactShopTarget.canonical : null,
      serverSearchFallback,
      filters: shop.filters,
      fullShop: shop.filterCollection || selectedOrder !== 'recent',
      habitat,
      flower,
    });

  const actions = useAggregatorActions({ channel, loadFeed: feed.load, updateFeedItem: feed.updateItem, t });

  const response =
    feed.response &&
    feed.responseMatchesRequest !== false &&
    feed.response.endpoint === query.endpoint &&
    (!aggregateAllPages || feed.aggregated === true) &&
    responseBelongsToWindow(feed.response, feed.now, source)
      ? feed.response
      : null;

  const shopScopeKey = JSON.stringify([source, channel, debounced, habitat, shop.filters]);
  const { displayResponse, effectiveLocalSearchPaginated } = shop.resolveDisplay({
    scopeKey: shopScopeKey,
    response,
    now: feed.now,
    error: feed.error,
    reset: feed.reset,
    aggregateAllPages,
  });

  const season = useMemo(() => {
    if (channel !== 'vegetable_price') return [];
    if (feed.crops?.length) return feed.crops;
    return [...new Set(displayResponse?.data.items.flatMap((item) => vegetablePrices(item).map((row) => row.crop)))];
  }, [channel, feed.crops, displayResponse]);
  const priceFields = buildVegetablePriceFields(season, language);
  const activePrice = priceFields.find((field) => field.value === priceSort || field.reverse === priceSort) ?? priceFields[0];
  const sortCrop = activePrice?.crop;
  const ascending = activePrice?.reverse === priceSort;

  const windowStart = aggregatorWindowStartMs(query.endpoint, feed.now, source);
  const pageView = useMemo(
    () =>
      buildAggregatorPageView(channel, displayResponse, {
        search: clientSearch,
        shopFilters: useShopCatalog ? localFilters : undefined,
        shopCollection: shop.collection,
        localOrder,
        cropOrder: sortCrop ? { crop: sortCrop, ascending } : undefined,
        localSearchPaginated: effectiveLocalSearchPaginated,
        continuous: true,
        now: windowStart,
        language,
        source,
      }),
    [
      channel, source, displayResponse, clientSearch, useShopCatalog, localFilters, shop.collection,
      localOrder, sortCrop, ascending, effectiveLocalSearchPaginated, windowStart, language,
    ],
  );

  useShopSnapshotSync({
    isShop: useShopCatalog,
    scopeKey: shopScopeKey,
    response,
    baseItems: pageView.baseItems,
    aggregated: Boolean(feed.aggregated),
    setSnapshot: shop.setSnapshot,
  });
  const shopFacets = useShopFacets({
    isShop: useShopCatalog,
    groupedProducts: market.groupedProducts,
    scopeKey: shopScopeKey,
    response,
    baseItems: pageView.baseItems,
    snapshot: shop.snapshot,
    filters: shop.filters,
    setFilters: shop.setFilters,
    debounced,
    habitat,
    aggregated: Boolean(feed.aggregated),
  });

  const switchChannel = (next: AggregatorChannel) => {
    if (next === channel) {
      setActivePanel('channel');
      return;
    }
    cancelSearchDebounce();
    setChannel(next);
    setActivePanel('channel');
    setSearch('');
    setDebounced('');
    setExactShopTarget(null);
    setServerSearchFallback(false);
    setPriceSort('');
    setFlower('');
    setHabitat(false);
    resetShopAll();
    setLocalOrder('recent');
    setOverlay(null);
  };

  const updateSearch = (value: string) => {
    setSearch(value);
    setExactShopTarget(null);
    setServerSearchFallback(false);
  };

  const searchSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const preserved = exactShopTarget && search.trim() === exactShopTarget.display ? exactShopTarget.canonical : undefined;
    applySearchImmediate(search, preserved);
  };

  const openMatchInChannel = (item: AggregatorItem) => {
    const targetChannel = getWantedMatchChannel(item) ?? 'shop';
    const rawName = String(item.item_name ?? item.flower ?? item.title ?? '').trim();
    const displayQuery = rawName ? marketItemName(rawName, language) : '';
    switchChannel(targetChannel);
    if (targetChannel === 'shop') {
      setHabitat(false);
      resetShopAll();
    }
    setOverlay(null);
    if (displayQuery) applySearchImmediate(displayQuery, targetChannel === 'shop' ? rawName : undefined);
  };

  const clearAllFilters = () => {
    applySearchImmediate('');
    setServerSearchFallback(false);
    setFlower('');
    setHabitat(false);
    clearShopFilters();
  };

  const appendPage = useCallback(() => { void feed.load(false, true); }, [feed.load]);
  const loadMore = feed.hasNextPage && !feed.loading && !feed.error && feed.visible ? appendPage : undefined;
  const searchingTrades =
    activePanel === 'channel' && trade && localPinyinSearch && search.trim() === debounced &&
    !pageView.items.length && feed.hasNextPage && !feed.failure;

  const reportedFailure = useRef<typeof feed.failure>(null);
  useEffect(() => {
    const failure = feed.failure;
    if (!failure || reportedFailure.current === failure) return;
    reportedFailure.current = failure;
    if (activePanel !== 'channel') return;
    const description = feedFailureDetail(failure.reason, (key) => t(key));
    toast.error(t('aggregator.loadFailed'), {
      id: 'market-sync',
      duration: 5000,
      description: failure.cached ? description + '  ' + t('aggregator.errors.cached') : description,
    });
  }, [activePanel, feed.failure, t]);

  useEffect(() => {
    if (searchingTrades) loadMore?.();
  }, [searchingTrades, loadMore]);

  const shopScannedCount = response?.data.items?.length ?? 0;
  const shopUpstreamTotal = Number(response?.data.pagination?.upstreamTotal ?? response?.data.pagination?.total ?? shopScannedCount);

  return {
    source,
    market,
    currentSiteUrl: getChannelSiteUrl(channel, source, language),
    channel,
    activePanel,
    setActivePanel,
    switchSource,
    switchChannel,
    trade,
    useShopCatalog,
    overlay,
    setOverlay,
    view,
    changeViewMode: (mode: AggregatorViewMode) => { setView(mode); saveViewMode(mode); },
    search: {
      value: search,
      debounced,
      update: updateSearch,
      applyImmediate: applySearchImmediate,
      submit: searchSubmit,
      localPinyin: localPinyinSearch,
      habitatLocalPinyin,
      setServerFallback: setServerSearchFallback,
    },
    filters: {
      flower,
      setFlower,
      habitat,
      setHabitat,
      fields,
      localOrder,
      setLocalOrder,
      season,
      priceFields,
      activePrice,
      ascending,
      setPriceSort,
      clearAll: clearAllFilters,
      hasActive: Boolean(search.trim() || debounced.trim() || flower || habitat || shop.hasFilters),
    },
    shop: {
      ...shop,
      ...shopFacets,
      scopeKey: shopScopeKey,
      scannedCount: shopScannedCount,
      upstreamTotal: shopUpstreamTotal,
    },
    feed: {
      state: feed,
      response,
      displayResponse,
      aggregateAllPages,
      owners: market.canPost ? getAggregatorOwnerTokens(CHANNEL_OWNER_ENDPOINT[channel], feed.now) : EMPTY_OWNERS,
      cooldown: Math.max(0, Math.ceil(((response?.cooldownUntil ?? 0) - feed.now) / 1000)),
      nextReset: market.hasResetSchedule ? nextChannelResetMs(channel, feed.now) : null,
      loadMore,
      searchingTrades,
      scrollKey: useShopCatalog
        ? JSON.stringify([activePanel, shopScopeKey, shop.filterCollection, selectedOrder, view])
        : JSON.stringify([activePanel, channel, source, priceSort, flower, debounced, localOrder, view]),
    },
    pageView,
    actions,
    openMatchInChannel,
  };
}
