import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import { selectedSort } from '@/components/ui/SortControl';
import { marketItemName } from '@/components/aggregator/aggregatorLocale';
import {
  aggregatorLikeKey,
  loadAggregatorLikes,
  optimisticAggregatorLikeCount,
  rollbackAggregatorLikeCount,
  saveAggregatorLikes,
  setAggregatorLikeState,
} from '@/components/aggregator/aggregatorLikes';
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
import {
  buildAggregatorPageView,
  CHANNEL_OWNER_ENDPOINT,
  feedFailureDetail,
  getAggregatorErrorKey,
  getChannelSiteUrl,
  getItemLikes,
  getMyWantedOfferIds,
  getWantedMatchChannel,
  loadSavedViewMode,
  nextChannelResetMs,
  saveViewMode,
  type AggregatorViewMode,
  type LocalItemOrder,
} from '@/components/aggregator/aggregatorUtils';
import { shopCatalogItems } from '@/components/aggregator/shopCatalogFallback';
import { useShopCollection } from '@/components/aggregator/shopCollection';
import { responseBelongsToWindow } from '@/components/aggregator/useAggregatorFeed';
import { marketFor, useMarketFeed } from '@/components/aggregator/useMarketFeed';
import type { AggregatorChannel, AggregatorItem, AggregatorMutateRequest } from '@/market/contract';
import { aggregatorWindowStartMs } from '@/market/listingRules';
import {
  aggregatorMutate,
  getAggregatorClientToken,
  getAggregatorOwnerTokens,
  vegetablePrices,
} from '@/services/aggregatorService';
import { useAppStore } from '@/stores/appStore';
import { marketSource, serverForSource, type AggregatorSource } from '@/types/config';
import {
  buildLocalOrderFields,
  buildVegetablePriceFields,
  EMPTY_SHOP_SNAPSHOT,
  fallbackChannelForSource,
  resolveInitialExactShopTarget,
  type AggregatorOverlay,
  type AggregatorPanel,
  type ExactShopTarget,
  type ShopSnapshot,
} from './channelState';

const EMPTY_OWNERS: Record<string, string> = {};

