import {
  calcCatchesPerHour,
  type FishingDayDoc,
  type FishingHourlyBucket,
  type FishingMode,
  type FishingSessionEntry,
  type FishingStatsResponse,
} from '@/components/FishingReportPanel';
import {
  countFishMapByRarity,
  getFishRarity,
  normalizeFishLookupName,
  raritySortRank,
  type FishRarity,
} from '@/utils/fishRarity';
import {
  estimateFishingProfit,
  normalizeStarWeights,
  type FishingProfitEstimate,
  type FishingProfitSettings,
  type StarWeights,
} from '@/utils/fishingProfit';
import { calculateCatchRatePct } from '@/utils/fishingStats';
import { creatureById, findFishCreatureId } from '@/utils/handbookCreatures';

export type FishingTimeScope = 'session' | 'today' | 'week' | 'month' | 'history';
export type FishingChartMetric = 'catches' | 'rare' | 'duration' | 'rate';
export type FishingChartStyle = 'bar' | 'line';
export type FishingDonutMode = 'quality' | 'star';

export const GAME_DAY_HOUR_ORDER = [
  '06', '07', '08', '09', '10', '11', '12', '13',
  '14', '15', '16', '17', '18', '19', '20', '21',
  '22', '23', '00', '01', '02', '03', '04', '05',
] as const;

export interface FishRankingItem {
  name: string;
  canonicalName: string;
  creatureId: string | undefined;
  count: number;
  radiantCount: number;
  rarity: FishRarity;
  sharePct: number;
}

export interface FishingPeriodDelta {
  hasBaseline: boolean;
  catchesDiff: number;
  catchesDeltaPct: number | null;
  cphDiff: number;
  durationDiffSecs: number;
  baselineCatches: number;
  baselineCph: number;
}

export interface FishingScopeSnapshot {
  scope: FishingTimeScope;
  catches: number;
  casts: number;
  catchRate: number;
  durationSecs: number;
  cph: number;
  sessions: number;
  activeDays: number;
  goldQuality: number;
  purpleQuality: number;
  normalQuality: number;
  radiant: number;
  goldEdge: number;
  newCatches: number;
  unidentified: number;
  eats: number;
  escaped: number;
  timeouts: number;
  filteredFishTotal: number;
  fish: Record<string, number>;
  radiantFish: Record<string, number>;
  hourly: Record<string, FishingHourlyBucket>;
  ranking: FishRankingItem[];
  topSpecies: FishRankingItem | null;
  profit: FishingProfitEstimate;
  comparison: FishingPeriodDelta;
  dayKeys: string[];
  latestSession: FishingSessionEntry | null;
  latestSessionDay: string | null;
}

export interface HourlyChartPoint {
  hour: string;
  nextHour: string;
  label: string;
  catches: number;
  activeSecs: number;
  cph: number;
}

export interface TrendChartPoint {
  key: string;
  label: string;
  shortLabel: string;
  value: number;
  catches: number;
  rare: number;
  gold: number;
  purple: number;
  durationMins: number;
  cph: number;
}

export interface DonutSegment {
  id: string;
  count: number;
  pct: number;
  color: string;
  softColor: string;
}

/** Resolve an OCR-recorded fish name to its canonical Wiki icon key. */
export function resolveFishIconName(rawName: string): string {
  const creatureId = findFishCreatureId(rawName);
  if (creatureId) {
    const zhName = creatureById.get(creatureId)?.names['zh-CN'];
    if (zhName) return zhName;
  }
  return normalizeFishLookupName(rawName) || rawName.trim();
}

