import { useEffect, useRef } from 'react';
import { useAppStore } from '@/stores/appStore';
import type { AggregatorListData } from '@/types/aggregator';
import i18n from '@/i18n';
import { aggregatorFetch, aggregatorWindowKey } from '@/services/aggregatorService';
import { isTauri } from '@/utils/paths';
import { dispatchExternalNotification } from '@/utils/sendExternalNotification';
import { getConfiguredExternalNotificationConfigs } from '@/utils/notificationConfig';
import { loggers } from '@/utils/logger';
import {
  buildAggregatorVegetablePriceAlertText,
  findAggregatorVegetablePriceAlerts,
  loadAggregatorVegetablePriceSubscriptions,
  selectAggregatorVegetablePriceAlertBatch,
  saveAggregatorVegetablePriceSubscriptions,
} from '@/components/aggregator/aggregatorVegetablePriceSubscriptions';

const CHECK_INTERVAL_MS = 5 * 60_000;
const MIN_WAKE_INTERVAL_MS = 30_000;
const RETRY_INTERVAL_MS = 5 * 60_000;

function alertKey(id: string, windowKey: string, price: number): string {
  return `${id}\u0000${windowKey}\u0000${price}`;
}

export function useAggregatorVegetablePriceSubscriptionNotifier(): void {
  const running = useRef(false);
  const retryAt = useRef(0);
  const lastCheckAt = useRef(0);
  const sentDuringSession = useRef(new Set<string>());

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;

    const checkSubscriptions = async () => {
      const checkedAt = Date.now();
      if (!active || running.current || checkedAt < retryAt.current || checkedAt - lastCheckAt.current < MIN_WAKE_INTERVAL_MS) return;
      if (!getConfiguredExternalNotificationConfigs(useAppStore.getState().externalNotification).length) return;
      const subscriptions = loadAggregatorVegetablePriceSubscriptions();
      if (!subscriptions.length) return;

      running.current = true;
      try {
        const alerts = [];
        let hadFailures = false;
        const expectedWindowKey = aggregatorWindowKey('vegetable_prices', checkedAt);
        for (const subscription of subscriptions) {
          try {
            const response = await aggregatorFetch<AggregatorListData>({
              endpoint: 'vegetable_prices',
              crop: subscription.crop ?? undefined,
              sort: 'price',
              order: 'desc',
              page: 1,
              limit: 50,
            });
            if (!active) return;
            if (response.stale || response.windowKey !== expectedWindowKey) {
              hadFailures = true;
              continue;
            }
            const result = findAggregatorVegetablePriceAlerts([subscription], response.data.items ?? [], checkedAt);
            alerts.push(...result.filter((alert) => !sentDuringSession.current.has(alertKey(alert.subscription.id, alert.windowKey, alert.price))));
          } catch (error) {
            hadFailures = true;
            loggers.app.warn('聚合站菜价订阅读取失败，已跳过该项:', error);
          }
        }

        if (!active) return;
        const latestSubscriptions = loadAggregatorVegetablePriceSubscriptions();
        const { batch, hasMore } = selectAggregatorVegetablePriceAlertBatch(alerts, latestSubscriptions);
        if (!batch.length) {
          retryAt.current = hadFailures ? Date.now() + RETRY_INTERVAL_MS : 0;
          return;
        }

        const latestConfigs = getConfiguredExternalNotificationConfigs(useAppStore.getState().externalNotification);
        if (!latestConfigs.length) return;
        const content = buildAggregatorVegetablePriceAlertText(batch, {
          allCrops: i18n.t('aggregator.priceSubscriptions.allCrops'),
          highestPrice: i18n.t('aggregator.priceSubscriptions.highestPrice'),
          price: i18n.t('aggregator.priceSubscriptions.price'),
          starCodes: i18n.t('aggregator.priceSubscriptions.starCodes'),
          noStarCodes: i18n.t('aggregator.priceSubscriptions.noStarCodes'),
          currency: i18n.t('aggregator.currency'),
        });
        const delivered = await dispatchExternalNotification(
          latestConfigs,
          i18n.t('aggregator.priceSubscriptions.notificationTitle'),
          content,
          'run',
          { multilineContent: true },
        );
        if (!active) return;
        if (!delivered) {
          retryAt.current = Date.now() + RETRY_INTERVAL_MS;
          return;
        }

        const deliveredKeys = new Set(batch.map((alert) => alertKey(alert.subscription.id, alert.windowKey, alert.price)));
        for (const key of deliveredKeys) sentDuringSession.current.add(key);
        const deliveredById = new Map(batch.map((alert) => [alert.subscription.id, alert]));
        const current = loadAggregatorVegetablePriceSubscriptions();
        const updated = current.map((subscription) => {
          const alert = deliveredById.get(subscription.id);
          return alert && subscription.crop === alert.subscription.crop
            ? { ...subscription, lastNotifiedWindow: alert.windowKey, lastNotifiedPrice: alert.price }
            : subscription;
        });
        if (!saveAggregatorVegetablePriceSubscriptions(updated)) {
          loggers.app.warn('菜价提醒已发送，但本机未能保存提醒状态。');
          retryAt.current = Date.now() + RETRY_INTERVAL_MS;
          return;
        }
        retryAt.current = hadFailures || hasMore ? Date.now() + RETRY_INTERVAL_MS : 0;
      } catch (error) {
        retryAt.current = Date.now() + RETRY_INTERVAL_MS;
        loggers.app.warn('聚合站菜价提醒暂时无法发送:', error);
      } finally {
        running.current = false;
        lastCheckAt.current = Date.now();
      }
    };

    const onWake = () => { void checkSubscriptions(); };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void checkSubscriptions();
    };
    void checkSubscriptions();
    const timer = window.setInterval(() => void checkSubscriptions(), CHECK_INTERVAL_MS);
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
}
