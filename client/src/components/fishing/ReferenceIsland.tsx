// Loaded only by the legacy reference renderer and non-Windows builds.
import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import type { FishingStatsResponse } from '@/components/FishingReportPanel';
import type { OverlayBackendConfig } from '@/components/FishingOverlayApp';
import { useFishingSurface } from '@/hooks/useFishingSurface';
import { useIslandTrace } from '@/utils/islandTrace';
import { resolveIslandPanels } from '@/utils/harvestIsland';
import { buildFishingOverlayViewModelForScope, type FishingOverlayDataScope } from '@/utils/fishingOverlayStats';
import { FishingDynamicIsland, type IslandVisualState, type IslandDrawerTab } from './FishingDynamicIsland';

interface Props {
  windowConfig: OverlayBackendConfig;
  stats: FishingStatsResponse | null;
  sessionRun?: string;
  nowTick: number;
  toggleClickThroughLock: () => void;
}

export default function ReferenceIsland({ windowConfig, stats, sessionRun, nowTick, toggleClickThroughLock }: Props) {
  const { i18n } = useTranslation();
  const { harvest, fishing: config } = resolveIslandPanels(windowConfig);
  const [islandVisualState, setIslandVisualState] = useState<IslandVisualState>('pill');
  const [islandScope, setIslandScope] = useState<FishingOverlayDataScope>('session');
  const [islandDrawerTab, setIslandDrawerTab] = useState<IslandDrawerTab>('realtime');
  const islandVm = useMemo(
    () => buildFishingOverlayViewModelForScope(stats, islandScope, new Date(nowTick), sessionRun),
    [stats, islandScope, nowTick, i18n.language, sessionRun],
  );

  const shown = harvest ? (harvest.caught ? harvest : null) : islandVm.activeSession;
  useIslandTrace('island', windowConfig.visible ? (harvest?.scene ?? 'fish') : undefined,
    shown?.sessionId, shown?.revision);

  // The isolated replay host reads this only between measurement intervals.
  useLayoutEffect(() => {
    const probe = (globalThis as { __MAAPETIT_REPLAY__?: object }).__MAAPETIT_REPLAY__;
    if (probe) Object.assign(probe, {
      visible: windowConfig.visible, active: config.fishingActive,
      revision: shown?.revision ?? 0, seq: windowConfig.configSeq,
    });
  }, [windowConfig.visible, config.fishingActive, windowConfig.configSeq, shown?.revision]);

  const { rootRef, headerRef, fitTransformStyle, startOverlayDrag } = useFishingSurface(
    `island:${harvest?.scene ?? 'fish'}:${harvest?.caught ? harvest.top.length : -1}:${islandVisualState}:${islandScope}:${islandDrawerTab}:${islandVm.speciesCount}:${islandVm.hourlySlots.length}`,
    106,
  );
  const handleIslandFocusGame = useCallback(() => {
    window.setTimeout(() => {
      void invoke('fishing_overlay_focus_game').catch(() => {});
    }, 30);
  }, []);

  return (
    <FishingDynamicIsland
      key={harvest?.scene ?? 'fish'}
      harvest={harvest}
      rootRef={rootRef}
      headerRef={headerRef}
      fitTransformStyle={fitTransformStyle}
      vm={islandVm}
      stats={stats}
      dataScope={islandScope}
      onDataScopeChange={setIslandScope}
      visible={windowConfig.visible}
      hasStats={!harvest && stats !== null}
      position={config.position}
      opacity={config.opacity}
      fishingActive={config.fishingActive}
      preview={Boolean(config.preview)}
      clickThroughLocked={config.clickThroughLocked}
      islandTheme={config.islandTheme ?? 'dark'}
      appTheme={config.appTheme}
      collapseMode={config.islandCollapseMode ?? 'pinned-header'}
      autoCollapseSec={config.islandAutoCollapseSec ?? 15}
      autoExpandOnFishing={config.islandAutoExpandOnFishing === true}
      rareCatchToast={config.islandRareCatchToast !== false}
      onToggleLock={toggleClickThroughLock}
      onStartDrag={startOverlayDrag}
      onFocusGame={handleIslandFocusGame}
      onVisualStateChange={setIslandVisualState}
      onDrawerTabChange={setIslandDrawerTab}
    />
  );
}
