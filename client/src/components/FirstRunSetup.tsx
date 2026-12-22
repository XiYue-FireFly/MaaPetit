import { TitleBar } from './TitleBar';
import { buildInitialPresetSelection, getStarterPresets } from '@/utils/starterPresets';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type MouseEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import clsx from 'clsx';
import { flushSaveConfig, useAppStore } from '@/stores/appStore';
import { ModalPortal, useModalFocusTrap } from '@/components/ui/Modal';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { GAME_ICONS } from '@/assets/gameIcons';
import {
  CURRENT_CONSENT_POLICY_VERSION,
  getOfflineLegalDocuments,
  resolveLegalDocLink,
  type LegalDocId,
} from '@/assets/legalDocs';
import { openAnnouncementExternalLink } from '@/components/announcement';
import { markdownToHtml } from '@/services/contentResolver';
import { getInterfaceLangKey } from '@/i18n';
import { maaService } from '@/services/maaService';
import { syncDisplayProfile } from '@/services/displayProfileService';
import { buildDesktopWindowControllerConfig } from '@/utils/controller';
import { isLinuxOS, isTauri } from '@/utils/paths';
import {
  calculateMinReadSeconds,
  isConfirmationPhraseMatched,
} from '@/types/announcement';
import type { ConsentTelemetryChoices } from '@/types/config';
import {
  autoReconnectAttempted,
  startGlobalCallbackListener,
  waitForCtrlResult,
} from './connection';
import type { Win32Window } from '@/types/maa';
import type { PresetItem } from '@/types/interface';

/** Raise this and SETUP_VERSION in useAppBindings.ts when the notice/policy changes materially. */
export const SETUP_VERSION = 2;
export const CONSENT_MIN_READ_FLOOR_SECONDS = 20;
export const CONSENT_MIN_READ_MAX_SECONDS = 30;
const REPO_URL = 'https://github.com/architect9331/MaaPetit';
const CONTACT_URL = 'https://github.com/architect9331/MaaPetit#%E4%BA%A4%E6%B5%81%E4%B8%8E%E5%8F%8D%E9%A6%88';
const WIZARD_TEMP_IDS_STORAGE_KEY = 'maapetit-first-run-wizard-ids';

