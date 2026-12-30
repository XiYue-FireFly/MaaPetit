import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import { flushSaveConfigAsync, useAppStore } from '@/stores/appStore';
import { useWeixinSession } from '@/utils/weixinSession';
import {
  AGGREGATOR_ITEM_SUBSCRIPTIONS_UPDATED,
  loadAggregatorItemSubscriptions,
  saveAggregatorItemSubscriptions,
  type AggregatorItemSubscription,
} from '@/aggregator/aggregatorItemSubscriptions';
import {
  AGGREGATOR_VEGETABLE_PRICE_SUBSCRIPTIONS_UPDATED,
  loadAggregatorVegetablePriceSubscriptions,
  saveAggregatorVegetablePriceSubscriptions,
  type AggregatorVegetablePriceSubscription,
} from '@/aggregator/aggregatorVegetablePriceSubscriptions';
import {
  loadShoppingList,
  MAX_SHOPPING_ITEMS,
  normalizeShoppingName,
  planShoppingRemoval,
  saveShoppingList,
  setShoppingQuantity,
  type ShoppingItem,
} from '@/aggregator/shoppingList';
import type { AggregatorOverlay, AggregatorPanel } from './channelState';

export function useAggregatorSubscriptions({
  activePanel,
  isDesktopRuntime,
  setOverlay,
  t,
}: {
  activePanel: AggregatorPanel;
  isDesktopRuntime: boolean;
  setOverlay: (overlay: AggregatorOverlay) => void;
  t: TFunction;
}) {
  const externalNotification = useAppStore((state) => state.externalNotification);
  const { canReceiveAutomatically } = useWeixinSession();
  const [notificationConfigured, setNotificationConfigured] = useState<boolean | null>(null);
  const [shoppingList, setShoppingList] = useState(loadShoppingList);
  const [subscriptions, setSubscriptions] = useState(loadAggregatorItemSubscriptions);
  const [reminderProduct, setReminderProduct] = useState<string | null>(null);
  const [priceSubscriptions, setPriceSubscriptions] = useState(loadAggregatorVegetablePriceSubscriptions);

  useEffect(() => {
    if (!isDesktopRuntime || (activePanel !== 'shoppingList' && activePanel !== 'priceSubscriptions')) return;
    let active = true;
    setNotificationConfigured(null);
    void flushSaveConfigAsync()
      .then(async () => {
        if (active) return invoke<boolean>('subscription_notification_available');
      })
      .then(
        (available) => {
          if (active && available !== undefined) setNotificationConfigured(available);
        },
        () => {
          if (active) setNotificationConfigured(false);
        },
      );
    return () => {
      active = false;
    };
  }, [activePanel, isDesktopRuntime, externalNotification, canReceiveAutomatically]);

  useEffect(() => {
    const refreshSubscriptions = () => setSubscriptions(loadAggregatorItemSubscriptions());
    window.addEventListener(AGGREGATOR_ITEM_SUBSCRIPTIONS_UPDATED, refreshSubscriptions);
    return () => window.removeEventListener(AGGREGATOR_ITEM_SUBSCRIPTIONS_UPDATED, refreshSubscriptions);
  }, []);

  useEffect(() => {
    const refreshSubscriptions = () => setPriceSubscriptions(loadAggregatorVegetablePriceSubscriptions());
    window.addEventListener(AGGREGATOR_VEGETABLE_PRICE_SUBSCRIPTIONS_UPDATED, refreshSubscriptions);
    return () => window.removeEventListener(AGGREGATOR_VEGETABLE_PRICE_SUBSCRIPTIONS_UPDATED, refreshSubscriptions);
  }, []);

  const saveSubscriptions = (next: AggregatorItemSubscription[]) => {
    if (!saveAggregatorItemSubscriptions(next)) return false;
    setSubscriptions(next);
    return true;
  };

  const savePriceSubscriptions = (next: AggregatorVegetablePriceSubscription[]) => {
    if (!saveAggregatorVegetablePriceSubscriptions(next)) return false;
    setPriceSubscriptions(next);
    return true;
  };

  const quantities = useMemo(
    () => new Map(shoppingList.map((item) => [normalizeShoppingName(item.itemName), item.quantity])),
    [shoppingList],
  );
  const totalQuantity = shoppingList.reduce((sum, item) => sum + item.quantity, 0);

  const changeQuantity = (product: Omit<ShoppingItem, 'quantity'>, quantity: number, confirmed = false) => {
    if (!quantities.has(normalizeShoppingName(product.itemName)) && shoppingList.length >= MAX_SHOPPING_ITEMS) {
      toast.info(t('aggregator.shoppingLimit', { count: MAX_SHOPPING_ITEMS }));
      return;
    }
    const key = normalizeShoppingName(product.itemName);
    if (quantity === 0 && quantities.has(key)) {
      const saved = loadAggregatorItemSubscriptions();
      const { remaining, needsConfirmation } = planShoppingRemoval(product.itemName, saved);
      if (needsConfirmation && !confirmed) {
        setOverlay({ type: 'removeShoppingItem', product });
        return;
      }
      if (remaining.length !== saved.length && !saveSubscriptions(remaining)) {
        toast.error(t('aggregator.subscriptions.saveFailed'));
        return;
      }
      if (key === reminderProduct) setReminderProduct(null);
    }
    const next = setShoppingQuantity(shoppingList, product, quantity);
    setShoppingList(next);
    saveShoppingList(next);
  };

  return {
    notificationConfigured,
    shoppingList,
    quantities,
    totalQuantity,
    changeQuantity,
    subscriptions,
    saveSubscriptions,
    reminderProduct,
    setReminderProduct,
    priceSubscriptions,
    savePriceSubscriptions,
  };
}
