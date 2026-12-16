import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  ChevronDown,
  ChevronUp,
  CircleDot,
  Fish,
  Lock,
  Sparkles,
  TrendingUp,
  Unlock,
} from 'lucide-react';
import clsx from 'clsx';

import { HandbookItemIcon } from '@/components/handbook/HandbookItemIcon';
import { NumberRoller } from '@/components/fishing/NumberRoller';
import type { DebugTelemetryState } from '@/utils/debugOverlayModel';
import { buildIslandLiveActivity } from '@/utils/fishingIslandTelemetry';
import {
  splitRadiantOverlaySpecies,
  type FishingOverlayViewModel,
  type OverlayDisplaySpeciesItem,
  type OverlayHourSlot,
} from '@/utils/fishingOverlayStats';
import type { FishingIslandCollapseMode, FishingIslandTheme } from '@/types/config';
import { isTauri } from '@/utils/paths';

export type IslandVisualState = 'dot' | 'pill' | 'expanded' | 'toast';

export interface FishingDynamicIslandProps {
  rootRef: RefObject<HTMLDivElement | null>;
  headerRef: RefObject<HTMLDivElement | null>;
  fitTransformStyle?: CSSProperties;
  vm: FishingOverlayViewModel;
  position: string;
  opacity: number;
  fishingActive: boolean;
  preview: boolean;
  clickThroughLocked: boolean;
  islandTheme: FishingIslandTheme;
  appTheme?: string | null;
  collapseMode: FishingIslandCollapseMode;
  autoCollapseSec: number;
  autoExpandOnFishing: boolean;
  rareCatchToast: boolean;
  onToggleLock: () => void;
  onStartDrag: () => void;
  onFocusGame: () => void;
  onVisualStateChange?: (next: IslandVisualState) => void;
}

type ResolvedTheme = 'dark' | 'light' | 'aurora';
type RarityFilter = 'all' | 'radiant' | 'gold' | 'purple';

interface ChartSeriesVisibility {
  actual: boolean;
  est: boolean;
  catches: boolean;
  fails: boolean;
}

