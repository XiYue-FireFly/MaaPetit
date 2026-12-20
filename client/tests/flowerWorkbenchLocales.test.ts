import { describe, expect, it } from 'vitest';
import enUS from '../src/i18n/locales/en-US';
import jaJP from '../src/i18n/locales/ja-JP';
import koKR from '../src/i18n/locales/ko-KR';
import zhCN from '../src/i18n/locales/zh-CN';
import zhTW from '../src/i18n/locales/zh-TW';

const locales = [zhCN, enUS, zhTW, jaJP, koKR];

describe('flower workbench locale coverage', () => {
  it('keeps all copy strings present in each supported locale', () => {
    const referenceKeys = Object.keys(zhCN.flowerWorkbench.copy).sort();

    for (const locale of locales) {
      const copy = locale.flowerWorkbench.copy;
      expect(Object.keys(copy).sort()).toEqual(referenceKeys);
      for (const value of Object.values(copy)) expect(value.trim()).not.toBe('');
    }
  });
});
