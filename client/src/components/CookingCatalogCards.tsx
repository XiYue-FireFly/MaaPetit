import { useMemo } from 'react';
import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import type { TFunction } from 'i18next';
import { GAME_ICONS } from '@/assets/gameIcons';
import { HandbookItemIcon } from './handbook/HandbookItemIcon';
import {
  formatMaterialCost,
  formatStaminaPerCoin,
  getApplianceLabel,
  getCategoryLabel,
  getQualityLabel,
  getRecipeBuffLabel,
  getRecipeMaterialCost,
  getRecipeMaterialCostBreakdown,
  getRecipeName,
  getRecipeTagLabel,
  getSlotLabel,
  getStaminaPerCoin,
  type CookingApplianceId,
  type CuisineRecipe,
  type IngredientSlot,
} from '@/utils/cuisineRecipes';
import { cookingDetails } from '@/utils/handbookCooking';
import { handbookName } from '@/utils/handbook';
import { neighbors } from '@/utils/handbookNeighbors';
import { getMaterialCookingCost, type SlotSelections } from '@/utils/materialPrices';

const APPLIANCE_ICON_MAP: Partial<Record<CookingApplianceId, string>> = {
  pot: GAME_ICONS.appliancePot,
  oven: GAME_ICONS.applianceOven,
  juicer: GAME_ICONS.applianceJuicer,
};

const SPECIAL_NPC_EN_NAMES: Readonly<Record<string, string>> = {
  纳蕾娜: 'Nerina',
  莫白: 'Mobai',
  格连: 'Glenn',
  艾莎莎尼: 'Elsasani',
};

function localizeNpcName(zhName: string, language: string): string {
  const neighbor = neighbors.find((n) => n.names['zh-CN'] === zhName);
  if (neighbor) return handbookName(neighbor.names, language);
  if (language.toLowerCase().startsWith('zh')) return zhName;
  return SPECIAL_NPC_EN_NAMES[zhName] ?? zhName;
}

/**
 * 料理来源短标签（覆盖全库 150/165 道料理）：
 * 119 等级菜 Lv.N · 14 友邻秘制 友邻名（含 潮汐优格→纳蕾娜 兜底）· 8 奇迹 Lv.4+ ·
 * 3 生日 XX生日 · 5 任务 任务获得 · 1 节日 星礼节；自由烹饪/神秘/无记录秘制返回 null。
 */
export function getRecipeSourceShortTag(
  recipe: CuisineRecipe,
  language: string,
  t: TFunction,
): string | null {
  const detail = cookingDetails[recipe.name];
  if (detail?.unlockKind === 'level' && detail.level != null) {
    return `Lv.${detail.level}`;
  }
  if (recipe.category === 'miracle') {
    return 'Lv.4+';
  }
  if (detail?.unlockSource) {
    return localizeNpcName(detail.unlockSource, language);
  }
  const note = recipe.note.trim();
  if (!note) return null;

  const neighborMatch = /^通过(.+?)获得食谱/.exec(note);
  if (neighborMatch) {
    return localizeNpcName(neighborMatch[1], language);
  }
  const birthdayMatch = /^(.+?)生日赠礼获得$/.exec(note);
  if (birthdayMatch) {
    return t('cookingWorkbench.sourceBirthday', {
      name: localizeNpcName(birthdayMatch[1], language),
    });
  }
  if (note.includes('星礼节')) {
    return t('cookingWorkbench.sourceStarGiftDay');
  }
  if (note.startsWith('任务')) {
    return t('cookingWorkbench.sourceQuest');
  }
  return null;
}

export function getZeroSlotHint(recipe: CuisineRecipe, t: TFunction): string {
  if (recipe.category === 'miracle' && recipe.tags.length > 0) {
    return t('cookingWorkbench.miracleEmptyHint', {
      tag: getRecipeTagLabel(recipe.tags[0]),
    });
  }
  if (recipe.category === 'mysterious') {
    return t('cookingWorkbench.mysteriousEmptyHint');
  }
  return t('cookingWorkbench.noFixedIngredients');
}