function resolveGlassTheme(
  islandTheme: FishingIslandTheme,
  appTheme?: string | null,
): ResolvedTheme {
  if (islandTheme === 'light' || islandTheme === 'dark' || islandTheme === 'aurora') {
    return islandTheme;
  }
  if (appTheme === 'light') return 'light';
  if (appTheme === 'dark') return 'dark';
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

function formatNumber(n: number): string {
  return n.toLocaleString('zh-CN');
}

function formatOneDecimal(n: number): string {
  return Number.isFinite(n) ? n.toFixed(1) : '0.0';
}

function buildSmoothPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const mx = ((p0.x + p1.x) / 2).toFixed(1);
    d += ` C ${mx} ${p0.y.toFixed(1)}, ${mx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function IslandTrendChart({
  slots,
  isLight,
  onInteract,
}: {
  slots: OverlayHourSlot[];
  isLight: boolean;
  onInteract: () => void;
}) {
  const [visible, setVisible] = useState<ChartSeriesVisibility>({
    actual: true,
    est: true,
    catches: true,
    fails: true,
  });
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const points = useMemo(() => slots.slice(-10), [slots]);

  const W = 416;
  const H = 120;
  const padL = 28;
  const padR = 26;
  const padT = 16;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const { maxRate, maxCount, coords } = useMemo(() => {
    const ratePeak = points.reduce((m, s) => Math.max(m, s.cph, s.estimatedCph), 10);
    const countPeak = points.reduce((m, s) => Math.max(m, s.catches, s.failures), 6);
    const mRate = Math.ceil((ratePeak * 1.15) / 10) * 10;
    const mCount = Math.ceil((countPeak * 1.18) / 5) * 5;
    const stepX = points.length > 1 ? plotW / (points.length - 1) : 0;
    const list = points.map((pt, idx) => {
      const x = points.length === 1 ? padL + plotW / 2 : padL + idx * stepX;
      return {
        x,
        yActual: padT + plotH - (Math.min(pt.cph, mRate) / Math.max(1, mRate)) * plotH,
        yEst: padT + plotH - (Math.min(pt.estimatedCph, mRate) / Math.max(1, mRate)) * plotH,
        yCatches: padT + plotH - (Math.min(pt.catches, mCount) / Math.max(1, mCount)) * plotH,
        yFails: padT + plotH - (Math.min(pt.failures, mCount) / Math.max(1, mCount)) * plotH,
      };
    });
    return { maxRate: mRate, maxCount: mCount, coords: list };
  }, [points, plotW, plotH]);

  const actualPath = useMemo(
    () => buildSmoothPath(coords.map((c) => ({ x: c.x, y: c.yActual }))),
    [coords],
  );
  const estPath = useMemo(
    () => buildSmoothPath(coords.map((c) => ({ x: c.x, y: c.yEst }))),
    [coords],
  );
  const catchesPath = useMemo(
    () => buildSmoothPath(coords.map((c) => ({ x: c.x, y: c.yCatches }))),
    [coords],
  );
  const failsPath = useMemo(
    () => buildSmoothPath(coords.map((c) => ({ x: c.x, y: c.yFails }))),
    [coords],
  );

  const areaPath = useMemo(() => {
    if (coords.length < 2 || !actualPath) return '';
    const base = padT + plotH;
    return `${actualPath} L ${coords[coords.length - 1].x.toFixed(1)} ${base} L ${coords[0].x.toFixed(1)} ${base} Z`;
  }, [coords, actualPath, plotH]);

  const toggleSeries = (key: keyof ChartSeriesVisibility) => {
    onInteract();
    setVisible((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const gridStroke = isLight ? 'rgba(15, 23, 42, 0.1)' : 'rgba(255, 255, 255, 0.1)';
  const labelFill = isLight ? '#64748b' : 'rgba(203, 213, 225, 0.72)';
  const hovered = hoverIdx !== null ? points[hoverIdx] : null;
  const hitWidth = points.length > 1 ? plotW / (points.length - 1) : plotW;

  return (
    <div
      className={clsx(
        'rounded-[15px] border px-2.5 pt-2 pb-1.5',
        isLight
          ? 'border-slate-400/25 bg-white/55'
          : 'border-white/12 bg-white/[0.055]',
      )}
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <div
          className={clsx(
            'inline-flex items-center gap-1 text-[10.5px] font-semibold',
            isLight ? 'text-slate-700' : 'text-slate-200/90',
          )}
        >
          <TrendingUp className="h-3 w-3 text-sky-400" />
          <span>时段实时走势</span>
        </div>
        <div className="flex items-center gap-1">
          {(
            [
              { key: 'actual', label: '实际效率', color: '#34d399' },
              { key: 'est', label: '预估效率', color: '#38bdf8' },
              { key: 'catches', label: '钓鱼数', color: '#fbbf24' },
              { key: 'fails', label: '失败数', color: '#fb7185' },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              data-no-drag="true"
              onClick={(e) => {
                e.stopPropagation();
                toggleSeries(item.key);
              }}
              className={clsx(
                'inline-flex items-center gap-1 rounded-full border px-1.5 py-[1px] text-[9.5px] font-semibold transition-opacity',
                isLight
                  ? 'border-slate-300/70 text-slate-700 hover:bg-white/70'
                  : 'border-white/12 text-slate-200 hover:bg-white/10',
                !visible[item.key] && 'opacity-35 line-through',
              )}
            >
              <span
                className="h-1.5 w-1.5 rounded-full shrink-0"
                style={{ backgroundColor: item.color }}
              />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      {points.length === 0 ? (
        <div
          className={clsx(
            'flex h-[96px] flex-col items-center justify-center gap-1 text-[11px]',
            isLight ? 'text-slate-500' : 'text-slate-400',
          )}
        >
          <Fish className="h-4 w-4 opacity-50" />
          <span>开始挂机钓鱼后，自动绘制逐小时效率与渔获走势曲线</span>
        </div>
      ) : (
        <div
          className="relative h-[120px] w-full"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="h-full w-full overflow-visible"
            role="img"
            aria-label="钓鱼实时折线图"
          >
            <defs>
              <linearGradient id="mpIslandActualArea" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#34d399" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#34d399" stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {/* 双轴单位微标 */}
            <text x={padL - 5} y={9} textAnchor="end" fill={labelFill} fontSize="8">
              条/时
            </text>
            <text x={W - padR + 5} y={9} textAnchor="start" fill={labelFill} fontSize="8">
              条/次
            </text>

            {[0, 0.5, 1].map((ratio) => {
              const y = padT + plotH * (1 - ratio);
              return (
                <g key={ratio}>
                  <line
                    x1={padL}
                    x2={W - padR}
                    y1={y}
                    y2={y}
                    stroke={gridStroke}
                    strokeDasharray={ratio === 0 ? undefined : '3 3'}
                    strokeWidth="1"
                  />
                  <text
                    x={padL - 5}
                    y={y + 3}
                    textAnchor="end"
                    fill={labelFill}
                    fontSize="8.5"
                    className="tabular-nums"
                  >
                    {Math.round(maxRate * ratio)}
                  </text>
                  <text
                    x={W - padR + 5}
                    y={y + 3}
                    textAnchor="start"
                    fill={labelFill}
                    fontSize="8.5"
                    className="tabular-nums"
                  >
                    {Math.round(maxCount * ratio)}
                  </text>
                </g>
              );
            })}

            {visible.actual && areaPath && (
              <path d={areaPath} fill="url(#mpIslandActualArea)" />
            )}
            {visible.actual && actualPath && (
              <path
                d={actualPath}
                fill="none"
                stroke="#34d399"
                strokeWidth="2.1"
                strokeLinecap="round"
              />
            )}
            {visible.est && estPath && (
              <path
                d={estPath}
                fill="none"
                stroke="#38bdf8"
                strokeWidth="1.7"
                strokeDasharray="4 3"
                strokeLinecap="round"
              />
            )}
            {visible.catches && catchesPath && (
              <path
                d={catchesPath}
                fill="none"
                stroke="#fbbf24"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
            )}
            {visible.fails && failsPath && (
              <path
                d={failsPath}
                fill="none"
                stroke="#fb7185"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            )}

            {coords.map((c, idx) => (
              <g key={points[idx].hourKey}>
                {points.length === 1 && visible.actual && (
                  <circle cx={c.x} cy={c.yActual} r="6.5" fill="#34d399" fillOpacity="0.2" />
                )}
                {visible.actual && (
                  <circle
                    cx={c.x}
                    cy={c.yActual}
                    r={hoverIdx === idx || points.length === 1 ? 3.5 : 2.3}
                    fill="#34d399"
                  />
                )}
                {visible.est && (
                  <circle
                    cx={c.x}
                    cy={c.yEst}
                    r={hoverIdx === idx || points.length === 1 ? 3.2 : 2}
                    fill="#38bdf8"
                  />
                )}
                {visible.catches && (
                  <circle
                    cx={c.x}
                    cy={c.yCatches}
                    r={hoverIdx === idx || points.length === 1 ? 3.2 : 2}
                    fill="#fbbf24"
                  />
                )}
                {visible.fails && points[idx].failures > 0 && (
                  <circle
                    cx={c.x}
                    cy={c.yFails}
                    r={hoverIdx === idx || points.length === 1 ? 3.2 : 2.1}
                    fill="#fb7185"
                  />
                )}
              </g>
            ))}

            {hoverIdx !== null && coords[hoverIdx] && (
              <line
                x1={coords[hoverIdx].x}
                x2={coords[hoverIdx].x}
                y1={padT}
                y2={padT + plotH}
                stroke="rgba(56, 189, 248, 0.58)"
                strokeDasharray="2 2"
                strokeWidth="1.1"
              />
            )}

            {points.map((pt, idx) => (
              <g key={`x-${pt.hourKey}`}>
                <text
                  x={coords[idx].x}
                  y={H - 3}
                  textAnchor="middle"
                  fill={pt.isCurrent ? '#38bdf8' : labelFill}
                  fontWeight={pt.isCurrent ? '700' : '500'}
                  fontSize="8.5"
                  className="tabular-nums"
                >
                  {pt.hourKey}时
                </text>
                <rect
                  x={coords[idx].x - hitWidth / 2}
                  y={padT}
                  width={hitWidth}
                  height={plotH}
                  fill="transparent"
                  className="cursor-crosshair"
                  onMouseEnter={() => {
                    onInteract();
                    setHoverIdx(idx);
                  }}
                />
              </g>
            ))}
          </svg>

          {hovered && (
            <div className="pointer-events-none absolute top-1 right-1 z-10 rounded-[10px] border border-white/15 bg-slate-950/92 px-2 py-1 text-[9.5px] leading-[1.45] text-slate-100 tabular-nums">
              <div className="font-bold text-slate-200">{hovered.rangeLabel}</div>
              <div>
                <span className="text-emerald-300">● 实际</span> {formatOneDecimal(hovered.cph)}/时 ·{' '}
                <span className="text-sky-300">预估</span> {formatOneDecimal(hovered.estimatedCph)}/时
              </div>
              <div>
                <span className="text-amber-300">● 钓鱼</span> {hovered.catches}条 ·{' '}
                <span className="text-rose-300">失败</span> {hovered.failures}次
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function IslandSpeciesRow({
  item,
  isLight,
}: {
  item: OverlayDisplaySpeciesItem;
  isLight: boolean;
}) {
  const ringClass = item.isRadiant
    ? 'ring-fuchsia-400/75 bg-fuchsia-500/20 text-fuchsia-300'
    : item.rarity === 'gold'
      ? 'ring-amber-400/55 bg-amber-400/15 text-amber-300'
      : item.rarity === 'purple'
        ? 'ring-purple-400/50 bg-purple-400/15 text-purple-300'
        : isLight
          ? 'ring-sky-400/35 bg-sky-400/10 text-sky-600'
          : 'ring-sky-300/25 bg-sky-400/10 text-sky-300';

  return (
    <div
      className={clsx(
        'flex items-center justify-between gap-1.5 rounded-[9px] px-1.5 py-[3px] transition-colors',
        item.isRadiant
          ? isLight
            ? 'bg-fuchsia-500/10 ring-1 ring-fuchsia-400/35 hover:bg-fuchsia-500/15'
            : 'bg-fuchsia-500/14 ring-1 ring-fuchsia-400/35 hover:bg-fuchsia-500/20'
          : isLight
            ? 'hover:bg-slate-900/5'
            : 'hover:bg-white/[0.08]',
      )}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <HandbookItemIcon
          name={item.name}
          size={20}
          className={clsx('shrink-0 ring-1 p-0.5 !rounded-[6px]', ringClass)}
          fallbackIcon={<Fish className="h-3 w-3" />}
        />
        {item.isRadiant && (
          <span
            className={clsx(
              'inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-[0.5px] text-[8.5px] font-bold',
              isLight
                ? 'bg-fuchsia-500/18 text-fuchsia-700'
                : 'bg-fuchsia-500/30 text-fuchsia-200',
            )}
          >
            <Sparkles className="h-2 w-2" />
            焕彩
          </span>
        )}
        <span
          className={clsx(
            'truncate text-[10.5px] font-semibold',
            item.isRadiant
              ? isLight
                ? 'text-fuchsia-800'
                : 'text-fuchsia-100'
              : isLight
                ? 'text-slate-800'
                : 'text-slate-100',
          )}
          title={item.isRadiant ? `焕彩 · ${item.name}` : item.name}
        >
          {item.name}
        </span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0 text-[10px] tabular-nums">
        <span
          className={clsx(
            'font-bold',
            item.isRadiant
              ? isLight
                ? 'text-fuchsia-700'
                : 'text-fuchsia-200'
              : isLight
                ? 'text-slate-800'
                : 'text-slate-100',
          )}
        >
          ×{item.count}
        </span>
        <span
          className={clsx(
            'w-[42px] text-right font-semibold',
            isLight ? 'text-amber-700' : 'text-amber-300/95',
          )}
        >
          {item.estimatedRevenue !== null ? `≈${formatNumber(item.estimatedRevenue)}` : '—'}
        </span>
      </div>
    </div>
  );
}

export function FishingDynamicIsland({
  rootRef,
  headerRef,
  fitTransformStyle,
  vm,
  position,
  opacity,
  fishingActive,
  preview,
  clickThroughLocked,
  islandTheme,
  appTheme,
  collapseMode,
  autoCollapseSec,
  autoExpandOnFishing,
  rareCatchToast,
  onToggleLock,
  onStartDrag,
  onFocusGame,
  onVisualStateChange,
}: FishingDynamicIslandProps) {
  const [telemetry, setTelemetry] = useState<DebugTelemetryState | null>(null);
  // 默认呈现展开的标准灵动岛胶囊形态（不缩点、不默认点开具体折线图）
  const [visualState, setVisualState] = useState<IslandVisualState>(() => {
    if (collapseMode === 'hover-only') return 'dot';
    return 'pill';
  });
  const [rarityFilter, setRarityFilter] = useState<RarityFilter>('all');
  const [toastInfo, setToastInfo] = useState<{
    name: string;
    rarity: 'gold' | 'purple' | 'normal';
    radiant: boolean;
    rev: number | null;
  } | null>(null);

  const hoveredRef = useRef(false);
  const draggingRef = useRef(false);
  const lastActivityMsRef = useRef<number>(Date.now());
  const prevFishingActiveRef = useRef<boolean>(fishingActive);
  const prevCatchSigRef = useRef<string | null>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const updateVisualState = useCallback(
    (next: IslandVisualState) => {
      setVisualState(next);
      onVisualStateChange?.(next);
    },
    [onVisualStateChange],
  );

  const markActivity = useCallback(() => {
    lastActivityMsRef.current = Date.now();
  }, []);

  // 订阅与调试浮窗同源的实时遥测事件（即使调试浮窗未开启，Rust 侧也会在灵动岛可见时启动共享 UDP 监听）
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    void invoke<{ latestState?: DebugTelemetryState | null }>('get_debug_overlay_snapshot')
      .then((snap) => {
        if (!disposed && snap?.latestState) {
          setTelemetry(snap.latestState);
        }
      })
      .catch(() => {});

    void listen<DebugTelemetryState>('debug-overlay-telemetry', (event) => {
      if (!disposed && event.payload) {
        setTelemetry(event.payload);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    return () => {
      disposed = true;
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  // 收缩模式变化时同步形态
  useEffect(() => {
    if (collapseMode === 'never' && (visualState === 'dot' || visualState === 'toast')) {
      updateVisualState('pill');
    } else if (collapseMode === 'hover-only' && visualState === 'pill' && !hoveredRef.current) {
      updateVisualState('dot');
    }
    markActivity();
  }, [collapseMode, visualState, updateVisualState, markActivity]);

  // 若用户在设置中勾选了「启动自动钓鱼时自动展开全图」，挂机开始时自动展开
  useEffect(() => {
    const wasActive = prevFishingActiveRef.current;
    prevFishingActiveRef.current = fishingActive;
    if (!wasActive && fishingActive && autoExpandOnFishing) {
      markActivity();
      updateVisualState('expanded');
    }
  }, [fishingActive, autoExpandOnFishing, markActivity, updateVisualState]);

  // 长时间无操作自动收缩为灵动点
  useEffect(() => {
    if (collapseMode !== 'auto-dot') return;
    const timeoutMs = Math.max(5, autoCollapseSec) * 1000;
    const timer = window.setInterval(() => {
      if (hoveredRef.current || draggingRef.current) {
        lastActivityMsRef.current = Date.now();
        return;
      }
      if (visualState === 'dot' || visualState === 'toast') return;
      if (Date.now() - lastActivityMsRef.current >= timeoutMs) {
        updateVisualState('dot');
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [collapseMode, autoCollapseSec, visualState, updateVisualState]);

  // 收缩为点时，若钓获金/紫/焕彩稀有鱼，短暂弹出 2.8s 灵动提醒后自动收回
  useEffect(() => {
    const lc = vm.lastCatch;
    const sig = lc ? `${lc.timeLabel}|${lc.name}|${lc.castNo}|${vm.totalCatches}` : null;
    if (prevCatchSigRef.current === null) {
      prevCatchSigRef.current = sig;
      return;
    }
    if (!sig || sig === prevCatchSigRef.current) return;
    prevCatchSigRef.current = sig;

    if (
      rareCatchToast &&
      visualState === 'dot' &&
      lc &&
      (lc.rarity === 'gold' || lc.rarity === 'purple' || lc.radiant)
    ) {
      const matched = vm.species.find((s) => s.name === lc.name);
      const unitRev =
        matched && matched.estimatedRevenue !== null && matched.count > 0
          ? Math.round(matched.estimatedRevenue / matched.count)
          : null;
      setToastInfo({
        name: lc.name,
        rarity: lc.rarity,
        radiant: lc.radiant,
        rev: unitRev,
      });
      updateVisualState('toast');
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => {
        setToastInfo(null);
        setVisualState((cur) => {
          const next = cur === 'toast' ? 'dot' : cur;
          onVisualStateChange?.(next);
          return next;
        });
      }, 2800);
    }
  }, [
    vm.lastCatch,
    vm.totalCatches,
    vm.species,
    rareCatchToast,
    visualState,
    updateVisualState,
    onVisualStateChange,
  ]);

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const live = useMemo(
    () => buildIslandLiveActivity(telemetry, vm, fishingActive, preview),
    [telemetry, vm, fishingActive, preview],
  );

  const resolvedTheme = resolveGlassTheme(islandTheme, appTheme);
  const isLight = resolvedTheme === 'light';
  const alpha = Math.max(0.45, Math.min(0.95, opacity > 1 ? opacity / 100 : opacity));

  // 注意：透明 WebView2 窗口上严禁在根元素使用外阴影（outer box-shadow）或根 backdrop-filter，
  // 否则外阴影会溢入圆角外的矩形透明区域形成黑色暗底与色差。全部高光仅用 inset 内阴影实现！
  const shellSurfaceStyle: CSSProperties = useMemo(() => {
    if (resolvedTheme === 'light') {
      return {
        background: `linear-gradient(155deg, rgba(247, 250, 255, ${alpha.toFixed(2)}), rgba(235, 243, 253, ${(alpha * 0.96).toFixed(2)}))`,
        borderColor: live.danger ? 'rgba(244, 63, 94, 0.78)' : 'rgba(255, 255, 255, 0.86)',
        boxShadow:
          'inset 0 1px 0 rgba(255, 255, 255, 0.95), inset 0 -1px 0 rgba(148, 163, 184, 0.24)',
      };
    }
    if (resolvedTheme === 'aurora') {
      return {
        background: `linear-gradient(145deg, rgba(20, 26, 54, ${alpha.toFixed(2)}), rgba(26, 20, 56, ${(alpha * 0.96).toFixed(2)}), rgba(12, 36, 54, ${alpha.toFixed(2)}))`,
        borderColor: live.danger ? 'rgba(251, 113, 133, 0.78)' : 'rgba(165, 180, 252, 0.34)',
        boxShadow:
          'inset 0 1px 0 rgba(255, 255, 255, 0.24), inset 0 -1px 0 rgba(2, 6, 23, 0.35)',
      };
    }
    return {
      background: `linear-gradient(155deg, rgba(16, 24, 40, ${alpha.toFixed(2)}), rgba(11, 18, 31, ${(alpha * 0.97).toFixed(2)}))`,
      borderColor: live.danger ? 'rgba(251, 113, 133, 0.78)' : 'rgba(255, 255, 255, 0.22)',
      boxShadow:
        'inset 0 1px 0 rgba(255, 255, 255, 0.24), inset 0 -1px 0 rgba(2, 6, 23, 0.42)',
    };
  }, [resolvedTheme, alpha, live.danger]);

  const handleMouseEnter = useCallback(() => {
    hoveredRef.current = true;
    markActivity();
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    if (
      visualState === 'dot' &&
      (collapseMode === 'auto-dot' || collapseMode === 'hover-only')
    ) {
      updateVisualState('pill');
    }
  }, [visualState, collapseMode, markActivity, updateVisualState]);

  const handleMouseLeave = useCallback(() => {
    hoveredRef.current = false;
    markActivity();
    if (collapseMode === 'hover-only' && visualState === 'pill') {
      leaveTimerRef.current = window.setTimeout(() => {
        if (!hoveredRef.current && !draggingRef.current) {
          setVisualState((cur) => {
            const next = cur === 'pill' ? 'dot' : cur;
            onVisualStateChange?.(next);
            return next;
          });
        }
      }, 650);
    }
  }, [collapseMode, visualState, markActivity, onVisualStateChange]);

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-no-drag="true"]')) {
        markActivity();
        return;
      }

      const startX = e.clientX;
      const startY = e.clientY;
      let moved = false;

      const onMove = (moveEv: PointerEvent) => {
        if (moved) return;
        const dx = moveEv.clientX - startX;
        const dy = moveEv.clientY - startY;
        if (dx * dx + dy * dy >= 16) {
          moved = true;
          cleanup();
          draggingRef.current = true;
          onStartDrag();
          window.setTimeout(() => {
            draggingRef.current = false;
          }, 300);
        }
      };

      const onUp = () => {
        cleanup();
        if (!moved && !draggingRef.current) {
          markActivity();
          if (visualState === 'dot' || visualState === 'toast') {
            updateVisualState('pill');
          } else if (visualState === 'pill') {
            updateVisualState('expanded');
          } else {
            updateVisualState('pill');
          }
          onFocusGame();
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [visualState, markActivity, onStartDrag, updateVisualState, onFocusGame],
  );

  const actualEfficiency = vm.prevHour?.cph ?? vm.primaryModeCph;
  const estEfficiency = vm.curHour?.cph ?? vm.primaryModeCph;

  // 将炫彩/焕彩鱼与普通同种鱼彻底拆分，避免「1条炫彩 + 10条普通」被合并成「炫彩 ×11」
  const displaySpecies = useMemo(() => splitRadiantOverlaySpecies(vm.species), [vm.species]);

  const separatedCounts = useMemo(() => {
    let radiant = 0;
    let gold = 0;
    let purple = 0;
    let normal = 0;
    for (const row of displaySpecies) {
      if (row.isRadiant) {
        radiant += row.count;
      } else if (row.rarity === 'gold') {
        gold += row.count;
      } else if (row.rarity === 'purple') {
        purple += row.count;
      } else {
        normal += row.count;
      }
    }
    const total = radiant + gold + purple + normal;
    return { radiant, gold, purple, normal, total };
  }, [displaySpecies]);

  const filteredSpecies = useMemo(() => {
    return displaySpecies.filter((item) => {
      if (rarityFilter === 'all') return true;
      if (rarityFilter === 'radiant') return item.isRadiant;
      return !item.isRadiant && item.rarity === rarityFilter;
    });
  }, [displaySpecies, rarityFilter]);

  const barTotal = Math.max(1, separatedCounts.total);
  const radiantPct = (separatedCounts.radiant / barTotal) * 100;
  const goldPct = (separatedCounts.gold / barTotal) * 100;
  const purplePct = (separatedCounts.purple / barTotal) * 100;
  const normalPct = Math.max(0, 100 - radiantPct - goldPct - purplePct);

  // 缩点态（dot）使用 160×44px 透明包装以避开 Windows 最小窗口宽度（SM_CXMINTRACK）强行拉伸，
  // 并根据停靠方位精准左/中/右对齐 44×44px 正圆灵动点，确保顶部居中/右上/左上/自定义拖动都精准对齐不偏左！
  const isDot = visualState === 'dot';
  const isToast = visualState === 'toast' && Boolean(toastInfo);
  const isExpanded = visualState === 'expanded';
  const dotAlignClass =
    position === 'top-left' || position === 'bottom-left'
      ? 'justify-start'
      : position === 'top-right' || position === 'bottom-right'
        ? 'justify-end'
        : 'justify-center';

  // 始终复用同一个 rootRef DOM 节点，且不在 rootRef 上做 CSS width 过渡动画：
  // 确保切换状态首帧 getBoundingClientRect() 即为准确终态宽度，杜绝右侧截断！
  const rootBoxStyle: CSSProperties = isDot
    ? {
        width: '160px',
        height: '44px',
        background: 'transparent',
        ...fitTransformStyle,
      }
    : isToast
      ? {
          width: '296px',
          height: '42px',
          ...shellSurfaceStyle,
          borderColor: toastInfo?.radiant
            ? 'rgba(232, 121, 249, 0.78)'
            : toastInfo?.rarity === 'gold'
              ? 'rgba(251, 191, 36, 0.78)'
              : 'rgba(192, 132, 252, 0.78)',
          ...fitTransformStyle,
        }
      : {
          // 胶囊态与展开态统一使用 484px 宽，既给 4 项大数字+按钮充足空间防截断，又让向下展开零水平抖动
          width: '484px',
          ...shellSurfaceStyle,
          ...fitTransformStyle,
        };

  const progressRadius = 17.5;
  const circumference = 2 * Math.PI * progressRadius;
  const dashOffset = circumference * (1 - Math.max(0.08, Math.min(1, live.progressPct / 100)));
  const orbFillStart =
    resolvedTheme === 'light'
      ? `rgba(247, 250, 255, ${alpha.toFixed(2)})`
      : resolvedTheme === 'aurora'
        ? `rgba(28, 30, 68, ${alpha.toFixed(2)})`
        : `rgba(20, 29, 46, ${alpha.toFixed(2)})`;
  const orbFillEnd =
    resolvedTheme === 'light'
      ? `rgba(226, 236, 250, ${alpha.toFixed(2)})`
      : resolvedTheme === 'aurora'
        ? `rgba(12, 34, 54, ${alpha.toFixed(2)})`
        : `rgba(10, 16, 28, ${alpha.toFixed(2)})`;
  const orbStroke = live.danger
    ? 'rgba(251, 113, 133, 0.88)'
    : isLight
      ? 'rgba(255, 255, 255, 0.92)'
      : 'rgba(255, 255, 255, 0.28)';

  return (
    <div
      ref={rootRef}
      onMouseEnter={isDot ? undefined : handleMouseEnter}
      onMouseLeave={isDot ? undefined : handleMouseLeave}
      style={rootBoxStyle}
      className={clsx(
        'relative select-none',
        isDot && clsx('flex items-center pointer-events-none', dotAlignClass),
        isToast &&
          clsx(
            'flex items-center overflow-hidden rounded-full border px-3.5',
            isLight ? 'text-slate-900' : 'text-white',
          ),
        !isDot &&
          !isToast &&
          clsx(
            'overflow-hidden rounded-[26px] border',
            isLight ? 'text-slate-900' : 'text-slate-100',
          ),
      )}
    >
      {/* 1. DOT ORB STATE */}
      {isDot && (
        <div
          ref={headerRef}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onPointerDown={handlePointerDown}
          title="悬停自动展示灵动岛 · 点击展开 · 按住拖动"
          className="pointer-events-auto relative flex h-[44px] w-[44px] shrink-0 cursor-pointer items-center justify-center"
        >
          <svg
            width="44"
            height="44"
            viewBox="0 0 44 44"
            className="block h-[44px] w-[44px]"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="mpOrbBase" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={orbFillStart} />
                <stop offset="100%" stopColor={orbFillEnd} />
              </linearGradient>
              <radialGradient id="mpOrbSheen" cx="32%" cy="24%" r="65%">
                <stop offset="0%" stopColor="#ffffff" stopOpacity={isLight ? '0.62' : '0.26'} />
                <stop offset="55%" stopColor="#ffffff" stopOpacity="0.03" />
                <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="mpOrbCoreGlow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={live.accentHex} stopOpacity="0.34" />
                <stop offset="100%" stopColor={live.accentHex} stopOpacity="0" />
              </radialGradient>
            </defs>

            <circle cx="22" cy="22" r="21" fill="url(#mpOrbBase)" />
            <circle cx="22" cy="22" r="21" fill="url(#mpOrbSheen)" />
            <circle cx="22" cy="22" r="13" fill="url(#mpOrbCoreGlow)" />
            <circle cx="22" cy="22" r="20.75" fill="none" stroke={orbStroke} strokeWidth="1.2" />
            <circle
              cx="22"
              cy="22"
              r={progressRadius}
              fill="none"
              stroke={isLight ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.14)'}
              strokeWidth="2"
            />
            <circle
              cx="22"
              cy="22"
              r={progressRadius}
              fill="none"
              stroke={live.accentHex}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 22 22)"
              className="transition-[stroke-dashoffset,stroke] duration-300"
            />
          </svg>

          <div
            className={clsx(
              'pointer-events-none absolute inset-0 flex items-center justify-center',
              live.danger && 'animate-pulse',
            )}
            style={{ color: live.accentHex }}
          >
            <Fish className="h-[15px] w-[15px]" strokeWidth={2.2} />
          </div>
        </div>
      )}

      {/* 2. RARE CATCH TOAST MORPH */}
      {isToast && toastInfo && (
        <div
          ref={headerRef}
          onPointerDown={handlePointerDown}
          className="flex h-full w-full cursor-pointer items-center justify-between gap-2 text-[12px] font-bold"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Sparkles
              className={clsx(
                'h-3.5 w-3.5 shrink-0',
                toastInfo.radiant
                  ? 'text-fuchsia-400'
                  : toastInfo.rarity === 'gold'
                    ? 'text-amber-400'
                    : 'text-purple-400',
              )}
            />
            <span className="truncate">
              钓获{' '}
              {toastInfo.radiant && (
                <span className="mr-1 rounded bg-fuchsia-500/25 px-1 py-0.5 text-[9.5px] text-fuchsia-200">
                  焕彩
                </span>
              )}
              <span
                className={
                  toastInfo.radiant
                    ? isLight
                      ? 'text-fuchsia-700'
                      : 'text-fuchsia-200'
                    : toastInfo.rarity === 'gold'
                      ? isLight
                        ? 'text-amber-600'
                        : 'text-amber-300'
                      : isLight
                        ? 'text-purple-600'
                        : 'text-purple-300'
                }
              >
                {toastInfo.name}
              </span>
            </span>
          </div>
          {toastInfo.rev !== null && (
            <span
              className={clsx(
                'shrink-0 text-[11px] tabular-nums',
                isLight ? 'text-amber-700' : 'text-amber-300',
              )}
            >
              +≈{formatNumber(toastInfo.rev)}
            </span>
          )}
        </div>
      )}

      {/* 3. PILL & EXPANDED STATES */}
      {!isDot && !isToast && (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-[12%] left-[12%] h-[1px]"
            style={{
              background:
                'linear-gradient(90deg, transparent, rgba(255,255,255,0.62), transparent)',
            }}
          />

          <div
            ref={headerRef}
            onPointerDown={handlePointerDown}
            title="轻点展开/收起折线图与鱼种明细 · 按住拖动位置"
            className="cursor-grab active:cursor-grabbing px-3.5 pt-2.5 pb-2.5 space-y-2"
          >
        {/* 上层：图标 + 4 核心滚动数字 KPI + 快捷控制 */}
        <div className="grid grid-cols-[auto_repeat(4,minmax(0,1fr))_auto] items-center gap-2">
          {/* 灵动岛微图标 + 清爽呼吸状态点（去掉粗黑边圈） */}
          <div
            className={clsx(
              'relative flex h-8 w-8 shrink-0 items-center justify-center rounded-[11px] border',
              isLight
                ? 'border-sky-400/40 bg-sky-500/12 text-sky-600'
                : 'border-sky-300/30 bg-sky-400/15 text-sky-300',
            )}
          >
            <Fish className="h-4 w-4" />
            <span
              className={clsx(
                'absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full ring-1',
                isLight ? 'ring-white/90' : 'ring-white/30',
                (fishingActive || live.active) && 'animate-pulse',
              )}
              style={{
                backgroundColor: live.accentHex,
              }}
            />
          </div>

          {/* 1. 已钓鱼数 */}
          <div className="min-w-0">
            <div className={clsx('text-[9.5px] leading-tight', isLight ? 'text-slate-500' : 'text-slate-400')}>
              已钓鱼数
            </div>
            <div className="mt-0.5 flex items-baseline gap-0.5 text-[14px] font-extrabold leading-none">
              <NumberRoller value={formatNumber(vm.totalCatches)} />
              <span className="text-[9.5px] font-semibold opacity-70">条</span>
            </div>
          </div>

          {/* 2. 实际效率 */}
          <div className="min-w-0">
            <div className={clsx('text-[9.5px] leading-tight', isLight ? 'text-slate-500' : 'text-slate-400')}>
              实际效率
            </div>
            <div
              className={clsx(
                'mt-0.5 flex items-baseline gap-0.5 text-[14px] font-extrabold leading-none',
                isLight ? 'text-emerald-600' : 'text-emerald-300',
              )}
            >
              <NumberRoller value={actualEfficiency > 0 ? formatOneDecimal(actualEfficiency) : '—'} />
              <span className="text-[9px] font-semibold opacity-75">/时</span>
            </div>
          </div>

          {/* 3. 预估效率 */}
          <div className="min-w-0">
            <div className={clsx('text-[9.5px] leading-tight', isLight ? 'text-slate-500' : 'text-slate-400')}>
              预估效率
            </div>
            <div
              className={clsx(
                'mt-0.5 flex items-baseline gap-0.5 text-[14px] font-extrabold leading-none',
                isLight ? 'text-sky-600' : 'text-sky-300',
              )}
            >
              <NumberRoller value={estEfficiency > 0 ? formatOneDecimal(estEfficiency) : '—'} />
              <span className="text-[9px] font-semibold opacity-75">/时</span>
            </div>
          </div>

          {/* 4. 预计收益 */}
          <div className="min-w-0">
            <div className={clsx('text-[9.5px] leading-tight', isLight ? 'text-slate-500' : 'text-slate-400')}>
              预计收益
            </div>
            <div
              className={clsx(
                'mt-0.5 flex items-baseline text-[13.5px] font-extrabold leading-none',
                isLight ? 'text-amber-600' : 'text-amber-300',
              )}
            >
              {vm.hasAnyPricedFish ? (
                <>
                  <span className="mr-0.5 text-[10px] opacity-80">≈</span>
                  <NumberRoller value={formatNumber(vm.estimatedRevenue)} />
                </>
              ) : (
                '—'
              )}
            </div>
          </div>

          {/* 快捷微按钮：锁穿透 / 手动缩点 / 展开折线图 */}
          <div className="flex items-center gap-0.5 shrink-0" data-no-drag="true">
            <button
              type="button"
              data-no-drag="true"
              onClick={(e) => {
                e.stopPropagation();
                markActivity();
                onToggleLock();
              }}
              title={
                clickThroughLocked
                  ? '已锁定全窗穿透（按住 Alt 悬停可解锁）'
                  : '点击锁定全窗穿透'
              }
              className={clsx(
                'flex h-6 w-6 items-center justify-center rounded-lg transition-colors',
                clickThroughLocked
                  ? 'bg-amber-400/20 text-amber-300'
                  : isLight
                    ? 'text-slate-500 hover:bg-slate-900/8 hover:text-slate-900'
                    : 'text-slate-400 hover:bg-white/10 hover:text-white',
              )}
            >
              {clickThroughLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
            </button>

            {collapseMode !== 'never' && (
              <button
                type="button"
                data-no-drag="true"
                onClick={(e) => {
                  e.stopPropagation();
                  updateVisualState('dot');
                  onFocusGame();
                }}
                title="立即收缩为灵动点"
                className={clsx(
                  'flex h-6 w-6 items-center justify-center rounded-lg transition-colors',
                  isLight
                    ? 'text-slate-500 hover:bg-slate-900/8 hover:text-slate-900'
                    : 'text-slate-400 hover:bg-white/10 hover:text-white',
                )}
              >
                <CircleDot className="h-3 w-3" />
              </button>
            )}

            <button
              type="button"
              data-no-drag="true"
              onClick={(e) => {
                e.stopPropagation();
                markActivity();
                updateVisualState(isExpanded ? 'pill' : 'expanded');
                onFocusGame();
              }}
              title={isExpanded ? '收起为灵动胶囊' : '向下展开折线图与鱼种'}
              className={clsx(
                'flex h-6 w-6 items-center justify-center rounded-lg transition-colors',
                isLight
                  ? 'text-slate-600 hover:bg-slate-900/8 hover:text-slate-900'
                  : 'text-slate-300 hover:bg-white/10 hover:text-white',
              )}
            >
              {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {/* 下层：Live Activity 实时过程条（收线 / 瞄准 / 回收 / 巡逻 / 抛竿） */}
        <div
          className={clsx(
            'relative flex items-center justify-between gap-2 overflow-hidden rounded-[13px] border px-2.5 py-1.5 transition-colors',
            live.danger
              ? 'border-rose-400/60 bg-rose-500/18'
              : isLight
                ? 'border-slate-400/25 bg-white/55'
                : 'border-white/12 bg-white/[0.06]',
          )}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-[1px] text-[10px] font-bold"
              style={{
                backgroundColor: `${live.accentHex}24`,
                borderColor: `${live.accentHex}55`,
                color: isLight && !live.danger ? '#0f172a' : live.accentHex,
              }}
            >
              <span
                className={clsx('h-1.5 w-1.5 rounded-full', live.active && 'animate-pulse')}
                style={{ backgroundColor: live.accentHex }}
              />
              {live.badge}
            </span>
            <span
              className={clsx(
                'truncate text-[10.5px] font-medium tabular-nums',
                isLight ? 'text-slate-700' : 'text-slate-200/90',
              )}
            >
              {live.detail}
            </span>
          </div>

          <span
            className={clsx(
              'shrink-0 text-[10px] font-semibold tabular-nums',
              isLight ? 'text-slate-500' : 'text-slate-400',
            )}
          >
            {live.meta}
          </span>

          {live.progressPct > 0 && (
            <div
              className="pointer-events-none absolute bottom-0 left-0 h-[2px] transition-[width] duration-300"
              style={{
                width: `${live.progressPct}%`,
                backgroundColor: live.accentHex,
              }}
            />
          )}
        </div>
      </div>

      {/* 向下展开区（仅点击后展开，固定适中高度，绝不无限拉长） */}
      {isExpanded && (
        <div
          className={clsx(
            'border-t px-3.5 pt-2.5 pb-3 space-y-2.5',
            isLight ? 'border-slate-900/10' : 'border-white/10',
          )}
        >
          {/* 1. 实时 4 曲线折线图 */}
          <IslandTrendChart
            slots={vm.hourlySlots}
            isLight={isLight}
            onInteract={markActivity}
          />

          {/* 2. 鱼种区（焕彩鱼完全独立拆分计数，固定限高内部滚动，绝不无限拉长） */}
          <div
            className={clsx(
              'rounded-[15px] border px-2.5 py-2 space-y-1.5',
              isLight
                ? 'border-slate-400/25 bg-white/55'
                : 'border-white/12 bg-white/[0.055]',
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <div
                className={clsx(
                  'text-[10.5px] font-semibold tabular-nums',
                  isLight ? 'text-slate-700' : 'text-slate-200/90',
                )}
              >
                今日渔获鱼种{' '}
                <span className="opacity-70">
                  ({vm.speciesCount}种 · {separatedCounts.total}条)
                </span>
              </div>

              <div className="flex items-center gap-1" data-no-drag="true">
                {(
                  [
                    {
                      key: 'all',
                      label: '全部',
                      activeCls: 'bg-sky-500/20 text-sky-400 border-sky-400/45',
                    },
                    {
                      key: 'radiant',
                      label: `焕彩${separatedCounts.radiant}`,
                      activeCls: 'bg-fuchsia-500/25 text-fuchsia-300 border-fuchsia-400/50',
                    },
                    {
                      key: 'gold',
                      label: `金${separatedCounts.gold}`,
                      activeCls: 'bg-amber-400/20 text-amber-300 border-amber-400/45',
                    },
                    {
                      key: 'purple',
                      label: `紫${separatedCounts.purple}`,
                      activeCls: 'bg-purple-400/20 text-purple-300 border-purple-400/45',
                    },
                  ] as const
                ).map((pill) => (
                  <button
                    key={pill.key}
                    type="button"
                    data-no-drag="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      markActivity();
                      setRarityFilter(pill.key);
                    }}
                    className={clsx(
                      'rounded-full border px-1.5 py-[1px] text-[9.5px] font-bold transition-colors tabular-nums',
                      rarityFilter === pill.key
                        ? pill.activeCls
                        : isLight
                          ? 'border-transparent text-slate-500 hover:bg-slate-900/6'
                          : 'border-transparent text-slate-400 hover:bg-white/10',
                    )}
                  >
                    {pill.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 独立拆分的稀有度比例条（焕彩 / 金 / 紫 / 普通 互不重复计数） */}
            <div className="flex h-[5px] w-full overflow-hidden rounded-full bg-slate-500/20">
              {separatedCounts.total > 0 && (
                <>
                  {radiantPct > 0 && (
                    <div
                      style={{ width: `${Math.max(radiantPct, 2.5)}%` }}
                      className="h-full bg-fuchsia-400"
                    />
                  )}
                  {goldPct > 0 && (
                    <div
                      style={{ width: `${Math.max(goldPct, 2)}%` }}
                      className="h-full bg-amber-400"
                    />
                  )}
                  {purplePct > 0 && (
                    <div
                      style={{ width: `${Math.max(purplePct, 2)}%` }}
                      className="h-full bg-purple-400"
                    />
                  )}
                  {normalPct > 0 && (
                    <div
                      style={{ width: `${normalPct}%` }}
                      className="h-full bg-slate-400/65"
                    />
                  )}
                </>
              )}
            </div>

            {/* 严格限高双栏鱼种滚动区（最多 142px 高，不无限拉长） */}
            {filteredSpecies.length > 0 ? (
              <div
                data-no-drag="true"
                onWheel={markActivity}
                className="grid max-h-[142px] grid-cols-2 gap-x-2.5 gap-y-0.5 overflow-y-auto pr-0.5"
              >
                {filteredSpecies.map((sp) => (
                  <IslandSpeciesRow key={sp.key} item={sp} isLight={isLight} />
                ))}
              </div>
            ) : (
              <div
                className={clsx(
                  'py-4 text-center text-[11px]',
                  isLight ? 'text-slate-500' : 'text-slate-400',
                )}
              >
                {displaySpecies.length === 0
                  ? '今日暂无上鱼记录，挂机后将自动实时展示'
                  : '当前筛选分类下暂无渔获'}
              </div>
            )}
          </div>

          {/* 底部摘要栏：最新上鱼 + 上鱼率/失败汇总 */}
          <div
            className={clsx(
              'flex items-center justify-between gap-2 text-[10px] tabular-nums',
              isLight ? 'text-slate-600' : 'text-slate-400',
            )}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {vm.lastCatch ? (
                <>
                  <span
                    className={clsx(
                      'rounded px-1 py-[0.5px] text-[9px] font-bold shrink-0',
                      isLight
                        ? 'bg-amber-500/15 text-amber-700'
                        : 'bg-amber-400/20 text-amber-300',
                    )}
                  >
                    最新
                  </span>
                  <span className="shrink-0">{vm.lastCatch.timeLabel}</span>
                  {vm.lastCatch.radiant && (
                    <span className="rounded bg-fuchsia-500/25 px-1 py-[0.5px] text-[8.5px] font-bold text-fuchsia-300 shrink-0">
                      焕彩
                    </span>
                  )}
                  <span
                    className={clsx(
                      'truncate font-semibold',
                      vm.lastCatch.radiant
                        ? isLight
                          ? 'text-fuchsia-700'
                          : 'text-fuchsia-200'
                        : vm.lastCatch.rarity === 'gold'
                          ? isLight
                            ? 'text-amber-600'
                            : 'text-amber-300'
                          : vm.lastCatch.rarity === 'purple'
                            ? isLight
                              ? 'text-purple-600'
                              : 'text-purple-300'
                            : isLight
                              ? 'text-slate-800'
                              : 'text-slate-100',
                    )}
                  >
                    {vm.lastCatch.name}
                  </span>
                </>
              ) : (
                <span>上鱼率 {vm.totalCasts > 0 ? `${formatOneDecimal(vm.catchRatePct)}%` : '—'}</span>
              )}
            </div>

            <div className="shrink-0">
              {clickThroughLocked ? (
                <span className="text-amber-400 font-semibold">已锁穿透(Alt解锁)</span>
              ) : (
                <span>
                  上鱼率 {vm.totalCasts > 0 ? `${formatOneDecimal(vm.catchRatePct)}%` : '—'} · 跑鱼 {vm.escaped} · 超时 {vm.timeouts}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
