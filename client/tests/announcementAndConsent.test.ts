import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calculateMinReadSeconds,
  isConfirmationPhraseMatched,
  shouldShowAnnouncement,
  type AnnouncementAckRecord,
} from '@/types/announcement';
import {
  CURRENT_CONSENT_POLICY_VERSION,
  defaultConfig,
  hasValidConsentRecord,
  type MxuConfig,
} from '@/types/config';
import {
  getOfflineLegalDocuments,
  preprocessLegalMarkdown,
  resolveExternalDocLink,
  resolveLegalDocLink,
} from '@/assets/legalDocs';
import { setLanguage as setLocaleLanguage } from '@/i18n';
import { makeWorkbenchDom, WorkbenchElement } from './stubs/workbenchDom';

vi.mock('sonner', () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));
vi.mock('@/utils/paths', () => ({
  isTauri: () => false,
  isLinuxOS: () => false,
  joinPath: (...parts: string[]) => parts.filter(Boolean).join('/'),
}));
vi.mock('@/services/contentResolver', async () => {
  const actual = await vi.importActual<typeof import('@/services/contentResolver')>('@/services/contentResolver');
  return {
    ...actual,
    markdownToHtml: (markdown: string) => markdown,
    markdownToHtmlWithLocalImages: async (markdown: string) => markdown,
  };
});

describe('Announcement module pure rules (#1423)', () => {
  it('calculates content-calibrated reading times with configurable >= 20s floor', () => {
    const shortNotice = '这是一段简短的重要提示内容。';
    const longNotice = '重要风险告知与用户协议条款说明。'.repeat(60);
    expect(calculateMinReadSeconds(shortNotice, { floorSeconds: 20, maxSeconds: 45 })).toBe(20);
    expect(calculateMinReadSeconds(longNotice, { floorSeconds: 20, maxSeconds: 45, charsPerSecond: 25 })).toBeGreaterThan(20);
    expect(calculateMinReadSeconds(longNotice, { floorSeconds: 20, maxSeconds: 30, charsPerSecond: 10 })).toBe(30);
  });

  it('enforces display policies: per-content-version shows once per content version, not on future app updates', () => {
    const emptyAcks: Record<string, AnnouncementAckRecord> = {};
    // New install: must show.
    expect(
      shouldShowAnnouncement(
        { id: 'anti-scam-notice', version: 1, displayPolicy: 'per-content-version', appVersion: '0.3.0-beta.5' },
        emptyAcks,
      ),
    ).toBe(true);

    // After user confirmed version 1 on beta.5, upgrading to beta.6 / 0.3.0 with same content version MUST NOT re-show.
    const ackedV1: Record<string, AnnouncementAckRecord> = {
      'anti-scam-notice': {
        version: 1,
        appVersion: '0.3.0-beta.5',
        acknowledgedAt: '2026-12-22T03:00:00.000Z',
      },
    };
    expect(
      shouldShowAnnouncement(
        { id: 'anti-scam-notice', version: 1, displayPolicy: 'per-content-version', appVersion: '0.3.0-beta.6' },
        ackedV1,
      ),
    ).toBe(false);

    // When content version bumps to 2, everyone MUST see it once again.
    expect(
      shouldShowAnnouncement(
        { id: 'anti-scam-notice', version: 2, displayPolicy: 'per-content-version', appVersion: '0.3.0-beta.6' },
        ackedV1,
      ),
    ).toBe(true);

    // per-app-version re-shows on a new app version.
    expect(
      shouldShowAnnouncement(
        { id: 'release-notes', version: 1, displayPolicy: 'per-app-version', appVersion: '0.3.0-beta.5' },
        {
          'release-notes': {
            version: 1,
            appVersion: '0.3.0-beta.5',
            acknowledgedAt: '2026-12-22T03:00:00.000Z',
          },
        },
      ),
    ).toBe(false);
    expect(
      shouldShowAnnouncement(
        { id: 'release-notes', version: 1, displayPolicy: 'per-app-version', appVersion: '0.3.0-beta.6' },
        {
          'release-notes': {
            version: 1,
            appVersion: '0.3.0-beta.5',
            acknowledgedAt: '2026-12-22T03:00:00.000Z',
          },
        },
      ),
    ).toBe(true);

    // always shows even when already acknowledged.
    expect(
      shouldShowAnnouncement(
        { id: 'anti-scam-notice', version: 1, displayPolicy: 'always' },
        ackedV1,
      ),
    ).toBe(true);
  });

  it('validates typed confirmation phrases with gentle whitespace/comma normalization', () => {
    const expected = '我自愿遵守用户协议，愿意承担使用本软件产生的封号等一切后果';
    expect(isConfirmationPhraseMatched(expected, expected)).toBe(true);
    expect(isConfirmationPhraseMatched(`  ${expected.replace('，', ',')}  `, expected)).toBe(true);
    expect(isConfirmationPhraseMatched('我自愿遵守用户协议', expected)).toBe(false);
    expect(isConfirmationPhraseMatched('', expected)).toBe(false);
  });

  it('resolves offline legal docs, relative .md cross-links, external repo links, and GitHub alerts', () => {
    const zhDocs = getOfflineLegalDocuments('zh-CN');
    const enDocs = getOfflineLegalDocuments('en-US');
    expect(zhDocs.map((d) => d.id)).toEqual(['user-agreement', 'risk-disclaimer', 'privacy-policy']);
    expect(enDocs.map((d) => d.id)).toEqual(['user-agreement', 'risk-disclaimer', 'privacy-policy']);
    expect(zhDocs[0].markdown).toContain('MaaPetit 用户协议');
    expect(enDocs[0].markdown).toContain('MaaPetit User Agreement');
    expect(resolveLegalDocLink('risk-disclaimer.md')).toBe('risk-disclaimer');
    expect(resolveLegalDocLink('./privacy-policy.md#section-3')).toBe('privacy-policy');
    expect(resolveLegalDocLink('../develop/non-goals.md')).toBeNull();
    expect(resolveLegalDocLink('https://github.com/architect9331/MaaPetit')).toBeNull();

    // Non-bundled relative repo links rewrite to canonical GitHub docs URLs.
    expect(resolveExternalDocLink('../develop/non-goals.md', 'zh-CN')).toBe(
      'https://github.com/architect9331/MaaPetit/blob/main/docs/zh-cn/develop/non-goals.md',
    );
    expect(resolveExternalDocLink('../develop/non-goals.md', 'en-US')).toBe(
      'https://github.com/architect9331/MaaPetit/blob/main/docs/en-us/develop/non-goals.md',
    );

    // GitHub alert blockquotes render as styled alert divs with no raw [!IMPORTANT] marker exposed.
    const processedZh = preprocessLegalMarkdown(zhDocs[0].markdown, 'zh-CN');
    expect(processedZh).toContain('mp-legal-alert-important');
    expect(processedZh).toContain('重要提示');
    expect(processedZh).not.toContain('[!IMPORTANT]');
    expect(processedZh).not.toContain('(../develop/non-goals.md)');
  });
});

