import { useCallback, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import {
  aggregatorLikeKey,
  loadAggregatorLikes,
  optimisticAggregatorLikeCount,
  rollbackAggregatorLikeCount,
  saveAggregatorLikes,
  setAggregatorLikeState,
} from '@/components/aggregator/aggregatorLikes';
import { getAggregatorErrorKey, getItemLikes, getMyWantedOfferIds } from '@/components/aggregator/aggregatorUtils';
import type { AggregatorChannel, AggregatorItem, AggregatorMutateRequest } from '@/market/contract';
import { aggregatorMutate, getAggregatorClientToken } from '@/services/aggregatorService';

export function useAggregatorActions({
  channel,
  loadFeed,
  updateFeedItem,
  t,
}: {
  channel: AggregatorChannel;
  loadFeed: (forceRefresh?: boolean, append?: boolean) => Promise<void>;
  updateFeedItem: (id: string, update: (item: AggregatorItem) => AggregatorItem) => void;
  t: TFunction;
}) {
  const [offerIds, setOfferIds] = useState(getMyWantedOfferIds);
  const [busyKeys, setBusyKeys] = useState<string[]>([]);
  const pending = useRef(new Set<string>());
  const [clientToken] = useState(getAggregatorClientToken);
  const [initialLikes] = useState(() => loadAggregatorLikes(clientToken));
  const likedItems = useRef(initialLikes);
  const confirmedLikes = useRef(new Set(initialLikes));
  const [liked, setLiked] = useState(() => new Set(initialLikes));

  const run = useCallback(async (key: string, request: AggregatorMutateRequest, refresh = true) => {
    if (pending.current.has(key)) return false;
    pending.current.add(key);
    setBusyKeys([...pending.current]);
    try {
      await aggregatorMutate(request);
      if (refresh) await loadFeed(true);
      return true;
    } catch (cause) {
      toast.error(t(getAggregatorErrorKey(cause)));
      return false;
    } finally {
      pending.current.delete(key);
      setBusyKeys([...pending.current]);
    }
  }, [loadFeed, t]);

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
    else updateFeedItem(id, (old) => ({ ...old, likes: countChange.next }));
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
      updateFeedItem(id, (old) => ({
        ...old,
        likes: rollbackAggregatorLikeCount(getItemLikes(old), countChange.appliedDelta),
      }));
    }
  };

  return { offerIds, setOfferIds, busyKeys, liked, run, like };
}