function readPersistedWizardIds(): string[] {
  try {
    const raw = window.localStorage.getItem(WIZARD_TEMP_IDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writePersistedWizardIds(ids: string[]): void {
  try {
    if (ids.length === 0) {
      window.localStorage.removeItem(WIZARD_TEMP_IDS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(WIZARD_TEMP_IDS_STORAGE_KEY, JSON.stringify(ids));
    }
  } catch {
    // ignore storage errors
  }
}
const EMPTY_WINDOWS: Win32Window[] = [];
const EMPTY_PRESETS: PresetItem[] = [];

type WizardStep = 'notice' | 'telemetry' | 'presets' | 'connect';

export interface FirstRunSetupProps {
  /** Optional override for automated tests; production uses content-calibrated duration (>= 20s). */
  minReadSecondsOverride?: number;
}

function resolvePresetBundledIcon(preset: PresetItem): string {
  const name = preset.name.toLowerCase();
  const icon = preset.icon?.toLowerCase();
  if (name.includes('daily') || icon === 'gift') return GAME_ICONS.gift;
  if (name === 'coastalfishing') return GAME_ICONS.shell;
  if (name.includes('bazaar') || name.includes('bridge')) return GAME_ICONS.starsea;
  if (name.includes('fish') || icon === 'fish' || icon === 'compass') return GAME_ICONS.fish;
  if (name.includes('cook')) return GAME_ICONS.dish;
  if (name.includes('crop') || name.includes('market')) return GAME_ICONS.wheat;
  if (name.includes('flower')) return GAME_ICONS.flower;
  return GAME_ICONS.plan;
}

export function FirstRunSetup({ minReadSecondsOverride }: FirstRunSetupProps = {}) {
  const { t } = useTranslation();
  const newUser = useAppStore((state) => !state.onboardingCompleted);
  const setSetupVersion = useAppStore((state) => state.setSetupVersion);
  const setConsentRecord = useAppStore((state) => state.setConsentRecord);
  const setHelpImproveSoftware = useAppStore((state) => state.setHelpImproveSoftware);
  const setHelpImproveUsageTelemetry = useAppStore((state) => state.setHelpImproveUsageTelemetry);
  const setHelpImproveCoastalSamples = useAppStore((state) => state.setHelpImproveCoastalSamples);
  const projectInterface = useAppStore((state) => state.projectInterface);
  const language = useAppStore((state) => state.language);
  const resolveI18nText = useAppStore((state) => state.resolveI18nText);
  const cachedWin32Windows = useAppStore((state) => state.cachedWin32Windows) ?? EMPTY_WINDOWS;
  const setCachedWin32Windows = useAppStore((state) => state.setCachedWin32Windows);
  const hdrCaptureMode = useAppStore((state) => state.hdrCaptureMode);
  const hdrBrightness = useAppStore((state) => state.hdrBrightness);
  const backendOS = useAppStore((state) => state.backendOS);

  const presets = useMemo(
    () => getStarterPresets(projectInterface?.preset ?? EMPTY_PRESETS),
    [projectInterface],
  );
  const langKey = getInterfaceLangKey(language);

  const legalDocs = useMemo(() => getOfflineLegalDocuments(language), [language]);
  const requiredReadSeconds = useMemo(() => {
    if (typeof minReadSecondsOverride === 'number' && Number.isFinite(minReadSecondsOverride)) {
      return Math.max(0, Math.round(minReadSecondsOverride));
    }
    const combinedContent = [
      t('firstRun.freeNoticeBody'),
      ...legalDocs.map((doc) => doc.markdown),
    ].join('\n');
    return calculateMinReadSeconds(combinedContent, {
      floorSeconds: CONSENT_MIN_READ_FLOOR_SECONDS,
      maxSeconds: CONSENT_MIN_READ_MAX_SECONDS,
      charsPerSecond: 300,
    });
  }, [legalDocs, minReadSecondsOverride, t]);

  const steps: WizardStep[] = useMemo(() => {
    if (!newUser) return ['notice', 'telemetry'];
    return presets.length > 0
      ? ['notice', 'telemetry', 'presets', 'connect']
      : ['notice', 'telemetry', 'connect'];
  }, [newUser, presets.length]);

  const panelRef = useRef<HTMLDivElement>(null);
  const legalScrollRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<WizardStep>('notice');
  const [activeDocTab, setActiveDocTab] = useState<LegalDocId>('user-agreement');
  const [remainingSeconds, setRemainingSeconds] = useState<number>(requiredReadSeconds);
  const [acceptedAgreement, setAcceptedAgreement] = useState(false);
  const [acceptedRisk, setAcceptedRisk] = useState(false);
  const [readPrivacy, setReadPrivacy] = useState(false);
  const [pledgeInput, setPledgeInput] = useState('');
  const [pasteBlocked, setPasteBlocked] = useState(false);
  // Page 2 optional telemetry choices: strictly OFF by default (never inherit legacy true).
  const [optDiagnostics, setOptDiagnostics] = useState(false);
  const [optUsageTelemetry, setOptUsageTelemetry] = useState(false);
  const [optCoastalSamples, setOptCoastalSamples] = useState(false);
  const [chosenTelemetry, setChosenTelemetry] = useState<ConsentTelemetryChoices>({
    diagnostics: false,
    usageTelemetry: false,
    coastalSamples: false,
  });
  const [selectedPresets, setSelectedPresets] = useState<Record<string, boolean>>(() =>
    buildInitialPresetSelection(presets),
  );
  const [skipPresetSelection, setSkipPresetSelection] = useState(false);
  const [detectedWindows, setDetectedWindows] = useState<Win32Window[]>(() => cachedWin32Windows);
  const [selectedHandle, setSelectedHandle] = useState<number | null>(
    () => cachedWin32Windows[0]?.handle ?? null,
  );
  const [scanning, setScanning] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [logoError, setLogoError] = useState(false);

  // Track instances created by this wizard (persisted across failed-connect restarts until setup finishes)
  const wizardCreatedIdsRef = useRef<string[]>(readPersistedWizardIds());
  const appliedSelectionSigRef = useRef<string | null>(null);

  useModalFocusTrap({ containerRef: panelRef, initialFocusRef: panelRef, onEscape: () => {} });

  // Countdown timer for mandatory reading period (>= 20s in production)
  useEffect(() => {
    if (remainingSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [remainingSeconds]);

  const activeLegalDoc = useMemo(
    () => legalDocs.find((doc) => doc.id === activeDocTab) ?? legalDocs[0],
    [legalDocs, activeDocTab],
  );
  const activeLegalHtml = useMemo(
    () => markdownToHtml(activeLegalDoc?.markdown ?? ''),
    [activeLegalDoc],
  );
  const requiredPledge = t('firstRun.consentPledgePhrase');
  const pledgeMatched = isConfirmationPhraseMatched(pledgeInput, requiredPledge);
  const canConfirmNotice =
    remainingSeconds === 0 &&
    acceptedAgreement &&
    acceptedRisk &&
    readPrivacy &&
    pledgeMatched;
  const readingProgressPercent =
    requiredReadSeconds > 0
      ? Math.min(
          100,
          Math.max(0, Math.round(((requiredReadSeconds - remainingSeconds) / requiredReadSeconds) * 100)),
        )
      : 100;

  // Sync selection map if presets load after mount
  useEffect(() => {
    if (presets.length === 0) return;
    setSelectedPresets((prev) => {
      if (Object.keys(prev).length > 0) return prev;
      return buildInitialPresetSelection(presets);
    });
  }, [presets]);

  const win32Controller = useMemo(
    () => projectInterface?.controller?.find((c) => c.type === 'Win32'),
    [projectInterface],
  );

  /**
   * Linux 走另一套控制器（Gamescope / Portal），没有可枚举的 Win32 窗口。
   *
   * 原来的引导第三步只认 `type === 'Win32'`，Linux 上 `win32Controller` 恒为 undefined，
   * 于是下拉框永远显示「未检测到运行中的游戏窗口」，点「开始」又只会静默 `finish(true)` ——
   * 用户拿不到任何指引。这里按平台换掉这一步的内容。
   */
  const linuxControllers = useMemo(
    () => (projectInterface?.controller ?? []).filter((c) => c.type === 'Linux'),
    [projectInterface],
  );
  const isLinuxPlatform = isLinuxOS(backendOS);
  const linuxConnectStep = isLinuxPlatform && linuxControllers.length > 0;

  const selectedWindow = useMemo(
    () => detectedWindows.find((w) => w.handle === selectedHandle) ?? null,
    [detectedWindows, selectedHandle],
  );

  const selectedPresetList = useMemo(
    () => (skipPresetSelection ? [] : presets.filter((preset) => Boolean(selectedPresets[preset.name]))),
    [presets, selectedPresets, skipPresetSelection],
  );

  const scanWindows = useCallback(async () => {
    setScanning(true);
    setConnectError(null);
    try {
      const windows = await maaService.findWin32Windows(
        win32Controller?.win32?.class_regex,
        win32Controller?.win32?.window_regex,
        true,
      );
      setDetectedWindows(windows);
      setCachedWin32Windows(windows);
      if (windows.length > 0) {
        setSelectedHandle((prev) =>
          prev && windows.some((w) => w.handle === prev) ? prev : windows[0].handle,
        );
      } else {
        setSelectedHandle(null);
      }
    } catch {
      // Keep cached or empty list when backend is unavailable (e.g. Web preview)
    } finally {
      setScanning(false);
    }
  }, [setCachedWin32Windows, win32Controller]);

  useEffect(() => {
    // Linux 上没有 Win32 窗口可扫，触发扫描只会拿到空列表并刷一条无意义请求。
    if (linuxConnectStep) return;
    if (step === 'connect' && detectedWindows.length === 0) {
      void scanWindows();
    }
  }, [step, detectedWindows.length, scanWindows, linuxConnectStep]);

  /** Materialize the user's chosen starter preset instances (or 1 blank 0-task instance if none selected / skipped). */
  const ensureStarterInstances = useCallback(() => {
    const state = useAppStore.getState();
    const wizardIds = wizardCreatedIdsRef.current;
    const hasPreExistingInstances = state.instances.some((item) => !wizardIds.includes(item.id));

    if (!newUser || hasPreExistingInstances) {
      return state.instances.find((item) => item.id === state.activeInstanceId) ?? state.instances[0] ?? null;
    }

    const chosenPresets = skipPresetSelection
      ? []
      : presets.filter((preset) => Boolean(selectedPresets[preset.name]));
    const selectionSig = chosenPresets.map((p) => p.name).join(',');

    if (appliedSelectionSigRef.current === selectionSig && state.instances.length > 0) {
      return state.instances.find((item) => item.id === state.activeInstanceId) ?? state.instances[0] ?? null;
    }

    // Replace any wizard-created temporary instances from an earlier failed connect attempt
    if (wizardIds.length > 0) {
      const staleSet = new Set(wizardIds);
      for (const oldId of wizardIds) {
        void maaService.destroyInstance(oldId).catch(() => {});
      }
      useAppStore.setState((s) => ({
        instances: s.instances.filter((item) => !staleSet.has(item.id)),
        activeInstanceId: null,
        nextInstanceNumber: 1,
      }));
      wizardCreatedIdsRef.current = [];
      writePersistedWizardIds([]);
    }

    const freshState = useAppStore.getState();
    const createdIds: string[] = [];

    if (chosenPresets.length > 0) {
      for (const preset of chosenPresets) {
        const label = freshState.resolveI18nText(preset.label, langKey) || preset.name;
        const instanceId = freshState.createInstance(label, true, { blank: true });
        freshState.applyPreset(instanceId, preset.name);
        createdIds.push(instanceId);
      }
    } else {
      // Unchecked all presets or clicked "Choose Later" -> create exactly 1 blank 0-task instance
      const blankId = freshState.createInstance(t('instance.defaultName'), false, { blank: true });
      createdIds.push(blankId);
    }

    if (createdIds[0]) {
      freshState.setActiveInstance(createdIds[0]);
    }
    freshState.setPresetInitialized(true);
    wizardCreatedIdsRef.current = createdIds;
    writePersistedWizardIds(createdIds);
    appliedSelectionSigRef.current = selectionSig;

    const afterState = useAppStore.getState();
    return afterState.instances.find((item) => item.id === createdIds[0]) ?? afterState.instances[0] ?? null;
  }, [langKey, newUser, presets, selectedPresets, skipPresetSelection, t]);

  const finish = useCallback(
    (applyPresets = true, telemetryOverride?: ConsentTelemetryChoices) => {
      const finalTelemetry = telemetryOverride ?? chosenTelemetry;
      if (applyPresets) {
        ensureStarterInstances();
      }
      writePersistedWizardIds([]);
      setConsentRecord({
        policyVersion: CURRENT_CONSENT_POLICY_VERSION,
        confirmedAt: new Date().toISOString(),
        typedPledge: pledgeInput.trim(),
        telemetry: finalTelemetry,
      });
      setHelpImproveSoftware(finalTelemetry.diagnostics);
      setHelpImproveUsageTelemetry(finalTelemetry.usageTelemetry);
      setHelpImproveCoastalSamples(finalTelemetry.coastalSamples);
      setSetupVersion(SETUP_VERSION);
      if (isTauri()) {
        flushSaveConfig();
      }
    },
    [
      chosenTelemetry,
      ensureStarterInstances,
      pledgeInput,
      setConsentRecord,
      setHelpImproveCoastalSamples,
      setHelpImproveSoftware,
      setHelpImproveUsageTelemetry,
      setSetupVersion,
    ],
  );

  const handleCompleteTelemetryStep = useCallback(
    (telemetry: ConsentTelemetryChoices) => {
      setChosenTelemetry(telemetry);
      if (!newUser) {
        finish(false, telemetry);
      } else {
        setStep(presets.length > 0 ? 'presets' : 'connect');
      }
    },
    [finish, newUser, presets.length],
  );

  const handleDeclineAndExit = useCallback(() => {
    if (isTauri()) {
      void import('@tauri-apps/api/window')
        .then(({ getCurrentWindow }) => getCurrentWindow().close())
        .catch(() => {
          window.close();
        });
    } else {
      window.close();
    }
  }, []);

  const handleLegalProseClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest('a');
    const href = anchor?.getAttribute('href');
    if (!href) return;
    const docId = resolveLegalDocLink(href);
    if (docId) {
      event.preventDefault();
      setActiveDocTab(docId);
      legalScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (/^https?:\/\//i.test(href)) {
      event.preventDefault();
      openAnnouncementExternalLink(href);
    }
  }, []);

  const handlePledgePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    setPasteBlocked(true);
  };

  const handlePledgeDrop = (event: DragEvent<HTMLInputElement>) => {
    event.preventDefault();
    setPasteBlocked(true);
  };

  const handleConnectAndStart = useCallback(async () => {
    const instance = ensureStarterInstances();
    const state = useAppStore.getState();

    if (!selectedWindow || !instance || !win32Controller) {
      finish(true);
      return;
    }

    setConnecting(true);
    setConnectError(null);
    const deviceName = selectedWindow.window_name || selectedWindow.class_name;
    // Prevent persistent ConnectionPanel from racing a duplicate auto-reconnect
    autoReconnectAttempted.add(instance.id);
    state.setSelectedController(instance.id, win32Controller.name);
    state.setInstanceConnectionStatus(instance.id, 'Connecting');

    try {
      try {
        await maaService.getVersion();
      } catch {
        await maaService.init();
      }
      await maaService.createInstance(instance.id).catch(() => {});

      const desktopConfig = buildDesktopWindowControllerConfig(
        win32Controller,
        selectedWindow.handle,
        { mode: hdrCaptureMode, brightness: hdrBrightness },
      );
      if (!desktopConfig) {
        throw new Error(t('controller.selectWindow'));
      }
      await startGlobalCallbackListener();
      const ctrlId = await maaService.connectController(instance.id, desktopConfig);
      state.registerCtrlIdName(instance.id, ctrlId, deviceName, 'window');
      const result = await waitForCtrlResult(ctrlId);
      if (result === 'succeeded') {
        await syncDisplayProfile(instance.id);
        state.setInstanceSavedDevice(instance.id, {
          ...instance.savedDevice,
          windowName: selectedWindow.window_name,
        });
        state.setInstanceConnectionStatus(instance.id, 'Connected');
        finish(true);
      } else {
        state.setInstanceConnectionStatus(instance.id, 'Disconnected');
        setConnectError(t('controller.connectionFailed'));
      }
    } catch (err) {
      state.setInstanceConnectionStatus(instance.id, 'Disconnected');
      setConnectError(err instanceof Error ? err.message : t('controller.connectionFailed'));
    } finally {
      setConnecting(false);
    }
  }, [ensureStarterInstances, finish, hdrBrightness, hdrCaptureMode, selectedWindow, t, win32Controller]);

  const openRepo = () => openAnnouncementExternalLink(REPO_URL);
  const openContact = () => openAnnouncementExternalLink(CONTACT_URL);

  const stepLabels = steps.map((s) => {
    if (s === 'notice') return t('firstRun.stepConsent');
    if (s === 'telemetry') return t('firstRun.stepTelemetry');
    if (s === 'presets') return t('firstRun.stepSelectPresets', '选择初始自动流');
    return t('firstRun.stepConnectWindow', '检测并连接窗口');
  });
  const currentStepIdx = Math.max(0, steps.indexOf(step));

  const hdrStatusLabel =
    hdrCaptureMode === 'off'
      ? t('firstRun.hdrOff', '已关闭')
      : hdrCaptureMode === 'force'
        ? t('firstRun.hdrForce', '强制补偿')
        : t('firstRun.hdrAuto', '自动补偿');
  const hdrDescription =
    hdrCaptureMode === 'off'
      ? t('firstRun.hdrOffDesc', '当前未启用 HDR 亮度补偿；若系统开启了 HDR，可在「设置 › 游戏画面与引擎」调整')
      : hdrCaptureMode === 'force'
        ? t('firstRun.hdrForceDesc', '已强制开启 HDR 亮度补偿，若画面过亮可在「设置 › 游戏画面与引擎」调整')
        : t('firstRun.hdrAutoDesc', '已启用自动亮度补偿，若识别异常可在「设置 › 游戏画面与引擎」调整');
  const hdrIsWarn = hdrCaptureMode !== 'off';

  return (
    <ModalPortal>
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="first-run-title"
        data-mp-blocking-modal="true"
        className="mp-startup-screen fixed inset-0 z-[150] flex items-center justify-center p-3 sm:p-4 lg:p-6"
        style={{ backgroundColor: 'var(--color-bg-panel)' }}
      >
        <TitleBar />
        <div
          className="mxu-overlay-surface flex flex-col w-full max-w-[760px] max-h-full rounded-xl border border-border bg-bg-primary shadow-2xl overflow-hidden outline-none focus:outline-none"
        >
          <div
            data-testid="first-run-scroll-body"
            className="flex-1 min-h-0 overflow-y-auto px-5 pt-4 pb-3 sm:px-7 sm:pt-5 sm:pb-4 flex flex-col gap-3.5"
          >
            {/* Top Stepper */}
            <div className="flex items-center flex-wrap gap-x-3 gap-y-1 text-xs text-text-muted tabular-nums">
              {stepLabels.map((label, idx) => {
                const isDone = idx < currentStepIdx;
                const isActive = idx === currentStepIdx;
                return (
                  <div key={label} className="inline-flex items-center gap-3">
                    {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-text-muted/70" />}
                    <span
                      className={clsx(
                        'inline-flex items-center gap-1.5',
                        isActive && 'text-text-primary font-semibold',
                        isDone && 'text-text-secondary',
                      )}
                    >
                      <span
                        className={clsx(
                          'w-5 h-5 rounded-full text-xs inline-flex items-center justify-center border shrink-0',
                          isActive
                            ? 'bg-accent border-accent text-on-accent'
                            : isDone
                              ? 'bg-accent/12 border-accent text-accent'
                              : 'border-border-strong text-text-muted',
                        )}
                      >
                        {isDone ? <Check className="w-3 h-3" /> : idx + 1}
                      </span>
                      <span>{label}</span>
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Step 1: Anti-Resale Notice + Offline Legal Docs + 3 Checkboxes + Mandatory Countdown + Typed Pledge */}
            {step === 'notice' && (
              <>
                <div
                  className="shrink-0 flex items-center justify-between gap-4 rounded-xl px-4 py-3 sm:px-5 sm:py-3.5 border"
                  style={{
                    background: 'var(--mp-hero-bg)',
                    borderColor: 'var(--mp-hero-border)',
                  }}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-lg border border-bg-secondary bg-bg-secondary overflow-hidden shrink-0 flex items-center justify-center">
                      {!logoError ? (
                        <img
                          src="/favicon.png"
                          alt="MaaPetit"
                          className="w-full h-full object-cover"
                          onError={() => setLogoError(true)}
                        />
                      ) : (
                        <Sparkles className="w-5 h-5 text-accent" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h1
                          id="first-run-title"
                          className="text-title leading-tight font-semibold text-text-primary"
                        >
                          {t('firstRun.consentHeroTitle')}
                        </h1>
                        <span className="px-2 py-0.5 rounded-md bg-accent/15 text-accent font-mono text-caption font-medium">
                          {t('firstRun.consentVersionBadge', {
                            version: CURRENT_CONSENT_POLICY_VERSION,
                          })}
                        </span>
                      </div>
                      <p className="text-xs text-text-secondary mt-0.5 leading-relaxed">
                        {t('firstRun.consentHeroSubtitle')}
                      </p>
                    </div>
                  </div>
                  <img
                    src={GAME_ICONS.homeWorld}
                    alt=""
                    aria-hidden="true"
                    className="hidden sm:block w-[62px] h-[52px] object-contain shrink-0 select-none"
                  />
                </div>

                {/* Reading countdown progress bar */}
                {requiredReadSeconds > 0 && (
                  <div className="shrink-0 space-y-1">
                    <div className="flex items-center justify-between text-xs tabular-nums">
                      <span
                        className={clsx(
                          'inline-flex items-center gap-1.5 font-medium',
                          remainingSeconds > 0 ? 'text-warning' : 'text-success',
                        )}
                      >
                        {remainingSeconds > 0 ? (
                          <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        )}
                        <span>
                          {remainingSeconds > 0
                            ? t('firstRun.consentReadingProgress', { seconds: remainingSeconds })
                            : t('firstRun.consentReadingReady')}
                        </span>
                      </span>
                      <span className="text-text-muted">{readingProgressPercent}%</span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-bg-tertiary overflow-hidden">
                      <div
                        className={clsx(
                          'h-full rounded-full transition-all duration-300',
                          remainingSeconds > 0 ? 'bg-warning' : 'bg-success',
                        )}
                        style={{ width: `${readingProgressPercent}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Merged Free & Open-Source Anti-Resale Statement */}
                <div className="shrink-0 rounded-lg border border-error/30 bg-error/6 px-4 py-2.5 flex flex-col gap-1 text-xs leading-relaxed text-text-primary">
                  <div className="text-reading font-semibold text-error flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{t('firstRun.freeNoticeTitle')}</span>
                  </div>
                  <p>{t('firstRun.freeNoticeBody')}</p>
                  <p className="text-text-secondary">{t('firstRun.freeNoticeMirrorNote')}</p>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5">
                    <button
                      type="button"
                      onClick={openRepo}
                      className="inline-flex items-center gap-1 text-accent font-semibold hover:underline"
                    >
                      <span>{t('firstRun.githubRepo', 'GitHub 官方仓库')}</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-text-secondary font-medium tabular-nums">
                      {t(
                        'firstRun.qqGroup',
                        '官方 QQ 群：1131051992 / 1139251633 / 1129074063 / 1140330401 / 633120135',
                      )}
                    </span>
                  </div>
                </div>

                {/* Offline Tabbed Legal Document Viewer */}
                <div className="shrink-0 rounded-lg border border-border bg-bg-secondary overflow-hidden flex flex-col">
                  <div
                    role="tablist"
                    aria-label={t('firstRun.stepConsent')}
                    className="shrink-0 flex items-center gap-1 px-2.5 py-2 border-b border-border bg-bg-tertiary/50 flex-wrap"
                  >
                    {(
                      [
                        ['user-agreement', t('firstRun.consentTabAgreement')],
                        ['risk-disclaimer', t('firstRun.consentTabRisk')],
                        ['privacy-policy', t('firstRun.consentTabPrivacy')],
                      ] as const
                    ).map(([tabId, label]) => {
                      const active = activeDocTab === tabId;
                      return (
                        <button
                          key={tabId}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => {
                            setActiveDocTab(tabId);
                            legalScrollRef.current?.scrollTo({ top: 0 });
                          }}
                          className={clsx(
                            'px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                            active
                              ? 'bg-accent/15 text-accent border border-accent/30'
                              : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary border border-transparent',
                          )}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  <div
                    ref={legalScrollRef}
                    data-testid="first-run-legal-reader"
                    className="h-[230px] sm:h-[260px] overflow-y-auto px-4 py-3 text-xs mp-welcome-prose"
                    onClick={handleLegalProseClick}
                    dangerouslySetInnerHTML={{ __html: activeLegalHtml }}
                  />
                </div>

                {/* Three explicit unchecked consent checkboxes */}
                <div className="shrink-0 rounded-lg border border-border bg-bg-secondary px-3.5 py-2.5 space-y-2 text-xs text-text-primary">
                  <label className="flex items-start gap-2 cursor-pointer select-none leading-relaxed">
                    <input
                      type="checkbox"
                      checked={acceptedAgreement}
                      onChange={(e) => setAcceptedAgreement(e.target.checked)}
                      data-testid="consent-check-agreement"
                      className="mt-0.5 h-4 w-4 rounded cursor-pointer shrink-0"
                    />
                    <span>{t('firstRun.consentCheckAgreement')}</span>
                  </label>
                  <label className="flex items-start gap-2 cursor-pointer select-none leading-relaxed">
                    <input
                      type="checkbox"
                      checked={acceptedRisk}
                      onChange={(e) => setAcceptedRisk(e.target.checked)}
                      data-testid="consent-check-risk"
                      className="mt-0.5 h-4 w-4 rounded cursor-pointer shrink-0"
                    />
                    <span>{t('firstRun.consentCheckRisk')}</span>
                  </label>
                  <label className="flex items-start gap-2 cursor-pointer select-none leading-relaxed">
                    <input
                      type="checkbox"
                      checked={readPrivacy}
                      onChange={(e) => setReadPrivacy(e.target.checked)}
                      data-testid="consent-check-privacy"
                      className="mt-0.5 h-4 w-4 rounded cursor-pointer shrink-0"
                    />
                    <span>{t('firstRun.consentCheckPrivacy')}</span>
                  </label>
                </div>

                {/* Manual typed commitment pledge */}
                <div className="shrink-0 rounded-lg border border-border bg-bg-secondary px-3.5 py-2.5 space-y-2">
                  <div className="text-xs font-medium text-text-primary">
                    {t('firstRun.consentPledgePrompt')}
                  </div>
                  <div
                    data-testid="consent-pledge-target"
                    className="rounded-md border border-warning/30 bg-warning/8 px-3 py-1.5 text-xs font-semibold text-text-primary select-none leading-relaxed"
                  >
                    {requiredPledge}
                  </div>
                  <input
                    type="text"
                    value={pledgeInput}
                    onChange={(e) => {
                      setPledgeInput(e.target.value);
                      if (pasteBlocked) setPasteBlocked(false);
                    }}
                    onPaste={handlePledgePaste}
                    onDrop={handlePledgeDrop}
                    placeholder={t('announcement.pledgePlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="consent-pledge-input"
                    className="w-full h-9 rounded-md border border-border bg-bg-primary px-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent"
                  />
                  {pasteBlocked ? (
                    <p className="text-xs text-warning">{t('announcement.pledgePasteBlocked')}</p>
                  ) : pledgeInput.trim().length > 0 && !pledgeMatched ? (
                    <p className="text-xs text-error">{t('announcement.pledgeMismatch')}</p>
                  ) : pledgeMatched ? (
                    <p className="inline-flex items-center gap-1 text-xs text-success">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{t('announcement.pledgeMatched')}</span>
                    </p>
                  ) : null}
                </div>
              </>
            )}

            {/* Step 2: Independent Optional Telemetry Consent (all OFF by default) */}
            {step === 'telemetry' && (
              <>
                <div>
                  <h1
                    id="first-run-title"
                    className="text-title leading-tight font-semibold text-text-primary"
                  >
                    {t('firstRun.telemetryTitle')}
                  </h1>
                  <p className="text-body text-text-secondary mt-1 leading-relaxed">
                    {t('firstRun.telemetrySubtitle')}
                  </p>
                </div>

                <div className="rounded-lg border border-border bg-bg-secondary px-4 py-2.5 text-xs leading-relaxed text-text-secondary">
                  {t('firstRun.telemetryRetentionNote')}
                </div>

                <div className="space-y-2.5">
                  <label
                    className={clsx(
                      'flex items-start gap-3 rounded-lg border px-4 py-3 cursor-pointer transition-colors',
                      optDiagnostics
                        ? 'border-accent bg-accent/[0.06]'
                        : 'border-border bg-bg-secondary hover:bg-bg-hover/60',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={optDiagnostics}
                      onChange={(e) => setOptDiagnostics(e.target.checked)}
                      data-testid="telemetry-opt-diagnostics"
                      className="mt-0.5 h-4 w-4 rounded cursor-pointer shrink-0"
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block text-sm font-semibold text-text-primary">
                        {t('firstRun.telemetryDiagTitle')}
                      </span>
                      <span className="block text-xs leading-relaxed text-text-secondary">
                        {t('firstRun.telemetryDiagDesc')}
                      </span>
                    </span>
                  </label>

                  <label
                    className={clsx(
                      'flex items-start gap-3 rounded-lg border px-4 py-3 cursor-pointer transition-colors',
                      optUsageTelemetry
                        ? 'border-accent bg-accent/[0.06]'
                        : 'border-border bg-bg-secondary hover:bg-bg-hover/60',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={optUsageTelemetry}
                      onChange={(e) => setOptUsageTelemetry(e.target.checked)}
                      data-testid="telemetry-opt-usage"
                      className="mt-0.5 h-4 w-4 rounded cursor-pointer shrink-0"
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block text-sm font-semibold text-text-primary">
                        {t('firstRun.telemetryUsageTitle')}
                      </span>
                      <span className="block text-xs leading-relaxed text-text-secondary">
                        {t('firstRun.telemetryUsageDesc')}
                      </span>
                    </span>
                  </label>

                  <label
                    className={clsx(
                      'flex items-start gap-3 rounded-lg border px-4 py-3 cursor-pointer transition-colors',
                      optCoastalSamples
                        ? 'border-accent bg-accent/[0.06]'
                        : 'border-border bg-bg-secondary hover:bg-bg-hover/60',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={optCoastalSamples}
                      onChange={(e) => setOptCoastalSamples(e.target.checked)}
                      data-testid="telemetry-opt-samples"
                      className="mt-0.5 h-4 w-4 rounded cursor-pointer shrink-0"
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block text-sm font-semibold text-text-primary">
                        {t('firstRun.telemetrySamplesTitle')}
                      </span>
                      <span className="block text-xs leading-relaxed text-text-secondary">
                        {t('firstRun.telemetrySamplesDesc')}
                      </span>
                    </span>
                  </label>
                </div>

                <div className="rounded-lg border border-warning/25 bg-warning/8 px-3.5 py-2.5 text-xs leading-relaxed text-text-secondary">
                  {t('firstRun.telemetrySpecialHint')}
                </div>
              </>
            )}

            {/* Step 2: Select Starter Preset Instances (01b) */}
            {step === 'presets' && (
              <>
                <div>
                  <h1
                    id="first-run-title"
                    className="text-title leading-tight font-semibold text-text-primary"
                  >
                    {t('firstRun.selectPresetsTitle', '选择要创建的初始自动流')}
                  </h1>
                  <p className="text-body text-text-secondary mt-1">
                    {t(
                      'firstRun.selectPresetsPrompt',
                      '勾选想使用的预设方案，每个勾选项会创建一个独立自动流；之后可随时在顶部「+」增删或新建空白自动流。',
                    )}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {presets.map((preset) => {
                    const checked = Boolean(selectedPresets[preset.name]);
                    const title = resolveI18nText(preset.label, langKey) || preset.name;
                    // 预设自带的说明（interface.json 里写的）以前在引导页被丢掉了，
                    // 新用户只看得到名字，不知道「自动做菜」到底干什么（#271）。
                    const description = resolveI18nText(preset.description, langKey);
                    const iconSrc = resolvePresetBundledIcon(preset);
                    return (
                      <label
                        key={preset.name}
                        data-mp-tooltip={description || title}
                        className={clsx(
                          'flex items-center gap-3 rounded-md border px-3.5 py-3 cursor-pointer transition-colors',
                          checked
                            ? 'border-[var(--color-accent)] bg-accent/[0.08]'
                            : 'border-border bg-bg-elevated hover:bg-bg-hover',
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setSkipPresetSelection(false);
                            setSelectedPresets((current) => ({
                              ...current,
                              [preset.name]: e.target.checked,
                            }));
                          }}
                          className="h-4 w-4 rounded shrink-0 cursor-pointer"
                        />
                        <span
                          className={clsx(
                            'mp-medallion shrink-0',
                            checked && 'ring-1 ring-accent/30',
                          )}
                        >
                          <img
                            src={iconSrc}
                            alt=""
                            aria-hidden="true"
                            className="w-[18px] h-[18px] object-contain"
                          />
                        </span>
                        <span className="flex-1 min-w-0">
                          <span
                            className={clsx(
                              'block text-sm text-text-primary truncate',
                              checked ? 'font-semibold' : 'font-medium',
                            )}
                          >
                            {title}
                          </span>
                          {description && (
                            <span className="mt-0.5 text-caption leading-snug text-text-muted line-clamp-2">
                              {description}
                            </span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                </div>

                {selectedPresetList.length === 0 && (
                  <p className="text-xs text-text-muted">
                    {t(
                      'firstRun.selectPresetsBlankHint',
                      '未勾选任何预设，完成后将为你创建 1 个空白自动流。',
                    )}
                  </p>
                )}
              </>
            )}

            {/* Step 3: Detect & Connect Window (01c) */}
            {step === 'connect' && linuxConnectStep && (
              <>
                <div>
                  <h1
                    id="first-run-title"
                    className="text-title leading-tight font-semibold text-text-primary"
                  >
                    {t('firstRun.connectTitleLinux', '连接《星布谷地》（Linux）')}
                  </h1>
                  <p className="text-body text-text-secondary mt-1">
                    {t(
                      'firstRun.connectSubtitleLinux',
                      'Linux 通过 Gamescope 或桌面门户（Portal）接管画面与输入，不走窗口枚举。',
                    )}
                  </p>
                </div>

                <div className="rounded-lg border border-border bg-bg-secondary px-4 py-3 text-body leading-[19px] text-text-secondary space-y-1.5">
                  <p className="text-reading font-semibold text-text-primary">
                    {t('firstRun.linuxHowToTitle', '进入主界面后按这个顺序连接')}
                  </p>
                  <p>1. {t('firstRun.linuxStep1', '点击底部状态栏左侧的「未连接」，展开连接面板。')}</p>
                  <p>
                    2.{' '}
                    {t(
                      'firstRun.linuxStep2',
                      '在「控制器」里选择 Gamescope（Flatpak / Steam 启动）或 Portal（桌面门户截图）。',
                    )}
                  </p>
                  <p>
                    3.{' '}
                    {t(
                      'firstRun.linuxStep3',
                      'Portal 模式首次连接会弹出屏幕捕获授权，需要允许后才能看到游戏画面。',
                    )}
                  </p>
                </div>

                <div className="rounded-lg border border-border bg-bg-secondary px-4 py-0.5 divide-y divide-border">
                  <div className="min-h-[46px] py-2 flex items-center gap-3">
                    <Info className="w-4 h-4 text-text-muted shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-reading font-medium text-text-primary">
                        {t('firstRun.linuxControllerTitle', '可用的 Linux 控制器')}
                      </div>
                      <div className="text-xs text-text-muted mt-0.5 break-words">
                        {linuxControllers.map((c) => c.name).join(' · ')}
                      </div>
                    </div>
                    <span className="text-xs text-text-muted shrink-0">
                      {t('firstRun.linuxControllerCount', {
                        count: linuxControllers.length,
                        defaultValue: '{{count}} 个',
                      })}
                    </span>
                  </div>

                  <div className="min-h-[46px] py-2 flex items-center gap-3">
                    <Info className="w-4 h-4 text-text-muted shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-reading font-medium text-text-primary">
                        {t('firstRun.linuxScreenCastTitle', '截图与输入权限')}
                      </div>
                      <div className="text-xs text-text-muted mt-0.5">
                        {t(
                          'firstRun.linuxScreenCastDesc',
                          'Wayland 下需要 xdg-desktop-portal 授权；Portal + UInput 模式还要求当前用户可读写 /dev/uinput。',
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* Step 3 (Windows / macOS)：窗口枚举 */}
            {step === 'connect' && !linuxConnectStep && (
              <>
                <div>
                  <h1
                    id="first-run-title"
                    className="text-title leading-tight font-semibold text-text-primary"
                  >
                    {t('firstRun.connectTitle', '连接《星布谷地》窗口')}
                  </h1>
                  <p className="text-body text-text-secondary mt-1">
                    {t('firstRun.connectSubtitle', '选择运行中的游戏窗口，进入主界面前核对权限与画面配置。')}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <SelectDropdown
                    align="start"
                    ariaLabel={t('controller.selectWindow')}
                    value={selectedHandle !== null ? String(selectedHandle) : ''}
                    placeholder={t(
                      'firstRun.noWindowDetected',
                      '未检测到运行中的游戏窗口（进入主界面后可随时连接）',
                    )}
                    disabled={connecting || detectedWindows.length === 0}
                    className="flex-1 min-w-0"
                    triggerClassName="!h-9 text-reading"
                    minMenuWidth={280}
                    options={detectedWindows.map((win) => ({
                      value: String(win.handle),
                      label: win.window_name
                        ? `${win.window_name}（${win.class_name}）`
                        : win.class_name,
                      description: win.window_name ? win.class_name : undefined,
                      leading: (
                        <span
                          aria-hidden="true"
                          className="inline-block w-2 h-2 rounded-full bg-success"
                        />
                      ),
                    }))}
                    onChange={(val) => {
                      const parsed = Number(val);
                      setSelectedHandle(val && Number.isFinite(parsed) ? parsed : null);
                      setConnectError(null);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void scanWindows()}
                    disabled={scanning || connecting}
                    data-mp-tooltip={t('firstRun.rescanWindows', '重新扫描窗口')}
                    aria-label={t('firstRun.rescanWindows', '重新扫描窗口')}
                    className="mp-btn mp-btn-square shrink-0"
                  >
                    <RefreshCw className={clsx('w-4 h-4', scanning && 'animate-spin')} />
                  </button>
                </div>

                {connectError && (
                  <div className="flex items-start gap-2 rounded-panel border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="leading-5">{connectError}</span>
                  </div>
                )}

                <div className="rounded-lg border border-border bg-bg-secondary px-4 py-0.5 divide-y divide-border">
                  <div className="min-h-[46px] py-2 flex items-center gap-3">
                    <Info className="w-4 h-4 text-text-muted shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-reading font-medium text-text-primary">
                        {t('firstRun.adminCheckTitle', '管理员权限')}
                      </div>
                      <div className="text-xs text-text-muted mt-0.5">
                        {t('firstRun.prepareItem3')}
                      </div>
                    </div>
                    <span className="text-xs text-text-muted shrink-0">
                      {t('firstRun.notDetected', '未检测')}
                    </span>
                  </div>

                  <div className="min-h-[46px] py-2 flex items-center gap-3">
                    <Info className="w-4 h-4 text-text-muted shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-reading font-medium text-text-primary">
                        {t('firstRun.aspectCheckTitle', '窗口画面比例')}
                      </div>
                      <div className="text-xs text-text-muted mt-0.5">
                        {t('firstRun.prepareItem1')}
                      </div>
                    </div>
                    <span className="text-xs text-text-muted tabular-nums shrink-0">
                      {t('firstRun.notDetected', '未检测')}
                    </span>
                  </div>

                  <div className="min-h-[46px] py-2 flex items-center gap-3">
                    {hdrIsWarn ? (
                      <span className="w-2 h-2 rounded-full bg-warning shrink-0 mx-1" />
                    ) : (
                      <Check className="w-4 h-4 text-success shrink-0" />
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="text-reading font-medium text-text-primary">
                        {t('firstRun.hdrCheckTitle', '系统 HDR 兼容')}
                      </div>
                      <div className="text-xs text-text-muted mt-0.5">{hdrDescription}</div>
                    </div>
                    <span
                      className={clsx(
                        'text-xs shrink-0',
                        hdrIsWarn ? 'text-warning font-medium' : 'text-text-muted',
                      )}
                    >
                      {hdrStatusLabel}
                    </span>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Pinned Footer (always visible without scrolling) */}
          <div className="shrink-0 px-5 py-3 sm:px-7 sm:py-3.5 border-t border-border bg-bg-primary">
            {step === 'notice' && (
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={handleDeclineAndExit}
                    className="mp-btn mp-btn-ghost text-text-secondary hover:text-error"
                  >
                    {t('firstRun.consentDeclineExit')}
                  </button>
                  <button
                    type="button"
                    onClick={openContact}
                    className="mp-btn mp-btn-ghost text-text-secondary"
                  >
                    <span>{t('firstRun.consentContactTeam')}</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex items-center gap-3 flex-wrap justify-end">
                  {!canConfirmNotice && (
                    <span className="text-caption text-text-muted hidden md:inline">
                      {t('firstRun.consentCompleteHint')}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={!canConfirmNotice}
                    onClick={() => setStep('telemetry')}
                    data-testid="consent-confirm-btn"
                    className="mp-btn mp-btn-primary px-[20px] shrink-0 tabular-nums disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {remainingSeconds > 0
                      ? t('announcement.countdownConfirm', {
                          label: t('firstRun.consentConfirmContinue'),
                          seconds: remainingSeconds,
                        })
                      : t('firstRun.consentConfirmContinue')}
                  </button>
                </div>
              </div>
            )}

            {step === 'telemetry' && (
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <button
                  type="button"
                  onClick={() => setStep('notice')}
                  className="mp-btn mp-btn-ghost"
                >
                  {t('firstRun.telemetryBackToNotice')}
                </button>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() =>
                      handleCompleteTelemetryStep({
                        diagnostics: false,
                        usageTelemetry: false,
                        coastalSamples: false,
                      })
                    }
                    data-testid="telemetry-decline-all-btn"
                    className="mp-btn px-4 border border-border-strong bg-bg-secondary hover:bg-bg-hover text-text-primary font-medium"
                  >
                    {t('firstRun.telemetryDeclineAll')}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleCompleteTelemetryStep({
                        diagnostics: optDiagnostics,
                        usageTelemetry: optUsageTelemetry,
                        coastalSamples: optCoastalSamples,
                      })
                    }
                    data-testid="telemetry-save-btn"
                    className="mp-btn mp-btn-primary px-4 font-medium"
                  >
                    {t('firstRun.telemetrySaveSelected')}
                  </button>
                </div>
              </div>
            )}

            {step === 'presets' && (
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setStep('telemetry')}
                  className="mp-btn mp-btn-ghost"
                >
                  {t('firstRun.prev')}
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSkipPresetSelection(true);
                      setStep('connect');
                    }}
                    className="mp-btn mp-btn-ghost"
                  >
                    {t('firstRun.chooseLater', '稍后再选')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSkipPresetSelection(false);
                      setStep('connect');
                    }}
                    className="mp-btn mp-btn-primary px-[22px]"
                  >
                    {t('firstRun.next')}
                  </button>
                </div>
              </div>
            )}

            {step === 'connect' && (
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={connecting}
                  onClick={() => setStep(presets.length > 0 ? 'presets' : 'telemetry')}
                  className="mp-btn mp-btn-ghost"
                >
                  {t('firstRun.prev')}
                </button>
                <div className="flex items-center gap-2">
                  {linuxConnectStep ? (
                    // Linux 无法在这一步完成连接，只有一个诚实的出口：进主界面自己连。
                    <button
                      type="button"
                      onClick={() => finish(true)}
                      className="mp-btn mp-btn-primary px-[22px]"
                    >
                      <span>{t('firstRun.goToMainLinux', '进入主界面，稍后连接')}</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={connecting}
                        onClick={() => finish(true)}
                        className="mp-btn mp-btn-ghost"
                      >
                        {t('firstRun.connectLater', '稍后连接')}
                      </button>
                      <button
                        type="button"
                        disabled={connecting}
                        onClick={() => void handleConnectAndStart()}
                        className="mp-btn mp-btn-primary px-[22px]"
                      >
                        {connecting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>
                          {connecting
                            ? t('controller.connecting')
                            : connectError
                              ? t('vcredist.retry', '重试')
                              : t('firstRun.start')}
                        </span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
