import { describe, expect, it } from 'vitest';

import { buildIslandLiveActivity } from '@/utils/fishingIslandTelemetry';
import {
  buildFishingOverlayViewModel,
  splitRadiantOverlaySpecies,
} from '@/utils/fishingOverlayStats';
import { defaultFishingOverlaySettings } from '@/types/config';
import type { FishingStatsResponse } from '@/components/FishingReportPanel';

function makeEmptyVm() {
  return buildFishingOverlayViewModel(null, new Date('2026-12-16T10:30:00+08:00'));
}

describe('buildIslandLiveActivity', () => {
  it('prioritizes red-line danger state during reeling', () => {
    const view = buildIslandLiveActivity(
      {
        running: true,
        phase: 'reeling',
        mode: 'coastal',
        fishing: {
          cast_no: 18,
          catches: 15,
          reel: {
            line_state: 'red_danger',
            lmb_down: false,
            red_pauses: 2,
            line_locked: true,
            hdr_guard: true,
            elapsed_s: 6,
            timeout_s: 20,
          },
        },
      },
      makeEmptyVm(),
      true,
      false,
    );

    expect(view.kind).toBe('reel_danger');
    expect(view.danger).toBe(true);
    expect(view.badge).toBe('红线预警');
    expect(view.detail).toContain('红线:2');
    expect(view.detail).toContain('松手泄压');
    expect(view.progressPct).toBe(30);
  });

  it('shows aiming fish shadow coordinates and gold tag', () => {
    const view = buildIslandLiveActivity(
      {
        running: true,
        phase: 'aiming',
        mode: 'inland_lake',
        fishing: {
          cast_no: 7,
          fish_shadow: {
            state: 'aiming',
            x: 840,
            y: 512,
            dist_px: 112,
            is_gold: true,
            reticle_state: 'ready',
          },
        },
      },
      makeEmptyVm(),
      true,
      false,
    );

    expect(view.kind).toBe('aiming');
    expect(view.badge).toBe('闭环瞄准');
    expect(view.detail).toContain('金影');
    expect(view.detail).toContain('(840,512)');
  });

  it('shows patrol ocean side and sprinting info', () => {
    const view = buildIslandLiveActivity(
      {
        running: true,
        phase: 'patrol',
        mode: 'coastal',
        fishing: {
          patrol: {
            ocean_side: 'right',
            sprinting: true,
            ocean_ratio: 0.72,
            stall_ticks: 0,
          },
        },
      },
      makeEmptyVm(),
      true,
      false,
    );

    expect(view.kind).toBe('patrol');
    expect(view.badge).toBe('沿岸巡逻');
    expect(view.detail).toContain('右海疾跑');
    expect(view.detail).toContain('海面 72%');
  });

  it('computes hourly failures and estimatedCph in fishing overlay view model', () => {
    const res: FishingStatsResponse = {
      selected_key: 'acc',
      accounts: [],
      stats: {
        days: {
          '2026-12-16': {
            summary: {
              sessions: 1,
              completed: 1,
              casts: 45,
              catches: 40,
              gold_catches: 4,
              purple_catches: 10,
              gold_rarity_catches: 4,
              radiant_catches: 1,
              new_catches: 0,
              unidentified_catches: 0,
              eats: 0,
              escaped: 3,
              timeouts: 2,
              duration_secs: 3600,
              by_mode: {},
            },
            fish: { 彩虹仙女龙鱼: 4 },
            hourly: {
              '10': { catches: 20, active_secs: 1800 },
              '11': { catches: 20, active_secs: 1800 },
            },
            sessions: [
              {
                id: 's1',
                session_id: 's1',
                mode: 'coastal',
                started_at: '2026-12-16T10:00:00+08:00',
                ended_at: '2026-12-16T11:30:00+08:00',
                duration_secs: 3600,
                status: 'completed',
                casts: 45,
                catches: 40,
                gold_catches: 4,
                new_catches: 0,
                unidentified_catches: 0,
                eats: 0,
                escaped: 3,
                timeouts: 2,
                hourly: {
                  '10': { catches: 20, active_secs: 1800 },
                  '11': { catches: 20, active_secs: 1800 },
                },
              },
            ],
          },
        },
      },
    };

    const vm = buildFishingOverlayViewModel(res, new Date('2026-12-16T11:30:00+08:00'));
    expect(vm.hourlySlots).toHaveLength(2);
    expect(vm.hourlySlots[0].failures + vm.hourlySlots[1].failures).toBe(5);
    expect(vm.hourlySlots[0].estimatedCph).toBeGreaterThan(0);
  });

  it('splits radiant catches into standalone rows without merging with regular fish', () => {
    const rows = splitRadiantOverlaySpecies([
      {
        name: '太阳鱼',
        count: 11,
        rarity: 'normal',
        radiantCount: 1,
        estimatedRevenue: 110,
        hasPrice: false,
      },
      {
        name: '彩虹仙女龙鱼',
        count: 2,
        rarity: 'gold',
        radiantCount: 2,
        estimatedRevenue: 330,
        hasPrice: true,
      },
      {
        name: '香鱼',
        count: 5,
        rarity: 'normal',
        radiantCount: 0,
        estimatedRevenue: 64,
        hasPrice: true,
      },
    ]);

    const radiantSunfish = rows.find((r) => r.name === '太阳鱼' && r.isRadiant);
    const regularSunfish = rows.find((r) => r.name === '太阳鱼' && !r.isRadiant);
    expect(radiantSunfish?.count).toBe(1);
    expect(radiantSunfish?.estimatedRevenue).toBe(10);
    expect(regularSunfish?.count).toBe(10);
    expect(regularSunfish?.estimatedRevenue).toBe(100);

    // 纯焕彩鱼不生成数量为 0 的普通行
    const dragonRows = rows.filter((r) => r.name === '彩虹仙女龙鱼');
    expect(dragonRows).toHaveLength(1);
    expect(dragonRows[0].isRadiant).toBe(true);
    expect(dragonRows[0].count).toBe(2);

    // 焕彩行整体排在普通行之前
    expect(rows[0].isRadiant).toBe(true);
    expect(rows[1].isRadiant).toBe(true);
    expect(rows[2].isRadiant).toBe(false);
  });

  it('uses dynamic-island, top-center and non-collapsing pill defaults for dynamic island settings', () => {
    expect(defaultFishingOverlaySettings.uiMode).toBe('dynamic-island');
    expect(defaultFishingOverlaySettings.position).toBe('top-center');
    expect(defaultFishingOverlaySettings.islandCollapseMode).toBe('never');
    expect(defaultFishingOverlaySettings.islandAutoExpandOnFishing).toBe(false);
  });
});
