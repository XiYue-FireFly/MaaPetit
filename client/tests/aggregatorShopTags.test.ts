import { describe, expect, it } from 'vitest';
import { collectAggregatorShopTags, filterAggregatorShopItemsByTags } from '../src/components/aggregator/aggregatorShopTags';

const items = [
  { id: 1, item_name: '小麦', catalog_category: '作物', catalog_quality: '普通' },
  { id: 2, item_name: '草莓', catalog_category: '作物', catalog_quality: '稀有' },
  { id: 3, item_name: '鲤鱼', catalog_category: '鱼类', catalog_quality: '稀有' },
  { id: 4, item_name: '未分类物品', catalog_category: ' ', catalog_quality: null },
] as const;

describe('aggregator shop tag filters', () => {
  it('collects unique non-empty categories and qualities from the current feed page', () => {
    expect(collectAggregatorShopTags(items as never)).toEqual({
      categories: ['作物', '鱼类'],
      qualities: ['普通', '稀有'],
    });
  });

  it('combines multiple selections within a group with OR and category with quality using AND', () => {
    expect(filterAggregatorShopItemsByTags(items as never, { categories: ['作物', '鱼类'], qualities: [] }).map(item => item.id)).toEqual([1, 2, 3]);
    expect(filterAggregatorShopItemsByTags(items as never, { categories: ['作物'], qualities: ['稀有'] }).map(item => item.id)).toEqual([2]);
    expect(filterAggregatorShopItemsByTags(items as never, { categories: [], qualities: ['普通'] }).map(item => item.id)).toEqual([1]);
  });

  it('keeps all results when no tags are selected and ignores blank filter values', () => {
    expect(filterAggregatorShopItemsByTags(items as never, { categories: [], qualities: [] }).map(item => item.id)).toEqual([1, 2, 3, 4]);
    expect(filterAggregatorShopItemsByTags(items as never, { categories: [' ', ''], qualities: [' '] }).map(item => item.id)).toEqual([1, 2, 3, 4]);
    expect(filterAggregatorShopItemsByTags(items as never, { categories: [' 作物 '], qualities: [' 稀有 '] }).map(item => item.id)).toEqual([2]);
  });
});