function buildPriceTooltip(
  recipe: CuisineRecipe,
  slotSelections: SlotSelections,
  materialCost: number | null,
  t: TFunction,
): string | undefined {
  if (materialCost === null) return undefined;
  const breakdown = getRecipeMaterialCostBreakdown(recipe, slotSelections);
  if (breakdown.length === 0) return undefined;
  const detail = breakdown
    .map((d) => {
      const qSuffix =
        d.slot.quality === 'purple'
          ? `·${t('cookingWorkbench.purpleShort')}`
          : d.slot.quality === 'gold'
            ? `·${t('cookingWorkbench.goldShort')}`
            : '';
      if (d.price === null || d.minPrice === null) {
        return `${getSlotLabel(d.slot)}${qSuffix}: ?`;
      }
      const cheapestNames = d.candidates
        .filter((c) => getMaterialCookingCost(c) === d.minPrice)
        .map((c) => c.name);
      return `${getSlotLabel(d.slot)}${qSuffix}(${formatMaterialCost(d.price)})：${cheapestNames.join('、')}`;
    })
    .join('\n');
  return t('cookingWorkbench.priceBreakdownTitle', { detail });
}

function CookingApplianceCell({
  appliance,
  size = 'card',
  className,
}: {
  appliance: CookingApplianceId;
  size?: 'card' | 'list';
  className?: string;
}) {
  const { t } = useTranslation();
  const iconSrc = APPLIANCE_ICON_MAP[appliance];
  const label =
    appliance === 'any'
      ? t('cookingWorkbench.applianceAnyCard')
      : getApplianceLabel(appliance);

  const iconClass =
    size === 'card'
      ? appliance === 'oven'
        ? 'w-[28px] h-[28px] -mx-[2px] -translate-y-[1px]'
        : appliance === 'pot'
          ? 'w-[26px] h-[26px] -ml-[1px]'
          : 'w-[23px] h-[23px] -mx-[3px] translate-y-[0.5px]'
      : appliance === 'oven'
        ? 'w-[27px] h-[27px] -mx-[2px] -translate-y-[1px]'
        : appliance === 'pot'
          ? 'w-[25px] h-[25px] -ml-[1px]'
          : 'w-[22px] h-[22px] -mx-[3px] translate-y-[0.5px]';

  return (
    <span
      className={clsx(
        'inline-flex items-center justify-start gap-1 min-h-[24px] text-[12px] leading-4 whitespace-nowrap shrink-0',
        iconSrc ? 'font-semibold text-text-secondary' : 'font-medium text-text-muted',
        className,
      )}
    >
      {iconSrc && (
        <img
          src={iconSrc}
          alt=""
          aria-hidden="true"
          className={clsx('object-contain block shrink-0', iconClass)}
        />
      )}
      <span>{label}</span>
    </span>
  );
}

function StaticIngredientChips({
  recipe,
}: {
  recipe: CuisineRecipe;
}) {
  const { t } = useTranslation();
  if (recipe.ingredients.length === 0) {
    return (
      <span className="inline-flex items-center min-h-[24px] text-[11.5px] text-text-muted">
        {getZeroSlotHint(recipe, t)}
      </span>
    );
  }
  return (
    <>
      {recipe.ingredients.map((slot: IngredientSlot, idx: number) => {
        const slotText = getSlotLabel(slot);
        const title =
          slot.quality === 'normal'
            ? slotText
            : t('cookingWorkbench.slotQualityTitle', {
                slot: slotText,
                quality: getQualityLabel(slot.quality),
              });
        return (
          <span
            key={`${recipe.id}-slot-${idx}`}
            title={title}
            className={clsx(
              'mp-cook-ing-chip relative z-10',
              slot.quality === 'gold' && 'is-gold',
              slot.quality === 'purple' && 'is-purple',
            )}
          >
            {slotText}
          </span>
        );
      })}
    </>
  );
}

