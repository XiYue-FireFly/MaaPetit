import i18n from '@/i18n';

interface TaskFailureHintInput {
  entryName: string;
  taskLabel: string;
}

export function buildTaskFailureHint({ entryName }: TaskFailureHintInput): string | null {
  switch (entryName) {
    case '__MXU_PRETASK__start_game':
      return i18n.t('taskRuntime.failureHints.start_game');
    case 'daily_routine':
      return i18n.t('taskRuntime.failureHints.daily_routine');
    case 'crop_market_check':
      return i18n.t('taskRuntime.failureHints.crop_market_check');
    case 'glen_shop_publish':
      return i18n.t('taskRuntime.failureHints.glen_shop_publish');
    case 'galactic_bazaar_daily':
      return i18n.t('taskRuntime.failureHints.galactic_bazaar_daily');
    case 'fishing_spot':
      return i18n.t('taskRuntime.failureHints.fishing_spot');
    default:
      return null;
  }
}
