import {
  buildTimeoutProgress,
  classifyReelLineBadge,
  formatFishingModeLabel,
  formatFishShadowState,
  formatOutcomeLabel,
  type DebugTelemetryState,
} from '@/utils/debugOverlayModel';
import type { FishingOverlayViewModel } from '@/utils/fishingOverlayStats';

export type IslandPhaseKind =
  | 'reel_danger'
  | 'reel_safe'
  | 'bite'
  | 'aiming'
  | 'recovery'
  | 'patrol'
  | 'idle';

export interface IslandLiveActivityView {
  kind: IslandPhaseKind;
  badge: string;
  detail: string;
  meta: string;
  accentHex: string;
  progressPct: number;
  danger: boolean;
  active: boolean;
}

/**
 * 将调试浮窗同源的 `DebugTelemetryState` 映射为灵动岛下层实时过程条。
 * 优先级：红线/收线 > 抛竿等咬钩 > 瞄准/鱼影回退 > 巡逻/卡路脱困 > 通用阶段。
 */
export function buildIslandLiveActivity(
  telemetry: DebugTelemetryState | null,
  vm: FishingOverlayViewModel,
  fishingActive: boolean,
  preview: boolean,
): IslandLiveActivityView {
  if (!telemetry) {
    if (preview) {
      return {
        kind: 'reel_safe',
        badge: '安全收线',
        detail: '预览态 · 挂机时自动实时轮显收线/瞄准/巡逻/抛竿',
        meta: vm.totalCasts > 0 ? `第${vm.totalCasts}竿` : '预览中',
        accentHex: '#34d399',
        progressPct: 68,
        danger: false,
        active: true,
      };
    }
    if (fishingActive) {
      return {
        kind: 'patrol',
        badge: '钓鱼运行中',
        detail: `${vm.primaryModeLabel}挂机中 · 等待下一帧实时遥测`,
        meta: vm.totalCasts > 0 ? `第${vm.totalCasts}竿` : '连接中',
        accentHex: '#38bdf8',
        progressPct: 35,
        danger: false,
        active: true,
      };
    }
    return {
      kind: 'idle',
      badge: '待机中',
      detail:
        vm.lastCatch
          ? `最近上鱼 ${vm.lastCatch.timeLabel} · ${vm.lastCatch.name}`
          : '开始自动钓鱼后将实时展示抛竿、瞄准、收线与巡逻状态',
      meta: `${vm.totalCatches}条`,
      accentHex: '#94a3b8',
      progressPct: 0,
      danger: false,
      active: false,
    };
  }

  const fishing = telemetry.fishing ?? null;
  const reel = fishing?.reel ?? null;
  const shadow = fishing?.fish_shadow ?? null;
  const patrol = fishing?.patrol ?? null;
  const bite = fishing?.bite ?? null;
  const timer = buildTimeoutProgress(telemetry.timer);
  const castMeta = fishing?.cast_no ? `第${fishing.cast_no}竿` : formatFishingModeLabel(telemetry.mode);
  const isRunning = Boolean(telemetry.running);

  // 1. 收线阶段（优先响应红线预警）
  if (
    telemetry.phase === 'reeling' ||
    (reel && reel.line_state && reel.line_state !== 'done' && isRunning)
  ) {
    const reelBadge = classifyReelLineBadge(reel);
    const isDanger = reelBadge.tone === 'danger';
    const isWarn = reelBadge.tone === 'warn';
    const lmbText = reel ? (reel.lmb_down ? '按住收线' : '松手泄压') : '';
    const extraParts = [
      reelBadge.label,
      lmbText,
      `红线:${reel?.red_pauses ?? 0}`,
      reel?.line_locked ? '线锁:已锁' : null,
      reel?.hdr_guard ? 'HDR' : null,
    ].filter(Boolean);

    const pct =
      reel?.elapsed_s !== undefined && reel?.timeout_s && reel.timeout_s > 0
        ? Math.min(100, Math.round((reel.elapsed_s / reel.timeout_s) * 100))
        : timer?.pct ?? 64;

    return {
      kind: isDanger ? 'reel_danger' : 'reel_safe',
      badge: isDanger ? '红线预警' : isWarn ? '收线缓冲' : '安全收线',
      detail: extraParts.join(' · '),
      meta: timer ? `${timer.elapsedText}/${timer.timeoutText}` : castMeta,
      accentHex: isDanger ? '#fb7185' : isWarn ? '#fbbf24' : '#34d399',
      progressPct: pct,
      danger: isDanger,
      active: isRunning,
    };
  }

  // 2. 抛竿 / 等待咬钩阶段
  if (telemetry.phase === 'waiting_bite' || telemetry.phase === 'casting' || (bite && isRunning && !bite.hit && (bite.elapsed_s ?? 0) > 0)) {
    const hit = Boolean(bite?.hit);
    const elapsed = bite?.elapsed_s ?? telemetry.timer?.elapsed_s ?? 0;
    const timeout = bite?.timeout_s ?? telemetry.timer?.timeout_s ?? 25;
    const pct = timeout > 0 ? Math.min(100, Math.round((elapsed / timeout) * 100)) : 45;
    const detail = hit
      ? `已咬钩提竿 · cc=${(bite?.cc_score ?? 0).toFixed(2)}`
      : bite
        ? `${bite.fish_present === false ? '鱼影远离' : '鱼影监控中'} · ${elapsed.toFixed(1)}s / ${timeout}s · 丢失:${bite.miss_streak ?? 0}/3`
        : telemetry.detail || '抛竿落水中...';

    return {
      kind: 'bite',
      badge: hit ? '已咬钩!' : telemetry.phase === 'casting' ? '抛竿中' : '等咬钩',
      detail,
      meta: castMeta,
      accentHex: hit ? '#34d399' : '#22d3ee',
      progressPct: hit ? 100 : pct,
      danger: false,
      active: isRunning,
    };
  }

  // 3. 鱼影丢失回退 / 回收脱困
  if (shadow?.state === 'retreating' || shadow?.state === 'lost' || shadow?.retreat_reason || patrol?.recovery) {
    const reason = patrol?.recovery
      ? `卡路脱困 · ${patrol.recovery}`
      : shadow?.retreat_reason
        ? `鱼影回退 · ${shadow.retreat_reason}${shadow.cooldown_s ? ` (${shadow.cooldown_s}s)` : ''}`
        : formatFishShadowState(shadow?.state);
    return {
      kind: 'recovery',
      badge: patrol?.recovery ? '卡路脱困' : '回收/回退',
      detail: reason,
      meta: patrol?.stall_streak ? `卡路阶:${patrol.stall_streak}` : castMeta,
      accentHex: '#fbbf24',
      progressPct: timer?.pct ?? 50,
      danger: false,
      active: isRunning,
    };
  }

  // 4. 瞄准 / 发现鱼影
  if (
    telemetry.phase === 'aiming' ||
    shadow?.state === 'aiming' ||
    shadow?.state === 'locked' ||
    shadow?.state === 'spotted' ||
    shadow?.state === 'verifying'
  ) {
    const posText =
      shadow?.x !== undefined && shadow?.y !== undefined
        ? `(${shadow.x},${shadow.y})${shadow.dist_px ? ` · ${Math.round(shadow.dist_px)}px` : ''}`
        : '';
    const detail = [
      formatFishShadowState(shadow?.state),
      shadow?.is_gold ? '金影' : null,
      posText || null,
      shadow?.reticle_state ? `落点:${shadow.reticle_state}` : null,
    ]
      .filter(Boolean)
      .join(' · ');

    return {
      kind: 'aiming',
      badge: shadow?.state === 'locked' ? '已锁定' : '闭环瞄准',
      detail: detail || telemetry.detail || '瞄准鱼影中',
      meta: shadow?.is_gold ? '金影' : castMeta,
      accentHex: '#a78bfa',
      progressPct: shadow?.state === 'locked' ? 90 : timer?.pct ?? 58,
      danger: false,
      active: isRunning,
    };
  }

  // 5. 巡逻阶段
  if (telemetry.phase === 'patrol' || patrol) {
    const sideText = patrol?.ocean_side === 'left' ? '左海' : patrol?.ocean_side === 'right' ? '右海' : '沿岸';
    const speedText = patrol?.sprinting ? '疾跑' : '步行';
    const oceanPct =
      typeof patrol?.ocean_ratio === 'number' ? `海面 ${Math.round(patrol.ocean_ratio * 100)}%` : null;
    const detail = [
      `${sideText}${speedText}`,
      oceanPct,
      `停滞:${patrol?.stall_ticks ?? 0}/5`,
    ]
      .filter(Boolean)
      .join(' · ');

    return {
      kind: 'patrol',
      badge: '沿岸巡逻',
      detail: detail || telemetry.detail || '沿岸搜索鱼影',
      meta: formatFishingModeLabel(telemetry.mode),
      accentHex: '#38bdf8',
      progressPct: timer?.pct ?? 35,
      danger: false,
      active: isRunning,
    };
  }

  // 6. 兜底：其它阶段或结束冻结帧
  const phaseLabel = telemetry.phase_label || telemetry.phase || (isRunning ? '执行中' : '已结束');
  const outcomeSuffix = !isRunning && telemetry.outcome ? ` · ${formatOutcomeLabel(telemetry.outcome)}` : '';
  return {
    kind: isRunning ? 'patrol' : 'idle',
    badge: phaseLabel,
    detail: telemetry.detail || `${formatFishingModeLabel(telemetry.mode)}${outcomeSuffix}`,
    meta: castMeta,
    accentHex: isRunning ? '#38bdf8' : '#94a3b8',
    progressPct: timer?.pct ?? (isRunning ? 45 : 0),
    danger: false,
    active: isRunning,
  };
}