function CatalogBuffBadge({ recipe }: { recipe: CuisineRecipe }) {
  const { t } = useTranslation();
  if (recipe.buffFamily === 'none') {
    return (
      <span className="inline-flex items-center h-[24px] px-2 rounded-[4px] bg-bg-panel text-[11.5px] font-medium leading-none text-text-secondary whitespace-nowrap">
        {t('cookingWorkbench.pureStamina')}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center h-[24px] px-2 rounded-[4px] bg-[var(--mp-accent-soft)] text-[var(--color-accent-hover)] dark:text-accent text-[11.5px] font-semibold leading-none whitespace-nowrap max-w-full truncate">
      {getRecipeBuffLabel(recipe)}
    </span>
  );
}

function StaminaReadout({
  stamina,
  className,
}: {
  stamina: number | null;
  className?: string;
}) {
  const { t } = useTranslation();
  if (stamina === null) {
    return (
      <span className={clsx('text-[11.5px] text-text-muted whitespace-nowrap', className)}>
        {t('cookingWorkbench.staminaTbd')}
      </span>
    );
  }
  return (
    <div className={clsx('inline-flex items-center gap-1 whitespace-nowrap tabular-nums', className)}>
      <span className="text-[12px] font-semibold leading-none text-text-secondary">
        {t('cookingWorkbench.staminaShort')}
      </span>
      <span className="inline-flex items-center text-[13.5px] font-bold leading-none text-text-primary tracking-[-0.02em]">
        <span className="text-[12px] font-bold leading-none mr-[0.5px] -translate-y-[0.5px]">+</span>
        <span>{stamina}</span>
      </span>
    </div>
  );
}

function OwnedCheckButton({
  isOwned,
  displayName,
  onToggle,
  corner = false,
}: {
  isOwned: boolean;
  displayName: string;
  onToggle: () => void;
  corner?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      aria-pressed={isOwned}
      onClick={onToggle}
      title={isOwned ? t('cookingWorkbench.ownedTooltip') : t('cookingWorkbench.markOwnedTooltip')}
      aria-label={
        isOwned
          ? t('cookingWorkbench.unmarkOwnedAria', { name: displayName })
          : t('cookingWorkbench.markOwnedAria', { name: displayName })
      }
      className={clsx(
        'mp-cook-check',
        isOwned ? 'on' : 'off',
        corner ? 'absolute -top-[7px] -right-[7px] z-10' : 'relative z-10',
      )}
    >
      <Check size={14} strokeWidth={2.8} />
    </button>
  );
}

interface CatalogCardProps {
  recipe: CuisineRecipe;
  isOwned: boolean;
  isCustom: boolean;
  slotSelections: SlotSelections;
  onOpen: () => void;
  onToggleOwned: () => void;
}

/** Artideck 定稿网格卡（复用于桌面网格与列表 <480px 手机端） */
export function CookingCatalogGridCard({
  recipe,
  isOwned,
  isCustom,
  slotSelections,
  onOpen,
  onToggleOwned,
  asChild = false,
}: CatalogCardProps & { asChild?: boolean }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const displayName = getRecipeName(recipe);
  const cost = getRecipeMaterialCost(recipe, slotSelections);
  const eff = getStaminaPerCoin(recipe, slotSelections);
  const sourceTag = getRecipeSourceShortTag(recipe, language, t);
  const priceTooltip = useMemo(
    () => buildPriceTooltip(recipe, slotSelections, cost, t),
    [recipe, slotSelections, cost, t],
  );

  const inner = (
    <>
      <OwnedCheckButton
        isOwned={isOwned}
        displayName={displayName}
        onToggle={onToggleOwned}
        corner
      />

      {/* Header: 72×72 品质图框 + 固定 3 行头部 */}
      <div className="flex items-start gap-[clamp(16px,5.5cqi,20px)] min-w-0">
        <div
          className={clsx(
            'w-[72px] h-[72px] rounded-[10px] p-1 inline-flex items-center justify-center shrink-0 overflow-hidden',
            `mp-cook-thumb-${recipe.quality}`,
          )}
        >
          <HandbookItemIcon
            name={recipe.name}
            size={64}
            className="!bg-transparent !p-0 !rounded-none"
          />
        </div>

        <div className="flex-1 min-w-0 min-h-[72px] pt-[1px] flex flex-col gap-[5px]">
          <button
            type="button"
            onClick={onOpen}
            className="text-left pr-[14px] text-[16px] font-bold leading-[22px] text-text-primary truncate hover:underline after:absolute after:inset-0 after:rounded-[10px]"
          >
            {displayName}
          </button>

          {/* Row 2: 品质 → 菜系… → 分类（左对齐顺排，无 # 前缀） */}
          <div className="flex items-center gap-1 whitespace-nowrap overflow-hidden">
            <span className={clsx('mp-cook-tag', `is-${recipe.quality}`)}>
              {getQualityLabel(recipe.quality)}
            </span>
            {recipe.tags.map((tag) => (
              <span key={tag} className="mp-cook-tag">
                {getRecipeTagLabel(tag)}
              </span>
            ))}
            <span className="mp-cook-tag">{getCategoryLabel(recipe.category)}</span>
          </div>

          {/* Row 3: 等级/来源 + 按需 已自定义（无值仍占位保齐高度） */}
          <div className="flex items-center gap-1 min-h-[18px] whitespace-nowrap overflow-hidden">
            {sourceTag && <span className="mp-cook-tag">{sourceTag}</span>}
            {isCustom && (
              <span className="mp-cook-tag is-custom">
                {t('cookingWorkbench.customizedBadge')}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Cook Row: 72px 厨具左轴 + 静态食材芯片（顶对齐） */}
      <div className="flex items-start gap-[clamp(16px,5.5cqi,20px)] min-w-0">
        <CookingApplianceCell appliance={recipe.appliance} size="card" className="w-[72px] h-[24px]" />
        <div className="flex-1 min-w-0 flex flex-wrap items-center gap-[5px]">
          <StaticIngredientChips recipe={recipe} />
        </div>
      </div>

      {/* Benefit Row: 72px 力气左轴 + Buff / 纯回体 */}
      <div className="shrink-0 flex items-center gap-[clamp(16px,5.5cqi,20px)] min-w-0">
        <StaminaReadout stamina={recipe.stamina} className="w-[72px] h-[24px] shrink-0" />
        <div className="flex-1 min-w-0 flex items-center">
          <CatalogBuffBadge recipe={recipe} />
        </div>
      </div>

      {/* Footer (位置 B 沉底) */}
      <div className="mt-auto shrink-0 pt-[9px] border-t border-border/60 flex items-center justify-between gap-2 text-[11.5px] leading-4 text-text-muted whitespace-nowrap tabular-nums">
        {cost !== null ? (
          <>
            <span
              title={priceTooltip}
              className="relative z-10 inline-flex items-baseline gap-[3px]"
            >
              <span>{t('cookingWorkbench.materialPriceLabel')}</span>
              <span className="text-[12.5px] font-semibold text-text-primary">
                {formatMaterialCost(cost)}
              </span>
              <span>{t('cookingWorkbench.coinsUnit')}</span>
            </span>
            {eff !== null && (
              <span className="inline-flex items-baseline gap-[3px]">
                <span className="text-[12.5px] font-semibold text-text-primary">
                  {formatStaminaPerCoin(eff)}
                </span>
                <span>{t('cookingWorkbench.staminaPerCoinUnit')}</span>
              </span>
            )}
          </>
        ) : (
          <span>{t('cookingWorkbench.costFollowsBase')}</span>
        )}
      </div>
    </>
  );

  const cardClass = clsx(
    'relative [container-type:inline-size] w-full min-w-0 rounded-[10px] border border-border bg-bg-elevated py-[14px] px-[clamp(14px,5cqi,18px)] shadow-[var(--mp-card-shadow)] flex flex-col gap-3 transition-colors hover:border-border-strong text-text-primary',
    asChild && 'mp-cook-mobile-card',
  );

  if (asChild) {
    return (
      <div data-cooking-mobile-card={recipe.id} className={cardClass}>
        {inner}
      </div>
    );
  }

  return (
    <article data-cooking-card={recipe.id} className={cardClass}>
      {inner}
    </article>
  );
}

function CookingCatalogListRow({
  recipe,
  isOwned,
  isCustom,
  slotSelections,
  onOpen,
  onToggleOwned,
}: CatalogCardProps) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const displayName = getRecipeName(recipe);
  const cost = getRecipeMaterialCost(recipe, slotSelections);
  const eff = getStaminaPerCoin(recipe, slotSelections);
  const sourceTag = getRecipeSourceShortTag(recipe, language, t);
  const priceTooltip = useMemo(
    () => buildPriceTooltip(recipe, slotSelections, cost, t),
    [recipe, slotSelections, cost, t],
  );

  const metaTags = (
    <div className="flex items-center flex-wrap gap-1">
      <span className={clsx('mp-cook-tag', `is-${recipe.quality}`)}>
        {getQualityLabel(recipe.quality)}
      </span>
      {recipe.tags.map((tag) => (
        <span key={tag} className="mp-cook-tag">
          {getRecipeTagLabel(tag)}
        </span>
      ))}
      <span className="mp-cook-tag">{getCategoryLabel(recipe.category)}</span>
      {sourceTag && <span className="mp-cook-tag">{sourceTag}</span>}
    </div>
  );

  return (
    <article data-cooking-list-row={recipe.id} className="min-w-0 text-text-primary">
      {/* MODE 1: L1 单行纵比 (>= 940px) */}
      <div className="mp-cook-l1-row relative rounded-[10px] border border-border bg-bg-elevated shadow-[var(--mp-card-shadow)] transition-colors hover:border-border-strong">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={clsx(
              'mp-cook-l1-thumb rounded-[9px] p-[3px] inline-flex items-center justify-center shrink-0 overflow-hidden',
              `mp-cook-thumb-${recipe.quality}`,
            )}
          >
            <HandbookItemIcon
              name={recipe.name}
              size={52}
              className="!w-full !h-full !bg-transparent !p-0 !rounded-none"
            />
          </div>
          <div className="flex-1 min-w-0 pt-[2px] flex flex-col gap-[5px]">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={onOpen}
                className="text-left text-[15px] font-bold leading-5 text-text-primary truncate hover:underline after:absolute after:inset-0 after:rounded-[10px]"
              >
                {displayName}
              </button>
              {isCustom && (
                <span className="mp-cook-tag is-custom">
                  {t('cookingWorkbench.customizedBadge')}
                </span>
              )}
            </div>
            {metaTags}
          </div>
        </div>

        <CookingApplianceCell appliance={recipe.appliance} size="list" />

        <div className="flex items-center flex-wrap gap-1.5 min-w-0">
          <StaticIngredientChips recipe={recipe} />
        </div>

        <div className="min-w-0 flex items-center">
          <CatalogBuffBadge recipe={recipe} />
        </div>

        <div className="flex items-baseline justify-end gap-1 whitespace-nowrap tabular-nums">
          {recipe.stamina !== null ? (
            <>
              <span className="text-[11.5px] font-medium text-text-muted">
                {t('cookingWorkbench.staminaShort')}
              </span>
              <span className="inline-flex items-baseline gap-[1px] text-[14.5px] font-bold text-text-primary">
                <span className="text-[12px] -translate-y-[0.5px]">+</span>
                <span>{recipe.stamina}</span>
              </span>
            </>
          ) : (
            <span className="text-[11.5px] text-text-muted">{t('cookingWorkbench.staminaTbd')}</span>
          )}
        </div>

        <div className="flex flex-col items-end gap-[3px] whitespace-nowrap tabular-nums">
          {cost !== null ? (
            <>
              <span
                title={priceTooltip}
                className="relative z-10 inline-flex items-baseline gap-[3px] text-[12px] text-text-secondary"
              >
                <span>{t('cookingWorkbench.materialPriceLabel')}</span>
                <strong className="font-semibold text-text-primary">
                  {formatMaterialCost(cost)}
                </strong>
                <span>{t('cookingWorkbench.coinsUnit')}</span>
              </span>
              {eff !== null && (
                <span className="inline-flex items-baseline gap-[2px] text-[11.5px] text-text-muted">
                  <strong className="font-semibold text-text-secondary">
                    {formatStaminaPerCoin(eff)}
                  </strong>
                  <span>{t('cookingWorkbench.staminaPerCoinUnit')}</span>
                </span>
              )}
            </>
          ) : (
            <span className="text-[11.5px] text-text-muted">
              {t('cookingWorkbench.costFollowsBase')}
            </span>
          )}
        </div>

        <div className="flex items-center justify-end">
          <OwnedCheckButton
            isOwned={isOwned}
            displayName={displayName}
            onToggle={onToggleOwned}
          />
        </div>
      </div>

      {/* MODE 2: L2 单列宽卡 (480px - 939px) */}
      <div
        data-cooking-l2-card={recipe.id}
        className="mp-cook-l2-card relative rounded-[10px] border border-border bg-bg-elevated pt-[14px] px-[18px] pb-[12px] shadow-[var(--mp-card-shadow)] flex-col gap-[11px] transition-colors hover:border-border-strong"
      >
        <OwnedCheckButton
          isOwned={isOwned}
          displayName={displayName}
          onToggle={onToggleOwned}
          corner
        />

        <div className="flex items-start gap-4 min-w-0">
          <div
            className={clsx(
              'w-[72px] h-[72px] rounded-[10px] p-1 inline-flex items-center justify-center shrink-0 overflow-hidden',
              `mp-cook-thumb-${recipe.quality}`,
            )}
          >
            <HandbookItemIcon
              name={recipe.name}
              size={64}
              className="!bg-transparent !p-0 !rounded-none"
            />
          </div>
          <div className="flex-1 min-w-0 pt-[1px] flex flex-col gap-1.5">
            <div className="flex items-center gap-2 pr-4 min-w-0">
              <button
                type="button"
                onClick={onOpen}
                className="text-left text-[16px] font-bold leading-[22px] text-text-primary truncate hover:underline after:absolute after:inset-0 after:rounded-[10px]"
              >
                {displayName}
              </button>
              {isCustom && (
                <span className="mp-cook-tag is-custom">
                  {t('cookingWorkbench.customizedBadge')}
                </span>
              )}
            </div>
            {metaTags}
          </div>
        </div>

        <div className="flex items-start gap-4 min-w-0">
          <CookingApplianceCell appliance={recipe.appliance} size="card" className="w-[72px]" />
          <div className="flex-1 min-w-0 flex items-center flex-wrap gap-1.5">
            <StaticIngredientChips recipe={recipe} />
          </div>
        </div>

        <div
          data-cooking-l2-footer={recipe.id}
          className="pt-[9px] border-t border-border/60 flex items-center justify-between gap-3 flex-wrap"
        >
          <div className="flex items-center gap-4">
            <StaminaReadout stamina={recipe.stamina} className="w-[72px] shrink-0" />
            <CatalogBuffBadge recipe={recipe} />
          </div>
          <div
            data-cooking-l2-econ={recipe.id}
            className="inline-flex items-baseline gap-2 text-[11.5px] text-text-muted tabular-nums whitespace-nowrap"
          >
            {cost !== null ? (
              <>
                <span title={priceTooltip} className="relative z-10">
                  {t('cookingWorkbench.materialPriceLabel')}{' '}
                  <span className="font-semibold text-text-secondary">
                    {formatMaterialCost(cost)}
                  </span>{' '}
                  {t('cookingWorkbench.coinsUnit')}
                </span>
                {eff !== null && (
                  <>
                    <span className="opacity-45" aria-hidden="true">·</span>
                    <span>
                      <span className="font-semibold text-text-secondary">
                        {formatStaminaPerCoin(eff)}
                      </span>{' '}
                      {t('cookingWorkbench.staminaPerCoinUnit')}
                    </span>
                  </>
                )}
              </>
            ) : (
              <span>{t('cookingWorkbench.costFollowsBase')}</span>
            )}
          </div>
        </div>
      </div>

      {/* MODE 3: 手机端复用定稿 Grid 卡 (< 480px) */}
      <CookingCatalogGridCard
        recipe={recipe}
        isOwned={isOwned}
        isCustom={isCustom}
        slotSelections={slotSelections}
        onOpen={onOpen}
        onToggleOwned={onToggleOwned}
        asChild
      />
    </article>
  );
}

export function CookingCatalogList({
  recipes,
  owned,
  customDishes,
  onOpen,
  onToggleOwned,
}: {
  recipes: readonly CuisineRecipe[];
  owned: ReadonlySet<string>;
  customDishes: Readonly<Record<string, SlotSelections | undefined>>;
  onOpen: (recipeId: string) => void;
  onToggleOwned: (recipeId: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <section data-cooking-list-stage="true" className="mp-cook-list-stage">
      <div className="mp-cook-l1-head text-[11px] font-semibold text-text-muted tracking-[0.01em]">
        <span>{t('cookingWorkbench.listColDish')}</span>
        <span>{t('cookingWorkbench.appliance')}</span>
        <span>{t('cookingWorkbench.listColIngredients')}</span>
        <span>{t('cookingWorkbench.buff')}</span>
        <span className="text-right">{t('cookingWorkbench.listColStamina')}</span>
        <span className="text-right">{t('cookingWorkbench.listColCostEff')}</span>
        <span className="text-center">{t('cookingWorkbench.listColOwned')}</span>
      </div>
      <div className="mp-cook-list-rows">
        {recipes.map((recipe) => {
          const selections = customDishes[recipe.id] ?? {};
          return (
            <CookingCatalogListRow
              key={recipe.id}
              recipe={recipe}
              isOwned={owned.has(recipe.id)}
              isCustom={Object.keys(selections).length > 0}
              slotSelections={selections}
              onOpen={() => onOpen(recipe.id)}
              onToggleOwned={() => onToggleOwned(recipe.id)}
            />
          );
        })}
      </div>
    </section>
  );
}