/** Parse YYYY-MM-DD into a UTC Date, returning null if invalid. */
function parseDayKeyUtc(dayKey: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

function formatDayKeyUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftDayKey(dayKey: string, deltaDays: number): string {
  const base = parseDayKeyUtc(dayKey);
  if (!base) return dayKey;
  base.setUTCDate(base.getUTCDate() + deltaDays);
  return formatDayKeyUtc(base);
}

/** Build an ascending list of `count` game-day keys ending on `endDayKey` (inclusive). */
export function buildRecentDayKeys(endDayKey: string, count: number): string[] {
  const safeCount = Math.max(1, Math.floor(count));
  const base = parseDayKeyUtc(endDayKey);
  if (!base) return [endDayKey];
  const result: string[] = [];
  for (let offset = safeCount - 1; offset >= 0; offset -= 1) {
    const d = new Date(base.getTime());
    d.setUTCDate(d.getUTCDate() - offset);
    result.push(formatDayKeyUtc(d));
  }
  return result;
}

export function buildMonthDayKeys(monthKey: string): string[] {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return [];
  const total = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: total }, (_, idx) => `${monthKey}-${String(idx + 1).padStart(2, '0')}`);
}

export function shiftMonthKey(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, (m || 1) - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

function extractHourFromIso(iso?: string | null): string | null {
  if (!iso) return null;
  const match = /T(\d{2}):/.exec(iso);
  if (match) {
    const h = Number(match[1]);
    if (h >= 0 && h <= 23) return String(h).padStart(2, '0');
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return String(parsed.getHours()).padStart(2, '0');
}

function mergeHourlyBucket(
  target: Record<string, FishingHourlyBucket>,
  hour: string,
  catches: number,
  activeSecs: number,
) {
  if (catches <= 0 && activeSecs <= 0) return;
  const prev = target[hour];
  if (prev) {
    prev.catches += catches;
    prev.active_secs += activeSecs;
  } else {
    target[hour] = { catches, active_secs: activeSecs };
  }
}

function addSessionHourly(
  target: Record<string, FishingHourlyBucket>,
  session: FishingSessionEntry,
) {
  const recorded = session.hourly;
  if (recorded && Object.keys(recorded).length > 0) {
    for (const [rawHour, bucket] of Object.entries(recorded)) {
      const hNum = Number(rawHour);
      if (!Number.isInteger(hNum) || hNum < 0 || hNum > 23) continue;
      const key = String(hNum).padStart(2, '0');
      mergeHourlyBucket(target, key, bucket.catches ?? 0, bucket.active_secs ?? 0);
    }
    return;
  }
  const fallbackHour = extractHourFromIso(session.started_at);
  if (fallbackHour) {
    mergeHourlyBucket(target, fallbackHour, session.catches ?? 0, session.duration_secs ?? 0);
  }
}

function addDayHourly(
  target: Record<string, FishingHourlyBucket>,
  day: FishingDayDoc,
) {
  const recorded = day.hourly;
  if (recorded && Object.keys(recorded).length > 0) {
    for (const [rawHour, bucket] of Object.entries(recorded)) {
      const hNum = Number(rawHour);
      if (!Number.isInteger(hNum) || hNum < 0 || hNum > 23) continue;
      const key = String(hNum).padStart(2, '0');
      mergeHourlyBucket(target, key, bucket.catches ?? 0, bucket.active_secs ?? 0);
    }
    return;
  }
  for (const session of day.sessions ?? []) {
    addSessionHourly(target, session);
  }
}

/** Find the latest fishing session across all days (preferring a running session if active). */
export function findLatestSession(
  daysMap: Record<string, FishingDayDoc>,
): { session: FishingSessionEntry; day: string } | null {
  let latestRunning: { session: FishingSessionEntry; day: string; ts: number } | null = null;
  let latestAny: { session: FishingSessionEntry; day: string; ts: number } | null = null;

  for (const [day, doc] of Object.entries(daysMap)) {
    for (const session of doc.sessions ?? []) {
      const ts =
        Date.parse(session.updated_at || session.ended_at || session.started_at || '') ||
        Date.parse(`${day}T00:00:00`) ||
        0;
      if (session.status === 'running') {
        if (!latestRunning || ts >= latestRunning.ts) {
          latestRunning = { session, day, ts };
        }
      }
      if (!latestAny || ts >= latestAny.ts) {
        latestAny = { session, day, ts };
      }
    }
  }

  const chosen = latestRunning ?? latestAny;
  return chosen ? { session: chosen.session, day: chosen.day } : null;
}

interface RawAggregate {
  catches: number;
  casts: number;
  durationSecs: number;
  sessions: number;
  activeDays: number;
  goldQuality: number;
  purpleQuality: number;
  radiant: number;
  goldEdge: number;
  newCatches: number;
  unidentified: number;
  eats: number;
  escaped: number;
  timeouts: number;
  filteredFishTotal: number;
  fish: Record<string, number>;
  radiantFish: Record<string, number>;
  hourly: Record<string, FishingHourlyBucket>;
}

function emptyAggregate(): RawAggregate {
  return {
    catches: 0,
    casts: 0,
    durationSecs: 0,
    sessions: 0,
    activeDays: 0,
    goldQuality: 0,
    purpleQuality: 0,
    radiant: 0,
    goldEdge: 0,
    newCatches: 0,
    unidentified: 0,
    eats: 0,
    escaped: 0,
    timeouts: 0,
    filteredFishTotal: 0,
    fish: {},
    radiantFish: {},
    hourly: {},
  };
}

function dayRarityCountsSafe(
  day: FishingDayDoc | undefined,
  knownRarity: Record<string, string>,
): { gold: number; purple: number } {
  if (!day) return { gold: 0, purple: 0 };
  const mergedHint = day.fish_rarity ? { ...knownRarity, ...day.fish_rarity } : knownRarity;
  const fromNames = countFishMapByRarity(day.fish, mergedHint);
  return {
    gold: Math.max(fromNames.gold, day.summary?.gold_rarity_catches ?? 0),
    purple: Math.max(fromNames.purple, day.summary?.purple_catches ?? 0),
  };
}

function aggregateDaysList(
  daysMap: Record<string, FishingDayDoc>,
  dayKeys: readonly string[],
  knownRarity: Record<string, string>,
  fishFilter: string,
): RawAggregate {
  const agg = emptyAggregate();
  for (const dayKey of dayKeys) {
    const doc = daysMap[dayKey];
    if (!doc) continue;
    const s = doc.summary ?? {};
    const rc = dayRarityCountsSafe(doc, knownRarity);
    const daySessions = s.sessions ?? doc.sessions?.length ?? 0;
    const dayCatches = s.catches ?? 0;
    if (daySessions > 0 || dayCatches > 0) agg.activeDays += 1;
    agg.sessions += daySessions;
    agg.casts += s.casts ?? 0;
    agg.catches += dayCatches;
    agg.goldEdge += s.gold_catches ?? 0;
    agg.goldQuality += rc.gold;
    agg.purpleQuality += rc.purple;
    agg.radiant += s.radiant_catches ?? 0;
    agg.newCatches += s.new_catches ?? 0;
    agg.unidentified += s.unidentified_catches ?? 0;
    agg.eats += s.eats ?? 0;
    agg.escaped += s.escaped ?? 0;
    agg.timeouts += s.timeouts ?? 0;
    agg.durationSecs += s.duration_secs ?? 0;
    if (fishFilter !== 'all') {
      agg.filteredFishTotal += doc.fish?.[fishFilter] ?? 0;
    }
    for (const [name, qty] of Object.entries(doc.fish ?? {})) {
      if (qty > 0) agg.fish[name] = (agg.fish[name] ?? 0) + qty;
    }
    for (const [name, qty] of Object.entries(doc.radiant_fish ?? {})) {
      if (qty > 0) agg.radiantFish[name] = (agg.radiantFish[name] ?? 0) + qty;
    }
    addDayHourly(agg.hourly, doc);
  }
  return agg;
}

function aggregateSingleSession(
  session: FishingSessionEntry | null,
  knownRarity: Record<string, string>,
  fishFilter: string,
): RawAggregate {
  const agg = emptyAggregate();
  if (!session) return agg;
  const mergedHint = session.fish_rarity ? { ...knownRarity, ...session.fish_rarity } : knownRarity;
  const rc = countFishMapByRarity(session.fish, mergedHint);
  agg.activeDays = 1;
  agg.sessions = 1;
  agg.casts = session.casts ?? 0;
  agg.catches = session.catches ?? 0;
  agg.goldEdge = session.gold_catches ?? 0;
  agg.goldQuality = Math.max(rc.gold, session.gold_rarity_catches ?? 0);
  agg.purpleQuality = Math.max(rc.purple, session.purple_catches ?? 0);
  agg.radiant = session.radiant_catches ?? 0;
  agg.newCatches = session.new_catches ?? 0;
  agg.unidentified = session.unidentified_catches ?? 0;
  agg.eats = session.eats ?? 0;
  agg.escaped = session.escaped ?? 0;
  agg.timeouts = session.timeouts ?? 0;
  agg.durationSecs = session.duration_secs ?? 0;
  if (fishFilter !== 'all') {
    agg.filteredFishTotal = session.fish?.[fishFilter] ?? 0;
  }
  for (const [name, qty] of Object.entries(session.fish ?? {})) {
    if (qty > 0) agg.fish[name] = qty;
  }
  for (const [name, qty] of Object.entries(session.radiant_fish ?? {})) {
    if (qty > 0) agg.radiantFish[name] = qty;
  }
  addSessionHourly(agg.hourly, session);
  return agg;
}

function buildDelta(
  currentCatches: number,
  currentCph: number,
  currentDurationSecs: number,
  baselineCatches: number,
  baselineCph: number,
  baselineDurationSecs: number,
  hasBaseline: boolean,
): FishingPeriodDelta {
  if (!hasBaseline) {
    return {
      hasBaseline: false,
      catchesDiff: 0,
      catchesDeltaPct: null,
      cphDiff: 0,
      durationDiffSecs: 0,
      baselineCatches: 0,
      baselineCph: 0,
    };
  }
  const catchesDiff = Math.round(currentCatches - baselineCatches);
  const catchesDeltaPct =
    baselineCatches > 0
      ? Math.round(((currentCatches - baselineCatches) / baselineCatches) * 100)
      : null;
  const cphDiff = Math.round((currentCph - baselineCph) * 10) / 10;
  const durationDiffSecs = Math.round(currentDurationSecs - baselineDurationSecs);
  return {
    hasBaseline: true,
    catchesDiff,
    catchesDeltaPct,
    cphDiff,
    durationDiffSecs,
    baselineCatches: Math.round(baselineCatches),
    baselineCph: Math.round(baselineCph * 10) / 10,
  };
}

export function buildFishRanking(
  fishMap: Record<string, number>,
  knownRarity: Record<string, string>,
  radiantFish?: Record<string, number>,
): FishRankingItem[] {
  const entries = Object.entries(fishMap).filter(([, qty]) => qty > 0);
  const total = entries.reduce((sum, [, qty]) => sum + qty, 0);
  return entries
    .map(([name, count]) => ({
      name,
      canonicalName: resolveFishIconName(name),
      creatureId: findFishCreatureId(name),
      count,
      radiantCount: radiantFish?.[name] ?? 0,
      rarity: getFishRarity(name, knownRarity[name]),
      sharePct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      const ra = raritySortRank(a.rarity);
      const rb = raritySortRank(b.rarity);
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
}

export function buildFishingScopeSnapshot(params: {
  scope: FishingTimeScope;
  daysMap: Record<string, FishingDayDoc>;
  totals?: FishingStatsResponse['stats']['totals'];
  todayKey: string;
  monthKey: string;
  knownRarity: Record<string, string>;
  fishFilter: string;
  profitSettings: FishingProfitSettings;
}): FishingScopeSnapshot {
  const { scope, daysMap, totals, todayKey, monthKey, knownRarity, fishFilter, profitSettings } = params;
  const allDayKeys = Object.keys(daysMap).sort();
  const latest = findLatestSession(daysMap);

  let dayKeys: string[] = [];
  let agg: RawAggregate;
  let comparison: FishingPeriodDelta;

  if (scope === 'session') {
    dayKeys = latest ? [latest.day] : [];
    agg = aggregateSingleSession(latest?.session ?? null, knownRarity, fishFilter);
    // Compare latest session against average across other sessions
    const allSessions: FishingSessionEntry[] = [];
    for (const doc of Object.values(daysMap)) {
      for (const s of doc.sessions ?? []) {
        if (!latest || s.id !== latest.session.id) allSessions.push(s);
      }
    }
    if (allSessions.length > 0 && latest) {
      const avgCatches = allSessions.reduce((sum, s) => sum + (s.catches ?? 0), 0) / allSessions.length;
      const totalBaseCatches = allSessions.reduce((sum, s) => sum + (s.catches ?? 0), 0);
      const totalBaseDur = allSessions.reduce((sum, s) => sum + (s.duration_secs ?? 0), 0);
      const avgDur = totalBaseDur / allSessions.length;
      const baseCph = calcCatchesPerHour(totalBaseCatches, totalBaseDur);
      const curCph = calcCatchesPerHour(agg.catches, agg.durationSecs);
      comparison = buildDelta(agg.catches, curCph, agg.durationSecs, avgCatches, baseCph, avgDur, true);
    } else {
      comparison = buildDelta(0, 0, 0, 0, 0, 0, false);
    }
  } else if (scope === 'today') {
    dayKeys = [todayKey];
    agg = aggregateDaysList(daysMap, dayKeys, knownRarity, fishFilter);
    const yesterdayKey = shiftDayKey(todayKey, -1);
    const prevAgg = aggregateDaysList(daysMap, [yesterdayKey], knownRarity, fishFilter);
    const hasBase = prevAgg.catches > 0 || prevAgg.sessions > 0;
    comparison = buildDelta(
      agg.catches,
      calcCatchesPerHour(agg.catches, agg.durationSecs),
      agg.durationSecs,
      prevAgg.catches,
      calcCatchesPerHour(prevAgg.catches, prevAgg.durationSecs),
      prevAgg.durationSecs,
      hasBase,
    );
  } else if (scope === 'week') {
    dayKeys = buildRecentDayKeys(todayKey, 7);
    agg = aggregateDaysList(daysMap, dayKeys, knownRarity, fishFilter);
    const prevEnd = shiftDayKey(todayKey, -7);
    const prevKeys = buildRecentDayKeys(prevEnd, 7);
    const prevAgg = aggregateDaysList(daysMap, prevKeys, knownRarity, fishFilter);
    const hasBase = prevAgg.catches > 0 || prevAgg.sessions > 0;
    comparison = buildDelta(
      agg.catches,
      calcCatchesPerHour(agg.catches, agg.durationSecs),
      agg.durationSecs,
      prevAgg.catches,
      calcCatchesPerHour(prevAgg.catches, prevAgg.durationSecs),
      prevAgg.durationSecs,
      hasBase,
    );
  } else if (scope === 'month') {
    dayKeys = buildMonthDayKeys(monthKey);
    agg = aggregateDaysList(daysMap, dayKeys, knownRarity, fishFilter);
    const prevMonth = shiftMonthKey(monthKey, -1);
    const prevAgg = aggregateDaysList(daysMap, buildMonthDayKeys(prevMonth), knownRarity, fishFilter);
    const hasBase = prevAgg.catches > 0 || prevAgg.sessions > 0;
    comparison = buildDelta(
      agg.catches,
      calcCatchesPerHour(agg.catches, agg.durationSecs),
      agg.durationSecs,
      prevAgg.catches,
      calcCatchesPerHour(prevAgg.catches, prevAgg.durationSecs),
      prevAgg.durationSecs,
      hasBase,
    );
  } else {
    dayKeys = allDayKeys;
    agg = aggregateDaysList(daysMap, allDayKeys, knownRarity, fishFilter);
    // If totals carries more historical rows than `days` (e.g. archived totals), preserve higher totals
    if (totals && totals.total_catches > agg.catches && fishFilter === 'all') {
      agg.catches = totals.total_catches;
      agg.casts = Math.max(agg.casts, totals.total_casts ?? 0);
      agg.durationSecs = Math.max(agg.durationSecs, totals.total_duration_secs ?? 0);
      agg.sessions = Math.max(agg.sessions, totals.total_sessions ?? 0);
      agg.activeDays = Math.max(agg.activeDays, totals.active_days ?? 0);
      agg.radiant = Math.max(agg.radiant, totals.total_radiant_catches ?? 0);
      agg.goldEdge = Math.max(agg.goldEdge, totals.total_gold_catches ?? 0);
      agg.newCatches = Math.max(agg.newCatches, totals.total_new_catches ?? 0);
    }
    comparison = buildDelta(0, 0, 0, 0, 0, 0, false);
  }

  const cph = calcCatchesPerHour(agg.catches, agg.durationSecs);
  const catchRate = calculateCatchRatePct(agg.catches, agg.casts);
  const normalQuality = Math.max(0, agg.catches - agg.goldQuality - agg.purpleQuality);
  const ranking = buildFishRanking(agg.fish, knownRarity, agg.radiantFish);

  const profitFish: Record<string, number> =
    fishFilter === 'all'
      ? agg.fish
      : agg.fish[fishFilter]
        ? { [fishFilter]: agg.fish[fishFilter] }
        : {};
  const profitRadiant: Record<string, number> =
    fishFilter === 'all'
      ? agg.radiantFish
      : agg.radiantFish[fishFilter]
        ? { [fishFilter]: agg.radiantFish[fishFilter] }
        : {};

  const profit = estimateFishingProfit(
    {
      fish: profitFish,
      fishRarity: knownRarity,
      radiantFish: profitRadiant,
      unidentifiedCatches: fishFilter === 'all' ? agg.unidentified : 0,
      durationSecs: fishFilter === 'all' ? agg.durationSecs : 0,
    },
    profitSettings,
  );

  return {
    scope,
    catches: agg.catches,
    casts: agg.casts,
    catchRate,
    durationSecs: agg.durationSecs,
    cph,
    sessions: agg.sessions,
    activeDays: agg.activeDays,
    goldQuality: agg.goldQuality,
    purpleQuality: agg.purpleQuality,
    normalQuality,
    radiant: agg.radiant,
    goldEdge: agg.goldEdge,
    newCatches: agg.newCatches,
    unidentified: agg.unidentified,
    eats: agg.eats,
    escaped: agg.escaped,
    timeouts: agg.timeouts,
    filteredFishTotal: agg.filteredFishTotal,
    fish: agg.fish,
    radiantFish: agg.radiantFish,
    hourly: agg.hourly,
    ranking,
    topSpecies: ranking[0] ?? null,
    profit,
    comparison,
    dayKeys,
    latestSession: latest?.session ?? null,
    latestSessionDay: latest?.day ?? null,
  };
}

/** Build a 24-hour game-day ordered series (`06:00` .. `05:00`) for hourly efficiency & catch charts. */
export function buildHourlySeries(
  hourly: Record<string, FishingHourlyBucket>,
): HourlyChartPoint[] {
  return GAME_DAY_HOUR_ORDER.map((hour) => {
    const bucket = hourly[hour];
    const catches = bucket?.catches ?? 0;
    const activeSecs = bucket?.active_secs ?? 0;
    const nextHour = String((Number(hour) + 1) % 24).padStart(2, '0');
    return {
      hour,
      nextHour,
      label: `${hour}:00`,
      catches,
      activeSecs,
      cph: calcCatchesPerHour(catches, activeSecs),
    };
  });
}

/** Build a daily trend series for the requested day keys and chart metric. */
export function buildDailyTrendSeries(
  daysMap: Record<string, FishingDayDoc>,
  dayKeys: readonly string[],
  metric: FishingChartMetric,
  fishFilter: string,
  knownRarity: Record<string, string>,
): TrendChartPoint[] {
  return dayKeys.map((day) => {
    const doc = daysMap[day];
    const s = doc?.summary;
    const rc = dayRarityCountsSafe(doc, knownRarity);
    const catches = fishFilter !== 'all' ? (doc?.fish?.[fishFilter] ?? 0) : (s?.catches ?? 0);
    const rare = rc.gold + rc.purple;
    const durationMins = Math.round((s?.duration_secs ?? 0) / 60);
    const cph = calcCatchesPerHour(s?.catches ?? 0, s?.duration_secs ?? 0);
    const value =
      metric === 'catches'
        ? catches
        : metric === 'rare'
          ? rare
          : metric === 'duration'
            ? durationMins
            : cph;

    return {
      key: day,
      label: day,
      shortLabel: day.slice(8, 10).replace(/^0/, ''),
      value,
      catches,
      rare,
      gold: rc.gold,
      purple: rc.purple,
      durationMins,
      cph,
    };
  });
}

/** Build donut segments for Gold / Purple / Normal rarity breakdown. */
export function buildQualityDonutSegments(
  gold: number,
  purple: number,
  normal: number,
): DonutSegment[] {
  const safeGold = Math.max(0, gold);
  const safePurple = Math.max(0, purple);
  const safeNormal = Math.max(0, normal);
  const total = safeGold + safePurple + safeNormal;
  const pct = (val: number) => (total > 0 ? Math.round((val / total) * 1000) / 10 : 0);

  return [
    {
      id: 'gold',
      count: safeGold,
      pct: pct(safeGold),
      color: '#f59e0b',
      softColor: 'rgba(245, 158, 11, 0.16)',
    },
    {
      id: 'purple',
      count: safePurple,
      pct: pct(safePurple),
      color: '#a855f7',
      softColor: 'rgba(168, 85, 247, 0.16)',
    },
    {
      id: 'normal',
      count: safeNormal,
      pct: pct(safeNormal),
      color: '#38bdf8',
      softColor: 'rgba(56, 189, 248, 0.16)',
    },
  ];
}

/** Build donut segments for estimated 3★ / 2★ / 1★ distribution from configured star weights. */
export function buildStarEstimateDonutSegments(
  totalCatches: number,
  starWeights: StarWeights,
): DonutSegment[] {
  const { p1, p2, p3 } = normalizeStarWeights(starWeights);
  const safeTotal = Math.max(0, Math.round(totalCatches));
  const est3 = Math.round(safeTotal * p3);
  const est2 = Math.round(safeTotal * p2);
  const est1 = Math.max(0, safeTotal - est3 - est2);

  return [
    {
      id: 'star3',
      count: est3,
      pct: Math.round(p3 * 1000) / 10,
      color: '#f59e0b',
      softColor: 'rgba(245, 158, 11, 0.16)',
    },
    {
      id: 'star2',
      count: est2,
      pct: Math.round(p2 * 1000) / 10,
      color: '#ec4899',
      softColor: 'rgba(236, 72, 153, 0.16)',
    },
    {
      id: 'star1',
      count: est1,
      pct: Math.round(p1 * 1000) / 10,
      color: '#38bdf8',
      softColor: 'rgba(56, 189, 248, 0.16)',
    },
  ];
}

export const SCOPE_ORDER: readonly FishingTimeScope[] = [
  'session',
  'today',
  'week',
  'month',
  'history',
];

export const MODE_TONE_COLORS: Record<FishingMode, string> = {
  coastal: '#38bdf8',
  bazaar_bridge: '#a855f7',
  inland_lake: '#14b8a6',
  assist: '#10b981',
  spot: '#6366f1',
};