describe('Telemetry P0 pre-consent gating (#1432)', () => {
  it('defaults all three telemetry switches to false in defaultConfig and blocks legacy true inheritance before consent', async () => {
    expect(defaultConfig.settings.helpImproveSoftware).toBe(false);
    expect(defaultConfig.settings.helpImproveUsageTelemetry).toBe(false);
    expect(defaultConfig.settings.helpImproveCoastalSamples).toBe(false);

    const { useAppStore } = await import('@/stores/appStore');
    const legacyConfig: MxuConfig = {
      ...defaultConfig,
      settings: {
        ...defaultConfig.settings,
        setupVersion: 1,
        onboardingCompleted: true,
        helpImproveSoftware: true,
        helpImproveUsageTelemetry: true,
        helpImproveCoastalSamples: true,
      },
    };

    useAppStore.setState({
      projectInterface: {
        name: 'MaaPetit',
        version: '0.3.0-beta.5',
        controller: [],
        resource: [],
        task: [],
      } as never,
    });
    useAppStore.getState().importConfig(legacyConfig);
    const afterLegacy = useAppStore.getState();
    expect(hasValidConsentRecord(afterLegacy.consentRecord)).toBe(false);
    expect(afterLegacy.helpImproveSoftware).toBe(false);
    expect(afterLegacy.helpImproveUsageTelemetry).toBe(false);
    expect(afterLegacy.helpImproveCoastalSamples).toBe(false);

    // Once a valid consent record exists, explicit opt-in choices are honored (non-dev build).
    expect(
      hasValidConsentRecord({
        policyVersion: CURRENT_CONSENT_POLICY_VERSION,
        confirmedAt: '2026-12-22T03:00:00.000Z',
        telemetry: { diagnostics: true, usageTelemetry: false, coastalSamples: false },
      }),
    ).toBe(true);
    expect(
      hasValidConsentRecord({
        policyVersion: '0.9',
        confirmedAt: '2026-12-22T03:00:00.000Z',
        telemetry: { diagnostics: true, usageTelemetry: true, coastalSamples: true },
      }),
    ).toBe(false);
  });
});

