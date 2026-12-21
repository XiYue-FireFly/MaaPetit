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
  const result = analysisPanel(data(4), { ...s, b: 2 });
  expect(result?.pair).toEqual(expect.arrayContaining([8, 10].map((catches, i) => ({
    catches, casts: i ? 20 : 10, failures: 0, durationSecs: 300, estimatedRevenue: 0, cph: catches * 12,
  }))));
  expect(result?.pair).toHaveLength(2);
  expect(analysisPanel(data(1), s)?.rows).toEqual(['需至少两场记录才能对比']);
  expect(analysisPanel(data(4), { ...s, mode: 1 })?.rows).toEqual(['暂无可对比场次']);
  expect(analysisPanel(data(4), { ...s, tab: 2 })?.versions).toMatchObject([
    { title: 'v0.3.1', count: 2, validCatches: 20, validSeconds: 600 },
    { title: 'v0.3.0', count: 2, validCatches: 16, validSeconds: 600 },
  ]);
  expect(analysisPanel(null, initialAnalysis)).toBeNull();
});

it('never recommends a lone sample and respects the selected goal', () => {
  const s = { ...initialAnalysis, tab: 3 };
  const partial = analysisPanel(data(3), s)?.strategy;
  expect(partial?.candidates.filter(r => r.count >= partial.minimum.sessions)).toHaveLength(1);
  const speed = analysisPanel(data(4), s)?.strategy;
  expect(speed?.candidates[0].name).toContain('分段环塘内岸');
  const rate = analysisPanel(data(4), { ...s, goal: 1 })?.strategy;
  expect(rate?.candidates[0].name).not.toContain('分段环塘内岸');
  expect(rate?.rate).toBe(true);
});

it('keeps the latest session as A and exposes eight recent bars and the best other session', () => {
  const s = { ...initialAnalysis, tab: 1 };
  const view = analysisPanel(data(10), s)?.history;
  expect(view?.recent).toHaveLength(8);
  expect(view?.recent.at(-1)?.key).toBe(0);
  expect(view?.recent.at(-2)?.selected).toBe(true);
  expect(view?.count).toBe(10);
  expect(view?.average).toBe(115.2);
  const key = view!.recent[0].key;
  expect(analysisPanel(data(10), { ...s, b: key })?.history?.recent[0].selected).toBe(true);
});

it('distinguishes simultaneous sessions when picking B', () => {
  const input = data(10);
  const sessions = input.stats!.days!['2026-01-01'].sessions!;
  sessions.forEach((row, i) => {
    row.started_at = '2026-01-01T09:00:00Z';
    row.id = String(i);
  });
  const s = { ...initialAnalysis, tab: 1 };
  const recent = analysisPanel(input, s)!.history!.recent;
  expect(new Set(recent.map(row => row.key)).size).toBe(8);
  const picked = analysisPanel(input, { ...s, b: recent[0].key })!;
  expect(picked.history!.recent[0].selected).toBe(true);
});
