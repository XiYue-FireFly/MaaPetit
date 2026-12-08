import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '@/i18n/locales/en-US';
import ja from '@/i18n/locales/ja-JP';
import ko from '@/i18n/locales/ko-KR';
import zh from '@/i18n/locales/zh-CN';
import tw from '@/i18n/locales/zh-TW';
import { CROP_CATALOG } from '@/utils/cropPlanting';
import { CUISINE_RECIPES } from '@/utils/cuisineRecipes';
import { FLOWER_FAMILIES, FLOWER_RECIPES, getFamilyColorTiers, getFamilyRecipes, getFlowerIconName } from '@/utils/flowerHybrid';
import { daysUntilBirthday, readKnownProgress } from '@/utils/handbook';
import { cookingDetails, cookingItems, cuisineByName, recipeUsesItem } from '@/utils/handbookCooking';
import { creatures, creatureSets, filterCreatures, type CreatureFilters } from '@/utils/handbookCreatures';
import { cropDetails, recipesForCrop } from '@/utils/handbookCrops';
import { flowerTargets } from '@/utils/handbookFlowers';
import { resolveHandbookIcon } from '@/utils/handbookIcons';
import { filterNeighbors, getCompanions, neighbors } from '@/utils/handbookNeighbors';
import { filterIslets, galaxies, getIsletCreatureIds, getIsletTiers, getSimilarIslets, isletById, islets, isletsForCreature, regions, starItems, starMaps } from '@/utils/handbookStarsea';

afterEach(() => vi.unstubAllGlobals());

