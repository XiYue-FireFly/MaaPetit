import { invoke } from '@tauri-apps/api/core';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { subscribeRadiantCatch } from '@/services/radiantCatchEventService';
import { useAppStore } from '@/stores/appStore';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';

export function RadiantCatchAurora() {
  const { t } = useTranslation();
  useEffect(() => {
    if (!isTauri()) return;
    return subscribeRadiantCatch(({ instance_id, data }) => {
      const { delivery } = useAppStore.getState().externalNotification;
      if (delivery.sendOnRadiantCatch === false) return;
      const place = t(data.mode === 'inland_lake' ? 'radiantCatch.pond' : 'radiantCatch.coast');
      const cast = data.cast_index == null ? '' : t('radiantCatch.cast', { n: data.cast_index });
      const name = data.fish_name?.trim();
      const title = name ? `${t('stats.fishing.radiant.badge')} · ${name}` : t('radiantCatch.fallbackFish');
      void invoke('show_radiant_catch', {
        instanceId: instance_id,
        whale: delivery.radiantWhale === true,
        fish: name && Array.from(title).length > 40 ? name : title,
        detail: [place, cast].filter(Boolean).join(' · '),
      }).catch(error => loggers.app.warn('[radiant-catch] Effect skipped', error));
    });
  }, [t]);
  return null;
}