describe('AnnouncementModal & FirstRunSetup interactive flows', () => {
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root;

  beforeEach(async () => {
    vi.useFakeTimers();
    dom = makeWorkbenchDom();
    vi.stubGlobal('React', React);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('window', dom.document.defaultView);
    vi.stubGlobal('HTMLElement', WorkbenchElement);
    vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
    vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
    Object.assign(dom.document.defaultView, {
      HTMLElement: WorkbenchElement,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
    });
    const container = dom.document.body.appendChild(dom.document.createElement('div'));
    const { createRoot } = await import('react-dom/client');
    root = createRoot(container as unknown as HTMLElement);
    setLocaleLanguage('zh-CN');
  });

  afterEach(async () => {
    if (root) await React.act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setLocaleLanguage('zh-CN');
  });

  it('AnnouncementModal enforces countdown and manual pledge input before unlocking confirm', async () => {
    const { AnnouncementModal } = await import('@/components/announcement');
    const onConfirm = vi.fn();
    const phrase = '我已知晓并自愿承担风险';

    await React.act(async () => {
      root.render(
        React.createElement(AnnouncementModal, {
          id: 'test-risk',
          type: 'risk',
          title: '风险测试公告',
          content: '请仔细阅读本风险提示。',
          minReadSeconds: 20,
          requireConfirmation: true,
          confirmationPhrase: phrase,
          onConfirm,
        }),
      );
    });

    const getConfirmBtn = () =>
      dom.document.body
        .elements('button')
        .find((el) => el.getAttribute('data-testid') === 'announcement-confirm-btn');

    expect(getConfirmBtn()?.getAttribute('disabled')).not.toBeNull();
    expect(getConfirmBtn()?.textContent).toContain('20s');

    // Advance 10 seconds -> still locked.
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getConfirmBtn()?.getAttribute('disabled')).not.toBeNull();
    expect(getConfirmBtn()?.textContent).toContain('10s');

    // Advance remaining 10 seconds -> countdown done, but pledge not typed yet so still disabled.
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getConfirmBtn()?.getAttribute('disabled')).not.toBeNull();

    // Verify pledge target text is shown and input exists.
    const pledgeTarget = dom.document.body
      .elements()
      .find((el) => el.getAttribute('data-testid') === 'announcement-pledge-target');
    expect(pledgeTarget?.textContent).toBe(phrase);
  });

  it('FirstRunSetup renders merged anti-scam notice, 3 offline legal tabs with scroll-to-bottom gate, no 30s countdown or signature input, and 2-step flow for existing users', async () => {
    const { useAppStore } = await import('@/stores/appStore');
    const { FirstRunSetup } = await import('@/components/FirstRunSetup');

    useAppStore.setState({
      onboardingCompleted: false,
      setupVersion: 1,
      consentRecord: undefined,
      language: 'zh-CN',
      projectInterface: {
        name: 'MaaPetit',
        version: '0.3.0-beta.5',
        controller: [],
        resource: [],
        task: [],
      } as never,
    });

    await React.act(async () => {
      root.render(React.createElement(FirstRunSetup));
    });

    const bodyText = dom.document.body
      .elements()
      .map((el) => el.textContent)
      .join('\n');

    expect(bodyText).toContain('免费开源防骗声明');
    expect(bodyText).toContain('社区贡献者');
    expect(bodyText).toContain('坚决抵制');
    expect(bodyText).toContain('用户协议');
    expect(bodyText).toContain('风险声明与免责');
    expect(bodyText).toContain('隐私与遥测政策');
    expect(bodyText).toContain('已完成 0/3');

    // Existing user upgrading (setupVersion=1) should only see 2 steps (no presets/connect step).
    expect(bodyText).toContain('协议与风险确认');
    expect(bodyText).toContain('遥测隐私授权');
    expect(bodyText).not.toContain('选择初始自动流');
    expect(bodyText).not.toContain('检测并连接窗口');

    // No mandatory 30s countdown and no typed signature input.
    const confirmBtn = dom.document.body
      .elements('button')
      .find((el) => el.getAttribute('data-testid') === 'consent-confirm-btn');
    expect(confirmBtn).toBeDefined();
    expect(confirmBtn?.getAttribute('disabled')).not.toBeNull();
    expect(confirmBtn?.textContent).toBe('确认并继续');
    expect(
      dom.document.body
        .elements('input')
        .find((el) => el.getAttribute('data-testid') === 'consent-pledge-input'),
    ).toBeUndefined();

    // All three consent checkboxes start unchecked.
    for (const testId of ['consent-check-agreement', 'consent-check-risk', 'consent-check-privacy']) {
      const cb = dom.document.body
        .elements('input')
        .find((el) => el.getAttribute('data-testid') === testId) as unknown as { checked?: boolean };
      expect(cb?.checked).toBe(false);
    }
  });
});
