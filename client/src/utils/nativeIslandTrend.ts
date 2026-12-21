import type { TFunction } from 'i18next';

export function trendCounts(t: TFunction, catches: number, failures: number) {
  return [
    t('fishingIsland.seriesCatches') + ' ' + t('fishingIsland.catchesShort', { n: catches }),
    t('fishingIsland.seriesFails') + ' ' + t('fishingIsland.failsShort', { n: failures }),
  ].join(' · ');
}
