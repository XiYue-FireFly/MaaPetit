import { expect, it } from 'vitest';
import { cookingItems } from '@/utils/handbookCooking';
import { cookingMaterialName } from '@/utils/cookingMaterialName';

it('uses translated names for basic ingredients outside the handbook packs', () => {
  for (const name of ['苹果', '李子', '牛油果', '芒果', '仙人掌果', '竹笋', '肉', '蛋', '奶']) {
    const [id, item] = Object.entries(cookingItems).find(([, entry]) => entry.name === name)!;
    expect(cookingMaterialName(id, name, 'en-US')).toBe(item.enName);
    for (const lang of ['ja-JP', 'ko-KR', 'vi-VN']) {
      expect(cookingMaterialName(id, name, lang)).not.toBe(name);
    }
  }
});