describe('handbook catalog integration', () => {
  it('resolves exact names, aliases and unknown icons without guessing by substring', () => {
    expect(resolveHandbookIcon('  和煦花果茶  ')?.label).toBe('和煦花果茶');
    for (const color of ['白', '紫', '嫣红', '炽橙', '奶桃', '霞粉', '绮霞', '黄']) {
      expect(resolveHandbookIcon(`${color}马齿苋`)?.label).toBe(`${color}大花马齿苋`);
    }
    expect(resolveHandbookIcon('紫紫罗兰')?.label).toBe('紫罗兰');
    for (const plant of ['银杏树', '栀子花丛', '杜鹃花丛', '龙血树', '仙人掌', '迎客松', '沙漠玫瑰丛', '鹤望兰丛', '南天竹丛']) {
      expect(resolveHandbookIcon(plant)?.label).toBe(`${plant}种子`);
    }
    expect(resolveHandbookIcon('不存在的和煦花果茶')).toBeNull();
    expect(resolveHandbookIcon('constructor')).toBeNull();
  });

  it('indexes all workbench icons from the existing wiki table', () => {
    const names = [
      ...CUISINE_RECIPES.map((recipe) => recipe.name),
      ...Object.values(cookingItems).map((item) => item.name),
      ...FLOWER_FAMILIES.flatMap(({ id }) => getFamilyColorTiers(id).map(({ color }) => getFlowerIconName(id, color))),
      ...CROP_CATALOG.flatMap((crop) => [crop.name, ...crop.fruits.map((fruit) => fruit.name)]),
      ...Object.values(cropDetails).map((crop) => crop.seedName),
      ...neighbors.map((neighbor) => neighbor.names['zh-CN']),
      ...creatures.map((creature) => creature.names['zh-CN']),
      ...Object.values(starItems).map((item) => item['zh-CN']),
    ];
    expect(names.filter((name) => !resolveHandbookIcon(name))).toEqual([]);
  });

  it('keeps the 165 existing recipes, with 146 enriched recipes and price-sorted slots', () => {
    expect(CUISINE_RECIPES).toHaveLength(165);
    expect(CUISINE_RECIPES.filter((recipe) => cookingDetails[recipe.name])).toHaveLength(146);
    expect(Object.keys(cookingItems)).toHaveLength(395);
    const tea = cuisineByName.get('和煦花果茶')!;
    const [first, second] = cookingDetails[tea.name].slotItems;
    expect(first).toHaveLength(128);
    expect(second).toHaveLength(93);
    expect(first.map((id) => cookingItems[id].price)).toEqual(first.map((id) => cookingItems[id].price).sort((a, b) => a - b));
    expect(recipeUsesItem(tea, '30161')).toBe(true);
    expect(recipeUsesItem(tea, 'nonexistent')).toBe(false);
  });

  it('adds six petunia colors without inventing breeding formulas', () => {
    expect(FLOWER_FAMILIES).toHaveLength(14);
    expect(FLOWER_FAMILIES.flatMap(({ id }) => getFamilyColorTiers(id))).toHaveLength(93);
    expect(getFamilyColorTiers('petunia')).toEqual([
      { color: 'white', generation: 0 }, { color: 'red', generation: 0 }, { color: 'purple', generation: 0 },
      { color: 'light_purple', generation: 1 }, { color: 'morning_glory', generation: 1 }, { color: 'light_blue', generation: 1 },
    ]);
    expect(getFamilyRecipes('petunia')).toEqual([]);
    expect(FLOWER_RECIPES.every((recipe) => recipe.family !== 'petunia')).toBe(true);
  });

  it('matches direct and category-based recipe slots to crop fruits and returns real recipe IDs', () => {
    expect(CROP_CATALOG).toHaveLength(17);
    expect(CROP_CATALOG.flatMap((crop) => crop.fruits)).toHaveLength(153);
    expect(CROP_CATALOG.flatMap((crop) => crop.mutants)).toHaveLength(68);
    const wheat = recipesForCrop(30212);
    expect(wheat.map((recipe) => recipe.id)).toEqual(expect.arrayContaining([
      '乡蔬小麦面', '海鲜大铺面', '暖暖阳汤面', '沁凉水果面',
    ]));
    expect(wheat.some((recipe) => recipe.name === '汤汁番茄鱼')).toBe(false);
    expect(recipesForCrop(-1)).toEqual([]);
    expect(CROP_CATALOG.filter((crop) => recipesForCrop(crop.seedId).length === 0)).toEqual([]);
  });

  it('keeps all ten neighbors and resolves their recipes and encounters', () => {
    expect(neighbors).toHaveLength(10);
    expect(filterNeighbors('manna', 'all', new Set()).map(({ id }) => id)).toEqual(['manna']);
    expect(filterNeighbors('', 'owned', new Set(['manna', 'unknown'])).map(({ id }) => id)).toEqual(['manna']);
    for (const neighbor of neighbors) {
      expect(cuisineByName.has(neighbor.recipe.names['zh-CN'])).toBe(true);
      expect(neighbor.encounterIsletIds.every((id) => isletById.get(id)?.neighbors.includes(neighbor.id))).toBe(true);
    }
    const companions = getCompanions('ore');
    expect(companions.map(({ rank }) => rank)).toEqual([2, 2, 1, 1, 1]);
  });

  it('scopes shared home creatures and applies all creature filters together', () => {
    expect(creatures).toHaveLength(317);
    expect(creatureSets.size).toBe(27);
    const filters: CreatureFilters = {
      area: 'hexia', query: 'Fire Eel', kind: 'fish', progress: 'all', season: 'spring', time: 'night', weather: 'rain', rank: '2',
    };
    expect(filterCreatures(filters, new Set()).map((item) => item.id)).toEqual(['41009']);
    expect(filterCreatures({ ...filters, area: 'tafa' }, new Set())).toHaveLength(1);
    expect(filterCreatures({ ...filters, area: 'starsea' }, new Set())).toHaveLength(0);
    expect(filterCreatures({ ...filters, time: 'day' }, new Set())).toHaveLength(0);
    expect(filterCreatures({ ...filters, progress: 'owned' }, new Set(['41009']))).toHaveLength(1);
  });

  it('keeps the star map coordinates, specialty links and bidirectional creature matches', () => {
    expect(galaxies).toHaveLength(2);
    expect(regions).toHaveLength(3);
    expect(islets).toHaveLength(45);
    expect(Object.keys(starItems)).toHaveLength(167);
    expect(starMaps['hexia-h84'].verified).toBe(false);
    for (const region of regions) {
      const map = starMaps[region.id];
      expect(filterIslets(region.id, '')).toHaveLength(12);
      expect(Object.keys(map.points)).toEqual(expect.arrayContaining(region.isletIds));
      expect(map.gates.every((gate) => Boolean(starMaps[gate.to]))).toBe(true);
    }
    const flowerLinks = islets.flatMap((islet) => islet.specialties.flatMap(({ link }) => link?.kind === 'flower' ? [link.id] : []));
    expect(flowerLinks.filter((link) => !flowerTargets.has(link))).toEqual([]);
    const ore = isletById.get('ashen-ore')!;
    const creatureId = getIsletCreatureIds(ore)[0];
    expect(isletsForCreature(creatureId)).toContain(ore);
    expect(getSimilarIslets(ore).every(({ islet, common }) => islet.id !== ore.id && common > 0)).toBe(true);
    expect(filterIslets('hexia-h83', '灰矿屿')).toContain(ore);
    expect(getIsletTiers(ore)).toEqual([55, 35, 10]);
    expect(getIsletTiers(isletById.get('insect-chorus')!)).toEqual([]);
    expect(getIsletTiers(isletById.get('fenced-yard-luca')!)).toEqual([55, 35, 10]);
    expect(getIsletTiers(isletById.get('fjord')!)).toEqual([55, 35, 8, 2]);
  });

  it('filters malformed storage and computes birthdays using calendar days', () => {
    const getItem = vi.fn(() => '["manna", 11, "unknown", "manna", null]');
    vi.stubGlobal('localStorage', { getItem });
    expect([...readKnownProgress('key', new Set(['manna']))]).toEqual(['manna']);
    getItem.mockReturnValueOnce('{');
    expect(readKnownProgress('key', new Set(['manna'])).size).toBe(0);
    expect(daysUntilBirthday(2, 22, new Date(2026, 1, 22, 22))).toBe(0);
    expect(daysUntilBirthday(1, 1, new Date(2026, 11, 31))).toBe(1);
    expect(daysUntilBirthday(2, 29, new Date(2027, 11, 31))).toBe(60);
  });

  it('keeps all five handbook locale key sets in sync', () => {
    for (const locale of [en, ja, ko, tw]) {
      expect(Object.keys(locale.handbook)).toEqual(Object.keys(zh.handbook));
      expect(Object.keys(locale.handbook.labels)).toEqual(Object.keys(zh.handbook.labels));
    }
  });
});
