import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import zhCN from '@/i18n/locales/zh-CN';
import enUS from '@/i18n/locales/en-US';
import zhTW from '@/i18n/locales/zh-TW';
import jaJP from '@/i18n/locales/ja-JP';
import koKR from '@/i18n/locales/ko-KR';
import viVN from '@/i18n/locales/vi-VN';
import { BazaarDanceView, BazaarHubView } from '@/components/starlightBazaar';
import { StoryAuctionPanel } from '@/modules/storyAuction';

vi.mock('@tauri-apps/plugin-global-shortcut', () => ({
  register: vi.fn(),
  unregister: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(true),
  Channel: class {},
}));
vi.mock('@/i18n', () => ({
  default: { t: (k: string) => k },
  uiLanguage: () => 'zh-CN',
}));

const i18n = createInstance();

beforeAll(async () => {
  await i18n.init({ lng: 'zh-CN', resources: { 'zh-CN': { translation: zhCN } } });
});

function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj)
    .flatMap(([key, value]) => {
      const full = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return collectKeys(value as Record<string, unknown>, full);
      }
      return [full];
    })
    .sort();
}

describe('Starlight Bazaar fusion UI', () => {
  it('defines matching starlightBazaar keys across all 6 locales', () => {
    const baseKeys = collectKeys(zhCN.starlightBazaar as Record<string, unknown>);
    expect(baseKeys.length).toBeGreaterThan(15);
    for (const locale of [enUS, zhTW, jaJP, koKR, viVN]) {
      expect(collectKeys(locale.starlightBazaar as Record<string, unknown>)).toEqual(baseKeys);
    }
  });

  it('renders the 3 thematic cards (Music, Dance, Story Auction) in the Bazaar Hub', () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n },
        createElement(BazaarHubView, {
          onSelectTab: vi.fn(),
          desktopAvailable: true,
        }),
      ),
    );
    expect(html).toContain('bazaar-hub-view');
    expect(html).toContain('mp-eq-bars');
    expect(html).toContain('阿莱舞台 · 自动跳舞');
    expect(html).toContain('梗力收购');
    expect(html).toContain('进入自动音乐工坊');
  });

  it('renders the Alai Stage Dance tab with synchronized controls and A/W/D keycaps', () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n },
        createElement(BazaarDanceView),
      ),
    );
    expect(html).toContain('bazaar-dance-view');
    expect(html).toContain('mp-stage-spotlight');
    expect(html).toContain('mp-stage-keycap');
    expect(html).toContain('自动节奏挑战');
    expect(html).toContain('音频识别');
    expect(html).toContain('模拟下一拍');
  });

  it('renders StoryAuctionPanel inline when embedded in the Bazaar auction tab', () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n },
        createElement(StoryAuctionPanel, { variant: 'inline' }),
      ),
    );
    expect(html).toContain('story-auction-inline');
    expect(html).not.toContain('aria-haspopup="dialog"');
    expect(html).toContain('梗力收购');
  });
});
