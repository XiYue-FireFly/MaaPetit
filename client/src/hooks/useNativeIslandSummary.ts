import { analysisPanel, changeAnalysis, initialAnalysis } from '@/utils/nativeIslandAnalysis';
import { useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import type { HarvestActivity } from '@/utils/harvestIsland';
import type { FishingStatsResponse } from '@/utils/fishingStats';
import { createFishingOverlayLoader } from '@/utils/fishingOverlayLoader';
import { buildFishingOverlayViewModelForScope } from '@/utils/fishingOverlayStats';
import { buildIslandLiveActivity } from '@/utils/fishingIslandTelemetry';
import { formatAppVersionTag } from '@/utils/fishingComparison';
import { withReadTimeout, type SessionCommit } from '@/utils/harvestSnapshot';
import { localizedCreatureName } from '@/utils/handbookCreatures';
import type { DebugTelemetryState } from '@/utils/debugOverlayModel';

// Use the main application's existing account selection and price settings. Only
// display strings cross into the native painter, never the account document.
export function useNativeIslandSummary(enabled: boolean, active: boolean, run: string | null,
  harvest: HarvestActivity | null, theme: string, appTheme: string) {
  const { t, i18n } = useTranslation();
  const [selection, select] = useState(initialAnalysis);
  const [today, setToday] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [state, setState] = useState<{ response: FishingStatsResponse; owner?: string }>();
  const [telemetry, setTelemetry] = useState<DebugTelemetryState | null>(null);
  const fish = enabled && !fallback && !harvest;
  const loader = useMemo(() => createFishingOverlayLoader(
    accountKey => withReadTimeout(invoke<FishingStatsResponse>('get_fishing_stats', { accountKey })),
    (response, owner) => setState({ response, owner }),
    accountKey => withReadTimeout(invoke<FishingStatsResponse>('get_fishing_stats_readonly', { accountKey })),
  ), []);

  useEffect(() => {
    if (!enabled) { setFallback(false); return; }
    let disposed = false;
    const off = listen('island-webview-handoff', () => { if (!disposed) setFallback(true); });
    return () => { disposed = true; void off.then(fn => fn()); };
  }, [enabled]);
  useEffect(() => {
    if (!fish) { select(initialAnalysis); setToday(false); return; }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest: DebugTelemetryState | null = null;
    const listeners = [
      listen<number>('island-native-analysis', e => { if (!disposed) select(s => changeAnalysis(s, e.payload)); }),
      listen<boolean>('island-native-today', e => { if (!disposed) setToday(e.payload === true); }),
      listen<SessionCommit>('harvest-session-committed', e => { if (!disposed) loader.committed(e.payload); }),
      listen<{ commitScope?: string }>('fishing-stats-changed', e => { if (!disposed) loader.notify(e.payload?.commitScope); }),
      listen<DebugTelemetryState>('island-native-telemetry', e => {
        if (disposed) return;
        latest = e.payload;
        timer ??= setTimeout(() => { timer = undefined; setTelemetry(latest); }, 50);
      }),
    ];
    return () => {
      disposed = true;
      clearTimeout(timer);
      listeners.forEach(p => { void p.then(off => off()); });
    };
  }, [fish, loader, run]);
  // Keep the old run owner through stop so the loader can read the final
  // committed cast, including its delayed recovery read.
  useEffect(() => {
    if (!fish) return;
    return () => {
      loader.invalidate();
      setState(undefined);
      setTelemetry(null);
    };
  }, [fish, loader]);
  useEffect(() => {
    if (fish) loader.start(active, run);
    setTelemetry(null);
  }, [fish, loader, active, run]);

  const vm = useMemo(() => fish ? buildFishingOverlayViewModelForScope(
    run && state?.owner !== run ? null : state?.response ?? null, today ? 'today' : 'session', new Date(), run ?? state?.owner,
  ) : null, [fish, run, state, today, i18n.language]);
  const analysis = useMemo(() => fish ? analysisPanel(run && state?.owner !== run ? null : state?.response ?? null, selection) : null,
    [fish, state, run, selection]);
  const tabs = useMemo(() => {
    if (!vm) return [];
    const species = vm.species.slice(0, 512).map(item =>
      [localizedCreatureName(item.name, uiLanguage()) || item.name, '× ' + item.count,
        item.estimatedRevenue == null ? '' : '≈' + item.estimatedRevenue.toLocaleString(uiLanguage())].filter(Boolean).join('   ·   '));
    const hourly = vm.hourlySlots.map(slot =>
      [slot.rangeLabel, slot.catches + t('fishingIsland.countUnit'),
        (slot.cph > 0 ? slot.cph.toFixed(1) : '—') + t('fishingIsland.perHour')].join('   ·   '));
    return [
      { title: t(today ? 'fishingIsland.speciesToday' : 'fishingIsland.speciesSession'),
        rows: species.length ? species : [t(today ? 'fishingIsland.emptyToday' : 'fishingIsland.emptySession')] },
      { title: t('fishingIsland.trendTitle'), rows: hourly.length ? hourly : [t('fishingIsland.trendEmpty')] },
    ];
  }, [vm, today, t]);
  return useMemo(() => {
    if (!enabled || fallback) return null;
    const resolved = ['light', 'dark', 'aurora'].includes(theme) ? theme :
      appTheme === 'light' || (appTheme !== 'dark' && window.matchMedia?.('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
    const base = { more: t('common.more'), width: 484, height: 115, theme: resolved, opacity: 0.94, today: false,
      locked: false, show_dot: false, danger: false, version: '', delta: '', progress: 0, detail: '',
      labels: ['', '', '', ''], values: ['', '', '', ''] };
    if (harvest) {
      const title = t(`stats.harvest.kinds.${harvest.scene}.shortLabel`);
      const latest = harvest.caught ? localizedCreatureName(harvest.name, uiLanguage()) : t('harvestIsland.attempt');
      return { ...base, scene: harvest.scene, session: title + ' · ' + latest,
        status: harvest.caught ? t('stats.harvest.common.newCount', { n: harvest.discoveries }) : '',
        accent: harvest.scene === 'shore' ? 0x38bdf8 : 0x10b981,
        tabs: [{ title: t('harvestIsland.session'), rows: harvest.caught
          ? harvest.top.map(([name, count], index) =>
              (index + 1) + '.   ' + (localizedCreatureName(name, uiLanguage()) || name) + '   × ' + count)
          : [t('harvestIsland.attempt')] }],
        metrics: harvest.caught ? [
          [t('harvestIsland.session'), String(harvest.catches)], [t('harvestIsland.species'), String(harvest.species)],
          [t('stats.harvest.rarity.purple'), String(harvest.purple)], [t('stats.harvest.rarity.gold'), String(harvest.gold)],
          [t('stats.harvest.rarity.radiant'), String(harvest.radiant)],
        ] : [] };
    }
    if (!vm) return null;
    const live = buildIslandLiveActivity(telemetry, vm, active, false);
    const s = vm.activeSession;
    const delta = s?.deltaVsAvgPct;
    const num = (n: number) => n.toLocaleString(uiLanguage());
    return { ...base, tabs, today, analysis,
      trend: vm.hourlySlots.slice(-10).map(s => [s.hour, s.cph, s.estimatedCph, s.catches, s.failures]),
      scene: 'fish', danger: live.danger,
      session: today ? `今日累计 · ${vm.sessionsCount}场` : s ? `${s.modeLabel} · ${s.startedAtLabel} · ${s.durationLabel}` : '本次自动化待开始',
      version: s?.appVersion ? formatAppVersionTag(s.appVersion) : '',
      delta: delta == null ? '' : `较均${delta > 0 ? '+' : ''}${delta.toFixed(1)}%`,
      labels: [t('fishingIsland.caughtLabel'), t('fishingIsland.actualEfficiency'),
        t('fishingIsland.estimatedEfficiency'), t('fishingIsland.estimatedIncome')],
      values: [num(vm.totalCatches) + t('fishingIsland.countUnit'),
        ...[today ? vm.prevHour?.cph ?? vm.primaryModeCph : vm.primaryModeCph, vm.curHour?.cph ?? vm.primaryModeCph].map(n => (n > 0 ? n.toFixed(1) : '—') + t('fishingIsland.perHour')),
        vm.hasAnyPricedFish ? '≈' + num(vm.estimatedRevenue) : '—'],
      status: live.badge, detail: [live.detail, live.meta].filter(Boolean).join('  '),
      progress: live.progressPct / 100, accent: parseInt(live.accentHex.slice(1), 16) };
  }, [enabled, fallback, theme, appTheme, harvest, vm, active, telemetry, today, tabs, analysis, t]);
}
