import { useTranslation } from 'react-i18next';
import { flowerKey, getFamilyColorTiers, trialRecipe, type FlowerRecipe, type FlowerFamilyId } from '@/utils/flowerHybrid';
import { getFlowerDetails, localizeFlowerText, readsFlowerDataText } from '@/utils/handbookFlowers';
import { getFlowerDisplayName } from '@/utils/flowerLabels';
import { parentNeeds, type Ledger } from '@/utils/flowerJournal';
import { clampQty, updateFlowerStock, type FlowerInventory } from '@/utils/flowerBoard';

export function useFlowerCopy() {
  const { i18n, t } = useTranslation();
  return (zh: string, en: string) => {
    const key = en.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    return t(`flowerWorkbench.copy.${key}`, {
    defaultValue: readsFlowerDataText(i18n.language) ? zh : en,
    });
  };
}

export function RouteDetails({ recipe, stock }: { recipe: FlowerRecipe; stock: FlowerInventory }) {
  const l = useFlowerCopy();
  const { t, i18n } = useTranslation();
  const { family, result } = recipe;
  const trial = !!trialRecipe(recipe.id);
  const rule = getFlowerDetails(family, result)?.ruleMeta[0];
  const pending = trial || rule?.confidence === 'candidate';
  const sources = trial && family === 'bellflower' ? 'BWIKI · Gameta · #1037' :
    rule?.sources?.map(source => localizeFlowerText(source, t, i18n.language)).filter(Boolean).join(' · ');
  return <div className="space-y-1 break-words text-xs leading-relaxed text-text-secondary">
    <div>{getFlowerDisplayName(family, result)} · {pending ? l('待实测', 'Unverified') : l('图鉴收录', 'Catalog')}
      {' · '}{l('适用版本未注明', 'Version unspecified')} · {sources || l('项目配方表', 'Project catalog')}</div>
    {pending && <p className="text-warning">{trial
      ? l('备选亲本待实测，本次按所选产物替代同亲本的其他结果，仅试算。', 'Unverified. This simulation substitutes the selected product for other results of this pair.')
      : l(rule?.dispute || '资料有分歧', 'Sources disagree on parent compatibility.')}</p>}
    {parentNeeds(recipe, stock).map(({ color, need, missing }) =>
      <span key={color} className="mr-3 inline-block">{getFlowerDisplayName(family, color)} × {need} · {missing === null
        ? l('库存未知', 'Unknown stock') : missing ? l('缺 ', 'Short ')+missing : l('可用', 'Ready')}</span>)}
  </div>;
}

export function FlowerStock({ family, ledger, stock, required, edit }: {
  family: FlowerFamilyId; ledger: Ledger; stock: FlowerInventory; required: FlowerInventory;
  edit: (notes: Ledger, next: FlowerInventory) => void;
}) {
  const l = useFlowerCopy();
  const labels = [l('仓库', 'Stored'), l('已种', 'Planted'), l('预留', 'Reserve'), l('已摘', 'Picked'), l('提醒', 'Notify')];
  return <details className="mp-surface space-y-2 p-4 text-xs">
    <summary className="cursor-pointer font-semibold">{l('亲本库存与采摘提醒', 'Parent stock and picking reminders')}</summary>
    <p>{l('空白表示未知。可用量为仓库减预留，已种单列。蓝 / 紫 / 金 7 / 6 / 5 仅为社区提醒，0 关闭。', 'Blank means unknown. Available = stored − reserve. Planted is separate. Blue / purple / gold 7 / 6 / 5 are community reminders only. Set 0 to disable.')}</p>
    {getFamilyColorTiers(family).map(({ color }) => {
      const key = flowerKey(family, color);
      const name = getFlowerDisplayName(family, color);
      const quality = getFlowerDetails(family, color)?.quality;
      const note = ledger[key] ?? { planted: 0, reserve: 0, picked: 0, zero: false,
        reminder: quality === 'gold' ? 5 : quality === 'purple' ? 6 : quality === 'blue' ? 7 : 0 };
      const qty = stock[key] ?? (note.zero ? 0 : undefined);
      const available = qty === undefined ? null : Math.max(0, qty - note.reserve);
      const need = required[key] ?? 0;
      return <div key={key} className="space-y-1 border-t border-border pt-2">
        <div>{name} · {l('整阵需求', 'Layout needs')} {need} · {available === null ? l('库存未知', 'Unknown stock') :
          available < need ? l('缺 ', 'Short ')+(need-available) : l('可用 ', 'Available ')+available}
          {note.reminder > 0 && note.picked >= note.reminder && <strong className="text-warning"> {l('请检查退化', 'Check regression')}</strong>}</div>
        <div className="grid grid-cols-5 gap-1">
          {(['stock', 'planted', 'reserve', 'picked', 'reminder'] as const).map((field, i) =>
            <label key={field} className="min-w-0 break-words">{labels[i]}
              <input type="number" min={0} max={99} aria-label={name+' '+labels[i]} placeholder="?"
                className="mt-1 w-full rounded-md border border-border bg-bg-primary p-1"
                value={field === 'stock' ? qty ?? '' : note[field] ?? ''}
                onChange={e => {
                  const value = clampQty(e.target.valueAsNumber);
                  const next = field === 'stock' ? { ...note, zero: e.target.value !== '' && value === 0 } : { ...note, [field]: value };
                  edit({ ...ledger, [key]: next }, field === 'stock' ? updateFlowerStock(stock, family, color, value) : stock);
                }} />
            </label>)}
        </div>
      </div>;
    })}
  </details>;
}
