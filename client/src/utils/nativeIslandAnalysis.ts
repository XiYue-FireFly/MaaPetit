import { computeWeightedAverageCph, buildVersionComparison, extractComparableSessions, formatAppVersionTag } from './fishingComparison';
import { compareStrategies, minimum, strategyScopes } from './fishingStrategy';
import type { FishingStatsResponse } from './fishingStats';

const modes = ['all', 'coastal', 'bazaar_bridge', 'inland_lake', 'spot', 'assist'] as const;
const labels = ['全部', '海岸', '街市', '鱼塘', '定点', '常驻'];
const signed = (n: number | null) => n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%';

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
    const result = compareStrategies(scope, goal);
    const { winner, overall, route, cast, pair, version, session } = result;
    const views = scope.pond ? ['总览', '寻路', '抛竿', '搭配'] : ['总览', '抛竿'];
    const view = views[s.view % views.length];
    const value = (n: number) => n.toFixed(1) + (s.goal ? '%' : ' 条/时');
    const summary = [['单场', session], ['版本', version[0]], ['寻路', route[0]], ['抛竿', cast[0]], ['搭配', scope.pond && pair[0]]] as const;
    const rows = view === '总览'
      ? summary.flatMap(([tag, r]) => r ? [tag + '   ·   ' + r.name + '   ' + value(r[goal])] : [])
      : (view === '寻路' ? route : view === '抛竿' ? cast : pair).map(r =>
          r.name + '   ·   ' + value(r[goal]) + '   ·   ' + r.count + ' 场 / ' + r.attempts + ' 竿' + (r.ready ? '' : '   样本不足'));
    return { tab, filters: [name, s.goal ? '上鱼率优先' : '效率优先', view], rows: [
      winner ? '推荐   ' + winner.name + '   ·   ' + value(winner[goal]) : '暂无明确推荐   ·   需两组达标且成绩不同',
      '历史 ' + overall.count + ' 场   ·   均值 ' + value(overall[goal]) + '   ·   门槛 ' + minimum.sessions + ' 场 / ' + minimum.casts + ' 竿 / ' + minimum.seconds / 60 + ' 分',
      ...rows] };
  }
  const sessions = extractComparableSessions(stats, { modeFilter: modes[s.mode] });
  const filters = [labels[s.mode]];
  if (tab === 2 && !sessions.length) return { tab, filters, rows: ['暂无可对比场次'] };
  if (tab === 2) {
    const versions = buildVersionComparison(sessions);
    return { tab, filters, rows: versions.flatMap(v => [
      formatAppVersionTag(v.appVersion) + '   ·   ' + v.sessionCount + ' 场   ·   ' + v.avgCph.toFixed(1) + ' 条/时   ·   较前版 ' + signed(v.deltaCphPctVsPrev),
      '上鱼率 ' + v.catchRatePct.toFixed(1) + '%   ·   失败率 ' + v.failRatePct.toFixed(1) + '%   ·   收益 ' + Math.round(v.avgRevenuePerHour) + '/时',
    ]) };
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