export function useAggregatorChannelState({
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
  const aggregatorSource = useAppStore((state) => marketSource(state.gameServer));
  const market = marketFor(aggregatorSource);
  const visibleChannels = market.channels;
  const initialQuery = initialSearch ? marketItemName(initialSearch, language) : '';
  const [channel, setChannel] = useState<AggregatorChannel>('shop');
  const [search, setSearch] = useState(initialQuery);
  const [debounced, setDebounced] = useState(initialQuery);
  const [exactShopTarget, setExactShopTarget] = useState<ExactShopTarget | null>(() =>
    resolveInitialExactShopTarget(initialSearch, initialQuery),
  );
  const [serverSearchFallback, setServerSearchFallback] = useState(false);
  const [flower, setFlower] = useState('');
  const [habitat, setHabitat] = useState(false);
  const [priceSort, setPriceSort] = useState('');
  const [shopFilters, setShopFilters] = useState<AggregatorShopFilters>(EMPTY_SHOP_FILTERS);
  const [uncollectedOnly, setUncollectedOnly] = useState(false);
  const [shopFilterOpen, setShopFilterOpen] = useState(false);
  const [view, setView] = useState<AggregatorViewMode>(loadSavedViewMode);
  const [offerIds, setOfferIds] = useState(getMyWantedOfferIds);
  const [overlay, setOverlay] = useState<AggregatorOverlay>(null);
  const [busyKeys, setBusyKeys] = useState<string[]>([]);
  const [activePanel, setActivePanel] = useState<AggregatorPanel>(
    isDesktopRuntime && initialPanel ? initialPanel : 'channel',
  );
  const [selectedOrder, setLocalOrder] = useState<LocalItemOrder>('recent');
  const [shopSnapshot, setShopSnapshot] = useState<ShopSnapshot>(EMPTY_SHOP_SNAPSHOT);

  const canFilterCollection = channel === 'shop' && aggregatorSource === 'cn';
  const filterCollection = canFilterCollection && uncollectedOnly;
  const shopCollection = useShopCollection(filterCollection);
  const currentSiteUrl = getChannelSiteUrl(channel, aggregatorSource, language);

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

  const prevSourceRef = useRef(aggregatorSource);
  const resetForSource = useCallback((source: AggregatorSource) => {
    prevSourceRef.current = source;
    cancelSearchDebounce();
    setSearch('');
    setDebounced('');
    setPriceSort('');
    setFlower('');
    setHabitat(false);
    setShopFilters(EMPTY_SHOP_FILTERS);
    setUncollectedOnly(false);
    setShopFilterOpen(false);
    setExactShopTarget(null);
    setServerSearchFallback(false);
    setLocalOrder('recent');
    setOverlay(null);
    setChannel((current) => fallbackChannelForSource(source, current));
  }, [cancelSearchDebounce]);

  useEffect(() => {
    if (prevSourceRef.current !== aggregatorSource) resetForSource(aggregatorSource);
  }, [aggregatorSource, resetForSource]);

  const switchSource = (source: AggregatorSource) => {
    if (source === aggregatorSource) return;
    resetForSource(source);
    useAppStore.getState().setGameServer(serverForSource(source));
  };

  const trade = channel === 'consignment' || channel === 'wanted' || channel === 'featured_flower';
  const useShopCatalog = channel === 'shop';
  const hasShopFilters = useShopCatalog && (filterCollection || hasActiveShopFilters(shopFilters));
  const fields = buildLocalOrderFields(useShopCatalog, market.canPost, t);
  const localOrder = selectedSort(fields, selectedOrder) ? selectedOrder : fields[0].value;

  const pending = useRef(new Set<string>());
  const [clientToken] = useState(getAggregatorClientToken);
  const [initialLikes] = useState(() => loadAggregatorLikes(clientToken));
  const likedItems = useRef(initialLikes);
  const confirmedLikes = useRef(new Set(initialLikes));
  const [liked, setLiked] = useState(() => new Set(initialLikes));

  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === debounced) return;
    searchTimer.current = window.setTimeout(() => {
      searchTimer.current = null;
      setDebounced(trimmed);
    }, 350);
    return cancelSearchDebounce;
  }, [search, debounced, cancelSearchDebounce]);

  const { query, feed, localFilters, aggregateAllPages, localPinyinSearch, habitatLocalPinyin, clientSearch } =
    useMarketFeed({
      source: aggregatorSource,
      channel,
      language,
      search: debounced,
      exact: exactShopTarget?.display === debounced ? exactShopTarget.canonical : null,
      serverSearchFallback,
      filters: shopFilters,
      fullShop: filterCollection || selectedOrder !== 'recent',
      habitat,
      flower,
    });

  const response =
    feed.response &&
    feed.responseMatchesRequest !== false &&
    feed.response.endpoint === query.endpoint &&
    (!aggregateAllPages || feed.aggregated === true) &&
    responseBelongsToWindow(feed.response, feed.now, aggregatorSource)
      ? feed.response
      : null;

  const shopScopeKey = JSON.stringify([aggregatorSource, channel, debounced, habitat, shopFilters]);
  const keepShopDisplayDuringScan =
    channel === 'shop' &&
    !response &&
    !hasShopFilters &&
    !feed.error &&
    !feed.reset &&
    shopSnapshot.scopeKey === shopScopeKey &&
    shopSnapshot.response !== null &&
    responseBelongsToWindow(shopSnapshot.response, feed.now, aggregatorSource);
  const displayResponse = response ?? (keepShopDisplayDuringScan ? shopSnapshot.response : null);
  const effectiveLocalSearchPaginated = keepShopDisplayDuringScan ? shopSnapshot.aggregated : aggregateAllPages;

  const season = useMemo(() => {
    if (channel !== 'vegetable_price') return [];
    if (feed.crops?.length) return feed.crops;
    return [...new Set(displayResponse?.data.items.flatMap((item) => vegetablePrices(item).map((row) => row.crop)))];
  }, [channel, feed.crops, displayResponse]);
  const priceFields = buildVegetablePriceFields(season, language);
  const activePrice = priceFields.find((field) => field.value === priceSort || field.reverse === priceSort) ?? priceFields[0];
  const sortCrop = activePrice?.crop;
  const ascending = activePrice?.reverse === priceSort;

  const windowStart = aggregatorWindowStartMs(query.endpoint, feed.now, aggregatorSource);
  const { isProductCatalog, baseItems, items, listings, total } = useMemo(
    () =>
      buildAggregatorPageView(channel, displayResponse, {
        search: clientSearch,
        shopFilters: useShopCatalog ? localFilters : undefined,
        shopCollection,
        localOrder,
        cropOrder: sortCrop ? { crop: sortCrop, ascending } : undefined,
        localSearchPaginated: effectiveLocalSearchPaginated,
        continuous: true,
        now: windowStart,
        language,
        source: aggregatorSource,
      }),
    [
      channel,
      aggregatorSource,
      displayResponse,
      clientSearch,
      useShopCatalog,
      localFilters,
      shopCollection,
      localOrder,
      sortCrop,
      ascending,
      effectiveLocalSearchPaginated,
      windowStart,
      language,
    ],
  );

  useEffect(() => {
    if (channel !== 'shop') {
      setShopSnapshot((prev) =>
        prev.scopeKey === '' && prev.response === null && prev.items.length === 0 ? prev : EMPTY_SHOP_SNAPSHOT,
      );
      return;
    }
    if (response) {
      setShopSnapshot({ scopeKey: shopScopeKey, response, items: baseItems, aggregated: Boolean(feed.aggregated) });
    } else {
      setShopSnapshot((prev) =>
        prev.scopeKey === shopScopeKey ? prev : { scopeKey: shopScopeKey, response: null, items: [], aggregated: false },
      );
    }
  }, [channel, shopScopeKey, response, baseItems, feed.aggregated]);

  const facetSourceItems = useMemo(() => {
    if (!useShopCatalog) return [];
    const loaded = response ? baseItems : shopSnapshot.scopeKey === shopScopeKey ? shopSnapshot.items : [];
    if (!market.groupedProducts) return loaded;
    return loaded.concat(shopCatalogItems);
  }, [useShopCatalog, market, response, baseItems, shopSnapshot, shopScopeKey]);

  const shopFacets = useMemo(
    () =>
      useShopCatalog
        ? collectAggregatorShopFacets(facetSourceItems, shopFilters, {
            defaultCategories: !debounced && !habitat && !(response && feed.aggregated) ? CORE_SHOP_CATEGORIES : undefined,
          })
        : EMPTY_SHOP_FACETS,
    [useShopCatalog, facetSourceItems, shopFilters, debounced, habitat, response, feed.aggregated],
  );

  const appendPage = useCallback(() => {
    void feed.load(false, true);
  }, [feed.load]);

  const shopScannedCount = response?.data.items?.length ?? 0;
  const shopUpstreamTotal = Number(response?.data.pagination?.upstreamTotal ?? response?.data.pagination?.total ?? shopScannedCount);

  const toggleShopFilter = (group: ShopFilterGroupKey, value: string) => {
    const normalized = value.trim();
    if (!normalized) return;
    setShopFilters((current) => toggleShopFilterValue(current, group, normalized, facetSourceItems));
  };
  const clearShopGroup = (group: ShopFilterGroupKey) => {
    setShopFilters((current) => clearShopFilterGroup(current, group, facetSourceItems));
  };
  const removeShopChip = (group: ShopFilterGroupKey, value: string) => {
    setShopFilters((current) => removeShopFilterChip(current, group, value, facetSourceItems));
  };
  const clearShopFiltersOnly = useCallback(() => {
    setShopFilters(EMPTY_SHOP_FILTERS);
    setUncollectedOnly(false);
  }, []);

  const owners = market.canPost ? getAggregatorOwnerTokens(CHANNEL_OWNER_ENDPOINT[channel], feed.now) : EMPTY_OWNERS;
  const cooldown = Math.max(0, Math.ceil(((response?.cooldownUntil ?? 0) - feed.now) / 1000));
  const nextReset = market.hasResetSchedule ? nextChannelResetMs(channel, feed.now) : null;

  const switchChannel = useCallback((next: AggregatorChannel) => {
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
    setShopFilters(EMPTY_SHOP_FILTERS);
    setUncollectedOnly(false);
    setShopFilterOpen(false);
    setLocalOrder('recent');
    setOverlay(null);
  }, [channel, cancelSearchDebounce]);

  const updateSearch = (value: string) => {
    setSearch(value);
    setExactShopTarget(null);
    setServerSearchFallback(false);
  };

  // 页面已经开着时也要换到格连商店频道搜，并收起旧弹层与商店筛选
  useEffect(() => {
    if (!initialSearch) return;
    switchChannel('shop');
    setOverlay(null);
    setLocalOrder('recent');
    setHabitat(false);
    clearShopFiltersOnly();
    setShopFilterOpen(false);
    applySearchImmediate(initialQuery, initialSearch);
    clearInitialSearch?.();
  }, [initialSearch, initialQuery, switchChannel, clearShopFiltersOnly, applySearchImmediate, clearInitialSearch]);

  const run = useCallback(async (key: string, request: AggregatorMutateRequest, refresh = true) => {
    if (pending.current.has(key)) return false;
    pending.current.add(key);
    setBusyKeys([...pending.current]);
    try {
      await aggregatorMutate(request);
      if (refresh) await feed.load(true);
      return true;
    } catch (cause) {
      toast.error(t(getAggregatorErrorKey(cause)));
      return false;
    } finally {
      pending.current.delete(key);
      setBusyKeys([...pending.current]);
    }
  }, [feed.load, t]);

  const like = async (item: AggregatorItem, updateSeller?: (delta: number) => void) => {
    const id = String(item.id);
    const key = `like:${channel}:${id}`;
    if (pending.current.has(key)) return;
    const itemLikeKey = aggregatorLikeKey(channel, id);
    const wasLiked = likedItems.current.has(itemLikeKey);
    const nextLiked = setAggregatorLikeState(likedItems.current, itemLikeKey, !wasLiked);
    likedItems.current = nextLiked;
    setLiked(nextLiked);
    const countChange = optimisticAggregatorLikeCount(getItemLikes(item), wasLiked);
    if (updateSeller) updateSeller(countChange.appliedDelta);
    else feed.updateItem(id, (old) => ({ ...old, likes: countChange.next }));
    const ok = await run(
      key,
      {
        action: 'like_item',
        id,
        data: { targetType: channel === 'vegetable_price' ? 'vegetable_price' : channel, likerToken: clientToken },
      },
      false,
    );
    if (ok) {
      confirmedLikes.current = setAggregatorLikeState(confirmedLikes.current, itemLikeKey, !wasLiked);
      saveAggregatorLikes(clientToken, confirmedLikes.current);
      return;
    }
    const rolledBack = setAggregatorLikeState(likedItems.current, itemLikeKey, wasLiked);
    likedItems.current = rolledBack;
    setLiked(rolledBack);
    saveAggregatorLikes(clientToken, confirmedLikes.current);
    if (updateSeller) updateSeller(-countChange.appliedDelta);
    else {
      feed.updateItem(id, (old) => ({
        ...old,
        likes: rollbackAggregatorLikeCount(getItemLikes(old), countChange.appliedDelta),
      }));
    }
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
      clearShopFiltersOnly();
      setShopFilterOpen(false);
    }
    setOverlay(null);
    if (displayQuery) applySearchImmediate(displayQuery, targetChannel === 'shop' ? rawName : undefined);
  };

  const clearAllFilters = () => {
    applySearchImmediate('');
    setServerSearchFallback(false);
    setFlower('');
    setHabitat(false);
    setShopFilters(EMPTY_SHOP_FILTERS);
    setUncollectedOnly(false);
  };
  const hasActiveFilters = Boolean(search.trim() || debounced.trim() || flower || habitat || hasShopFilters);

  const changeViewMode = (mode: AggregatorViewMode) => {
    setView(mode);
    saveViewMode(mode);
  };

  const scrollKey = useShopCatalog
    ? JSON.stringify([activePanel, shopScopeKey, filterCollection, selectedOrder, view])
    : JSON.stringify([activePanel, channel, aggregatorSource, priceSort, flower, debounced, localOrder, view]);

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

  const loadMore = feed.hasNextPage && !feed.loading && !feed.error && feed.visible ? appendPage : undefined;
  const searchingTrades =
    activePanel === 'channel' &&
    trade &&
    localPinyinSearch &&
    search.trim() === debounced &&
    !items.length &&
    feed.hasNextPage &&
    !feed.failure;
  useEffect(() => {
    if (searchingTrades) loadMore?.();
  }, [searchingTrades, loadMore]);

  return {
    aggregatorSource,
    market,
    visibleChannels,
    currentSiteUrl,
    channel,
    activePanel,
    setActivePanel,
    switchSource,
    switchChannel,
    search,
    debounced,
    updateSearch,
    applySearchImmediate,
    searchSubmit,
    serverSearchFallback,
    setServerSearchFallback,
    flower,
    setFlower,
    habitat,
    setHabitat,
    priceSort,
    setPriceSort,
    shopFilters,
    uncollectedOnly,
    setUncollectedOnly,
    canFilterCollection,
    filterCollection,
    shopCollection,
    shopFilterOpen,
    setShopFilterOpen,
    view,
    changeViewMode,
    offerIds,
    setOfferIds,
    overlay,
    setOverlay,
    busyKeys,
    liked,
    trade,
    useShopCatalog,
    fields,
    localOrder,
    setLocalOrder,
    feed,
    aggregateAllPages,
    localPinyinSearch,
    habitatLocalPinyin,
    response,
    displayResponse,
    shopScopeKey,
    season,
    priceFields,
    activePrice,
    ascending,
    isProductCatalog,
    items,
    listings,
    total,
    shopFacets,
    shopScannedCount,
    shopUpstreamTotal,
    toggleShopFilter,
    clearShopGroup,
    removeShopChip,
    owners,
    cooldown,
    nextReset,
    run,
    like,
    openMatchInChannel,
    clearAllFilters,
    hasActiveFilters,
    scrollKey,
    loadMore,
    searchingTrades,
  };
}
