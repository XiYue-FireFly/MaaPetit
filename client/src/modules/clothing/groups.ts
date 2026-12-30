/** 服饰四大类与 16 个部位的映射，以及换大类时的部位有效性与风格可用性规则。 */
import {
  ANY,
  countLiving,
  type LivingCatalog,
  type LivingFilters,
  type LivingGroup,
} from '@/utils/livingCatalog';

export const CLOTHING_GROUPS: readonly LivingGroup[] = [
  { id: 'wear', kinds: ['tops', 'bottoms', 'one-pieces', 'footwear', 'socks'] },
  {
    id: 'accessories',
    kinds: ['headwear', 'face-accessories', 'ear-accessories', 'hand-accessories', 'back-accessories', 'handhelds'],
  },
  { id: 'looks', kinds: ['hairstyle', 'eyes', 'brows', 'skin-tone'] },
  { id: 'tools', kinds: ['tools'] },
];

const KIND_TO_GROUP = new Map<string, string>(
  CLOTHING_GROUPS.flatMap((group) => group.kinds.map((kind) => [kind, group.id] as const)),
);

const KINDS_BY_GROUP = new Map<string, ReadonlySet<string>>(
  CLOTHING_GROUPS.map((group) => [group.id, new Set(group.kinds)] as const),
);

export function clothingGroupOfKind(kind: string): string | null {
  return KIND_TO_GROUP.get(kind) ?? null;
}

export function isKindInClothingGroup(groupId: string, kind: string): boolean {
  if (kind === ANY) return true;
  if (groupId === ANY) return KIND_TO_GROUP.has(kind);
  return KINDS_BY_GROUP.get(groupId)?.has(kind) ?? false;
}

/** 切换大类时清掉不再属于目标大类的部位，保留风格等跨大类筛选；风格可独立清空。 */
export function sanitizeClothingFilters(
  previous: LivingFilters,
  patch: Partial<LivingFilters>,
): LivingFilters {
  const next: LivingFilters = { ...previous, ...patch };
  if ('group' in patch && patch.group !== previous.group && !('kind' in patch)) {
    next.kind = ANY;
  } else if (!isKindInClothingGroup(next.group, next.kind)) {
    next.kind = ANY;
  }
  return next;
}

/** 返回当前大类（或指定部位）下实际存在的风格计数，供风格筛选校验与统计。 */
export function availableClothingStyles(
  catalog: LivingCatalog,
  groupId: string,
  kind: string = ANY,
): [string, number][] {
  const allowedKinds = groupId === ANY ? null : KINDS_BY_GROUP.get(groupId) ?? new Set<string>();
  const scoped = catalog.items.filter((item) =>
    (!allowedKinds || allowedKinds.has(item.kind))
    && (kind === ANY || item.kind === kind),
  );
  return countLiving(scoped, (item) => item.styles ?? []);
}
