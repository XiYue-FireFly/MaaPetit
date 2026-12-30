/** 家具专用的材料、来源、套组完成度和愿望单汇总，复用公共目录与计算工具。 */
import type { Wishes } from '@/services/wishlistService';
import { craftProfit, type CraftProfit } from '@/utils/craftProfit';
import {
  CRAFT_WAY,
  GLENN_WAY,
  livingWays,
  UNKNOWN_WAY,
  type LivingCatalog,
  type LivingItem,
} from '@/utils/livingCatalog';
import { groupWishes, wishMaterials, wishPrices, type WishRow, type WishSection } from '@/utils/wishlist';
import { furnitureCatalog } from './catalog';

export interface FurnitureMaterialRequirement {
  /** 资料中的材料键（数值 ID 或尚无编号的原文名） */
  key: string;
  /** 解析后的中文材料名；找不到映射时回退原文键 */
  name: string;
  count: number;
}

export interface FurnitureSourceSummary {
  ways: string[];
  craftable: boolean;
  glennPrice: number | null;
  unknown: boolean;
  profit: CraftProfit | null;
}

export interface FurnitureSetProgress {
  set: string;
  items: readonly LivingItem[];
  ownedCount: number;
  missingCount: number;
  total: number;
}

export interface FurnitureWishlistSummary {
  groups: Record<WishSection, WishRow[]>;
  materials: { name: string; count: number }[];
  glennTotal: { currency: string; amount: number }[];
  otherTotals: { currency: string; amount: number }[];
}

export function furnitureMaterials(
  item: Pick<LivingItem, 'craft'>,
  catalog: LivingCatalog = furnitureCatalog,
): FurnitureMaterialRequirement[] {
  if (!item.craft) return [];
  return Object.entries(item.craft).map(([key, count]) => ({
    key,
    name: catalog.materialName(key),
    count,
  }));
}

export function furnitureSources(item: LivingItem): FurnitureSourceSummary {
  const ways = livingWays(item);
  return {
    ways,
    craftable: ways.includes(CRAFT_WAY),
    glennPrice: ways.includes(GLENN_WAY) ? (item.glenn ?? null) : null,
    unknown: ways.length === 1 && ways[0] === UNKNOWN_WAY,
    profit: craftProfit(item),
  };
}

export function furnitureSetProgress(
  setName: string,
  owned: ReadonlySet<string>,
  catalog: LivingCatalog = furnitureCatalog,
): FurnitureSetProgress | null {
  const items = catalog.sets.get(setName);
  if (!items) return null;
  const ownedCount = items.filter((item) => owned.has(String(item.id))).length;
  return {
    set: setName,
    items,
    ownedCount,
    missingCount: items.length - ownedCount,
    total: items.length,
  };
}

export function summarizeFurnitureWishlist(
  wishes: Wishes,
  catalog: LivingCatalog = furnitureCatalog,
): FurnitureWishlistSummary {
  const groups = groupWishes(catalog, wishes);
  return {
    groups,
    materials: wishMaterials(catalog, groups.craft),
    glennTotal: wishPrices('glenn', groups.glenn),
    otherTotals: wishPrices('other', groups.other),
  };
}
