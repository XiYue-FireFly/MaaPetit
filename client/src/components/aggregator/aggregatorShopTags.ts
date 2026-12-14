import type { AggregatorItem } from '@/types/aggregator';

export interface AggregatorShopTagFilters {
  categories: readonly string[];
  qualities: readonly string[];
}

function tagValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function collectAggregatorShopTags(items: readonly AggregatorItem[]) {
  const categories = new Set<string>();
  const qualities = new Set<string>();
  for (const item of items) {
    const category = tagValue(item.catalog_category);
    const quality = tagValue(item.catalog_quality);
    if (category) categories.add(category);
    if (quality) qualities.add(quality);
  }
  return {
    categories: [...categories],
    qualities: [...qualities],
  };
}

/** Selected values within a tag group are ORed; category and quality groups are ANDed. */
export function filterAggregatorShopItemsByTags(
  items: readonly AggregatorItem[],
  filters: AggregatorShopTagFilters,
): AggregatorItem[] {
  const categories = new Set(filters.categories.map(tagValue).filter(Boolean));
  const qualities = new Set(filters.qualities.map(tagValue).filter(Boolean));
  if (!categories.size && !qualities.size) return [...items];
  return items.filter((item) => {
    const category = tagValue(item.catalog_category);
    const quality = tagValue(item.catalog_quality);
    return (!categories.size || categories.has(category))
      && (!qualities.size || qualities.has(quality));
  });
}
