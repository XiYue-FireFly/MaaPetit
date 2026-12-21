import { buildSessionPairComparison, buildVersionComparison, extractComparableSessions, formatAppVersionTag } from './fishingComparison';
import { compareStrategies, minimum, strategyScopes } from './fishingStrategy';
import type { FishingStatsResponse } from './fishingStats';

const modes = ['all', 'coastal', 'bazaar_bridge', 'inland_lake', 'spot', 'assist'] as const;
const labels = ['全部', '海岸', '街市', '鱼塘', '定点', '常驻'];
const metrics = { cph: '效率 /时', catchRatePct: '上鱼率 %', failRatePct: '失败率 %',
  revenuePerHour: '收益 /时', catches: '渔获', durationMins: '时长 /分' };
const signed = (n: number | null) => n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%';

export const initialAnalysis = { tab: 0, mode: 0, a: 0, b: 1, scope: 0, goal: 0, view: 0 };
export function changeAnalysis(s: typeof initialAnalysis, action: number) {
  if (action >= 0 && action <= 3) return { ...s, tab: action };
  if (s.tab === 3) {
    if (action === 4) return { ...s, scope: s.scope + 1, view: 0 };
    if (action === 5) return { ...s, goal: 1 - s.goal };
    if (action === 6) return { ...s, view: s.view + 1 };
  } else {
    if (action === 4) return { ...s, mode: (s.mode + 1) % modes.length, a: 0, b: 1 };
    if (action === 5) return { ...s, a: s.a + 1 };
    if (action === 6) return { ...s, b: s.b + 1 };
  }
  return s;
}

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
  if (!sessions.length) return { tab, filters, rows: ['暂无可对比场次'] };
  if (tab === 2) {
    const versions = buildVersionComparison(sessions);
    return { tab, filters, rows: versions.flatMap(v => [
      formatAppVersionTag(v.appVersion) + '   ·   ' + v.sessionCount + ' 场   ·   ' + v.avgCph.toFixed(1) + ' 条/时   ·   较前版 ' + signed(v.deltaCphPctVsPrev),
      '上鱼率 ' + v.catchRatePct.toFixed(1) + '%   ·   失败率 ' + v.failRatePct.toFixed(1) + '%   ·   收益 ' + Math.round(v.avgRevenuePerHour) + '/时',
    ]) };
  }
  const count = sessions.length;
  if (count < 2) return { tab, filters, rows: ['需至少两场记录才能对比'] };
  const a = sessions[s.a % count];
  const b = sessions[(s.b % count === s.a % count ? s.b + 1 : s.b) % count];
  const pair = buildSessionPairComparison(a, b);
  return { tab, filters: [...filters, 'A  ' + a.compactLabel, 'B  ' + b.compactLabel],
    rows: pair.metrics.map(m => [metrics[m.key], m.valueA.toFixed(1), m.valueB.toFixed(1),
      m.key.endsWith('Pct') ? m.delta.toFixed(1) + ' pt' : signed(m.deltaPct)].join('   ·   ')),
    bars: pair.metrics.map(m => [m.barPctA, m.barPctB]) };
}
