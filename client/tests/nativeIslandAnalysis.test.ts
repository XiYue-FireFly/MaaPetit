import { expect, it } from 'vitest';
import { analysisPanel, initialAnalysis } from '@/utils/nativeIslandAnalysis';
import type { FishingStatsResponse } from '@/utils/fishingStats';

function data(n: number) {
  const sessions = Array.from({length: n}, (_, i) => ({
    mode: 'inland_lake', status: 'completed', duration_secs: 300, casts: i < 2 ? 10 : 20,
    catches: i < 2 ? 8 : 10, app_version: i < 2 ? '0.3.0' : '0.3.1',
    meta: { target_quality: 'all', patrol_strategy: i < 2 ? 'white_line' : 'inner_bank',
      cast_strategy: i < 2 ? 'flick_cast' : 'adaptive_flick' },
  }));
  return { stats: { days: { '2026-01-01': { sessions } } } } as FishingStatsResponse;
}

it('sends only two numeric session samples and switches comparison modes', () => {
  const s = { ...initialAnalysis, tab: 1 };
  const result = analysisPanel(data(4), { ...s, a: 0, b: 2 });
  expect(result?.pair).toEqual(expect.arrayContaining([8, 10].map((catches, i) => ({
    catches, casts: i ? 20 : 10, failures: 0, durationSecs: 300, estimatedRevenue: 0, cph: catches * 12,
  }))));
  expect(result?.pair).toHaveLength(2);
  expect(analysisPanel(data(1), s)?.rows).toEqual(['需至少两场记录才能对比']);
  expect(analysisPanel(data(4), { ...s, mode: 1 })?.rows).toEqual(['暂无可对比场次']);
  expect(analysisPanel(data(4), { ...s, tab: 2 })?.rows).toHaveLength(4);
  expect(analysisPanel(null, initialAnalysis)).toBeNull();
});

it('never recommends a lone sample and respects the selected goal', () => {
  const s = { ...initialAnalysis, tab: 3 };
  expect(analysisPanel(data(3), s)?.rows[0]).toContain('暂无明确推荐');
  expect(analysisPanel(data(4), s)?.rows[0]).toContain('分段环塘内岸');
  expect(analysisPanel(data(4), { ...s, goal: 1 })?.rows[0]).not.toContain('分段环塘内岸');
});
