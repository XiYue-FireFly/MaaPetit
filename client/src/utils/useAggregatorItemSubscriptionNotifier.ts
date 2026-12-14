import { useEffect, useRef } from 'react';
import { useAppStore } from '@/stores/appStore';
import type { AggregatorListData } from '@/types/aggregator';
import i18n from '@/i18n';
import { aggregatorFetch, aggregatorWindowKey } from '@/services/aggregatorService';
import { isTauri } from '@/utils/paths';
import { dispatchExternalNotification } from '@/utils/sendExternalNotification';
import {
  buildAggregatorReminderItemText,
  dispatchDueAggregatorItemSubscriptions,
  loadAggregatorItemSubscriptions,
  saveAggregatorItemSubscriptions,
} from '@/components/aggregator/aggregatorItemSubscriptions';
import { loggers } from '@/utils/logger';

const CHECK_INTERVAL_MS = 30_000;
const RETRY_INTERVAL_MS = 5 * 60_000;

export function useAggregatorItemSubscriptionNotifier(): void {
  const running = useRef(false);
  const retryAt = useRef(0);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;

    const checkSubscriptions = async () => {
      if (!active || running.current || Date.now() < retryAt.current) return;
      const settings = useAppStore.getState().externalNotification;
      if (!settings.delivery.enable || !settings.configs.some((config) => config.enabled !== false)) return;
      const subscriptions = loadAggregatorItemSubscriptions();
      if (!subscriptions.some((item) => !item.sentAt && item.remindAt <= Date.now())) return;

      running.current = true;
      try {
        const result = await dispatchDueAggregatorItemSubscriptions(
          subscriptions,
          Date.now(),
          async (itemName) => {
            const response = await aggregatorFetch<AggregatorListData>({
              endpoint: 'shop_items',
              search: itemName,
              page: 1,
              limit: 50,
              forceRefresh: true,
            });
            if (response.stale || response.windowKey !== aggregatorWindowKey('shop_items')) {
              throw new Error('Shop item data is stale');
            }
            return response.data.items ?? [];
          },
          (_title, content) => dispatchExternalNotification(settings.configs, i18n.t('aggregator.subscriptions.notificationTitle'), content, 'run'),
          (itemName, listings) => buildAggregatorReminderItemText(itemName, listings, {
            noListings: i18n.t('aggregator.subscriptions.notificationNoListings'),
            noStarCodes: i18n.t('aggregator.subscriptions.notificationNoStarCodes'),
            starCodes: i18n.t('aggregator.subscriptions.notificationStarCodes'),
          }),
          (items) => {
            const current = loadAggregatorItemSubscriptions();
            return items.every((snapshot) => current.some((item) =>
              item.id === snapshot.id && item.remindAt === snapshot.remindAt && !item.sentAt && item.remindAt <= Date.now(),
            ));
          },
        );

        if (result.sentIds.length) {
          const sentIds = new Set(result.sentIds);
          const current = loadAggregatorItemSubscriptions();
          const scheduledTimes = new Map(subscriptions.map((item) => [item.id, item.remindAt]));
          const sentAt = Date.now();
          const updated = current.map((item) => sentIds.has(item.id) && scheduledTimes.get(item.id) === item.remindAt && !item.sentAt ? { ...item, sentAt } : item);
          if (!saveAggregatorItemSubscriptions(updated)) {
            loggers.app.warn('购物提醒已发送，但本机未能保存提醒状态。');
          }
        }
        retryAt.current = result.retryIds.length ? Date.now() + RETRY_INTERVAL_MS : 0;
      } catch (error) {
        retryAt.current = Date.now() + RETRY_INTERVAL_MS;
        loggers.app.warn('聚合站购物提醒暂时无法发送:', error);
      } finally {
        running.current = false;
      }
    };

    const onWake = () => { retryAt.current = 0; void checkSubscriptions(); };
    void checkSubscriptions();
    const timer = window.setInterval(() => void checkSubscriptions(), CHECK_INTERVAL_MS);
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, []);
}
