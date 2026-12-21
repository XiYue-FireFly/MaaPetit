import { afterEach, describe, expect, it } from 'vitest';
import i18n, { setLanguage } from '@/i18n';
import { trendCounts } from '@/utils/nativeIslandTrend';

describe('native trend tooltip', () => {
  afterEach(() => { setLanguage('en-US'); });
  it.each([
    ['en-US', 'Catches 12 caught', 'Fails 3 times'],
    ['vi-VN', 'Cá câu được 12 con', 'Lần hỏng 3 lần'],
    ['zh-CN', '钓鱼数 12条', '失败数 3次'],
  ] as const)('separates count and unit in %s', async (language, catchesText, failsText) => {
    setLanguage(language);
    const text = trendCounts(i18n.t, 12, 3);
    expect(text).toContain(catchesText);
    expect(text).toContain(failsText);
  });
});
