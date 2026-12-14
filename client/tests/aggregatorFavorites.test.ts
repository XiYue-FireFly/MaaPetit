import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isAggregatorFavorite,
  loadAggregatorFavorites,
  normalizeFavoriteName,
  toggleAggregatorFavorite,
} from '../src/components/aggregator/aggregatorFavorites';

const storageKey = 'maapetit.aggregator.favorites';
let values: Map<string, string>;

beforeEach(() => {
  values = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('aggregator item favorites', () => {
  it('normalizes product names and toggles the same item on and off', () => {
    expect(normalizeFavoriteName('  ＡＢ  ')).toBe('ab');
    const saved = toggleAggregatorFavorite([], {
      itemName: '  复古吊灯 ',
      catalogCategory: '家具',
      catalogQuality: '蓝色',
    });

    expect(isAggregatorFavorite(saved, '复古吊灯')).toBe(true);
    expect(toggleAggregatorFavorite(saved, { itemName: '复古吊灯' })).toEqual([]);
    expect(JSON.parse(values.get(storageKey) ?? 'null')).toEqual([]);
  });

  it('toggles a shared item favorite from any matching listing', () => {
    const saved = toggleAggregatorFavorite([], { itemName: '玻璃花瓶', catalogCategory: '家具' });
    const duplicate = toggleAggregatorFavorite(saved, {
      itemName: ' 玻璃花瓶 ',
      catalogCategory: '服饰',
    });

    expect(duplicate).toEqual([]);
    expect(JSON.parse(values.get(storageKey) ?? 'null')).toEqual([]);
  });

  it('ignores malformed entries and strips publisher, code, and listing fields from stored records', () => {
    values.set(storageKey, JSON.stringify([
      { itemName: '桌上摆件', authorName: 'fixture', starCode: 'AB12CD34', id: 'listing-1' },
      { itemName: ' 桌上摆件 ', catalogQuality: '蓝色', authorName: 'other' },
      { itemName: 5 },
      null,
    ]));

    expect(loadAggregatorFavorites()).toEqual([{ itemName: '桌上摆件' }]);
  });
});
