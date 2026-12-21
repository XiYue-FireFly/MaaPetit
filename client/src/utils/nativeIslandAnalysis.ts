import { computeWeightedAverageCph, groupFishingVersions, extractComparableSessions, formatAppVersionTag } from './fishingComparison';
import { strategyGroups, minimum, strategyScopes } from './fishingStrategy';
import type { FishingStatsResponse } from './fishingStats';

const modes = ['all', 'coastal', 'bazaar_bridge', 'inland_lake', 'spot', 'assist'] as const;
const labels = ['全部', '海岸', '街市', '鱼塘', '定点', '常驻'];
export const initialAnalysis = { tab: 0, mode: 0, b: 0, scope: 0, goal: 0, view: 0, today: false };
// Keep the original calculators and sample eligibility. Only send display data.
export function analysisPanel(stats: FishingStatsResponse | null, s: typeof initialAnalysis) {
  const tab = s.tab;
  if (!tab) return null;
  if (tab === 3) {
    const scopes = [...strategyScopes(stats)];
    if (!scopes.length) return { tab, filters: [], rows: ['还没有可分析的策略记录', '在鱼塘或海岸完成至少 30 秒的抛竿钓鱼后查看。'] };
    const [name, scope] = scopes[s.scope % scopes.length];
    const goal = s.goal ? 'rate' : 'speed';
    const result = strategyGroups(scope, goal);
    const { overall, route, cast, pair, version, session } = result;
    const views = scope.pond ? ['总览', '寻路', '抛竿', '搭配'] : ['总览', '抛竿'];
    const view = views[s.view % views.length];
    const value = (n: number) => n.toFixed(1) + (s.goal ? '%' : ' 条/时');
    const summary = [['单场', session], ['版本', version[0]], ['寻路', route[0]], ['抛竿', cast[0]], ['搭配', scope.pond && pair[0]]] as const;
    const rows = view === '总览'
      ? summary.flatMap(([tag, r]) => r ? [[tag, r.name, r.count + '场', value(r[goal])]] : [])
      : (view === '寻路' ? route : view === '抛竿' ? cast : pair).map(r =>
          [r.ready ? '达标' : '样本少', r.name, r.count + '场 · ' + r.attempts + '竿', value(r[goal])]);
    return { tab, filters: [name], rows: [],
      strategy: {
        scopes: scopes.map(([label]) => label), scope: s.scope % scopes.length, views, view: s.view % views.length, rows,
        minimum, pond: scope.pond, rate: goal === 'rate', count: overall.count, average: overall[goal],
        candidates: pair.map(r => ({ name: r.name, count: r.count, attempts: r.attempts,
          seconds: r.seconds, score: r[goal] })),
      },
    };
  }
  const sessions = extractComparableSessions(stats, { modeFilter: modes[s.mode] });
  const filters = [labels[s.mode]];
  if (tab === 2 && !sessions.length) return { tab, filters, rows: ['暂无可对比场次'] };
  if (tab === 2) {
    const versions = groupFishingVersions(sessions).map(v => ({
      title: v.appVersion ? formatAppVersionTag(v.appVersion) : '历史未标记版本',
      count: v.sessionCount, catches: v.totalCatches, casts: v.totalCasts, failures: v.totalFailures,
      seconds: v.totalDurationSecs, validCatches: v.validCphCatches, validSeconds: v.validCphSecs,
      revenue: v.validRevTotal, revenueSeconds: v.validRevSecs,
    }));
    return { tab, filters, mode: s.mode, versions, rows: [] };
  }
  const count = sessions.length;
  const a = sessions[0];
  // Use a local numeric handle, never pass the account or raw session ID to the renderer.
  // Sessions are newest first. Resolve duplicate or missing timestamps from the oldest end.
  const keys = new Array<number>(count);
  const used = new Set<number>();
  for (let i = count - 1; i > 0; i--) {
    let value = sessions[i].startedMs > 0 ? sessions[i].startedMs : count - i;
    while (used.has(value)) value++;
    keys[i] = value;
    used.add(value);
  }
  let best = 1;
  let selected = 1;
  for (let i = 1; i < count; i++) {
    if (sessions[i].cph > sessions[best].cph) best = i;
    if (keys[i] === s.b) selected = i;
  }
  const b = sessions[selected];
  const history = {
    count, mode: s.mode, average: computeWeightedAverageCph(sessions),
    best: b && selected !== best ? keys[best] : 0,
    recent: sessions.slice(0, 8).map((item, i) => ({
      key: i ? keys[i] : 0, time: item.timeShort, cph: item.cph, selected: i === selected,
    })).reverse(),
    names: b ? [a, b].map(item => [item.compactLabel, item.appVersion ? formatAppVersionTag(item.appVersion) : '']) : [],
  };
  if (!b) return { tab, filters, history, rows: [count ? '需至少两场记录才能对比' : '暂无可对比场次'] };
  return { tab, filters, history, rows: [],
    pair: [a, b].map(({ catches, casts, failures, durationSecs, estimatedRevenue, cph }) =>
      ({ catches, casts, failures, durationSecs, estimatedRevenue, cph })) };
}
