import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSaveWorkbenchProgress } from '@/hooks/useSaveWorkbenchProgress';
import { estimateYieldDistribution, FLOWER_RECIPES, getFamilyDef, type FlowerPlantCell,
  type GardenEvaluationOptions, type YieldEstimate } from '@/utils/flowerHybrid';
import { cappedYield, compactGarden, grades, JOURNAL_KEY, loadJournal, summarizeJournal, unlockStages,
  type GardenSnapshot, type Observation } from '@/utils/flowerJournal';
import type { FlowerInventory } from '@/utils/flowerBoard';
import { getFlowerDetails } from '@/utils/handbookFlowers';
import { getFlowerDisplayName } from '@/utils/flowerLabels';
import { useFlowerCopy } from './FlowerStock';

interface Props {
  input: GardenEvaluationOptions & {
    rows: number; cols: number; cells: readonly (FlowerPlantCell | null)[];
    baseRate: number; guestWaterCount: number; npcWaterCount: number;
  };
  estimate: YieldEstimate;
  available: FlowerInventory;
  restore: (garden: GardenSnapshot) => boolean;
}

const field = 'min-w-0 w-full rounded-lg border border-border bg-bg-primary px-2 py-1.5';
const panel = 'mp-surface space-y-3 p-4 text-xs leading-relaxed text-text-secondary';
const heading = 'cursor-pointer text-sm font-semibold text-text-primary';
const action = 'mp-btn mp-btn-sm';
const qty = (raw: string) => Math.max(0, Math.min(9999, Math.trunc(Number(raw) || 0)));

function today() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function FlowerInsights({ input, estimate, available, restore }: Props) {
  const l = useFlowerCopy();
  const { t } = useTranslation();
  const [mode, setMode] = useState('off');
  const [limits, setLimits] = useState([0, 10, 8, 6]);
  const [used, setUsed] = useState([0, 0, 0, 0]);
  const [watered, setWatered] = useState(true);
  const [history, setHistory] = useState(loadJournal);
  const failed = useSaveWorkbenchProgress(JOURNAL_KEY, history, true, undefined, { load: loadJournal, apply: setHistory });
  const [status, setStatus] = useState('none');
  const [actual, setActual] = useState(['', '', '', '']);
  const [needed, setNeeded] = useState(10);
  const [days, setDays] = useState(7);
  const [area, setArea] = useState(100);
  const [share, setShare] = useState('');
  const [error, setError] = useState(false);
  const summary = useMemo(() => summarizeJournal(history), [history]);
  const stages = useMemo(() => unlockStages(FLOWER_RECIPES, available), [available]);
  const family = input.targetFamily;
  const targets = input.targetColors;
  const grouped = useMemo(() => {
    if (!family || !targets || mode === 'off') return [];
    return grades.flatMap((grade, index) => {
      const colors = targets.filter(c => getFlowerDetails(family, c)?.quality === grade);
      if (!colors.length) return [];
      const dist = colors.length === targets.length ? estimate :
        estimateYieldDistribution(input.rows, input.cols, input.cells, { ...input, targetColors: colors });
      return [{ index, grade, dist }];
    });
  }, [input, estimate, family, targets, mode]);
  if (!family || !targets?.length) return null;
  const garden: GardenSnapshot = { family, rows: input.rows, cols: input.cols,
    cells: input.cells.map(c => c?.color ?? null), obstacles: Array.from(input.obstacles ?? input.cells.map(() => false)),
    boundaryMode: input.boundaryMode ?? 'walled', targets: [...targets], trialRoute: input.trialRoute };
  const bonus = input.guestWaterCount > 0 || input.npcWaterCount > 0;
  const size = input.rows * input.cols;
  const copies = days && estimate.expectedTargetYield ? Math.ceil(needed / days / estimate.expectedTargetYield) : 0;
  const peak = summary.days.reduce((max, [, n]) => Math.max(max, n), 1);
  const compact = compactGarden(garden);
  const requirement = new Map<string, number>();
  input.cells.forEach((c, i) => {
    if (!c || input.obstacles?.[i]) return;
    const name = getFlowerDisplayName(c.family, c.color);
    requirement.set(name, (requirement.get(name) ?? 0) + copies);
  });
  const restoreText = (raw: string) => {
    try { setError(!restore(JSON.parse(raw))); } catch { setError(true); }
  };
  const renderGrade = (i: number) => t('handbook.labels.' + grades[i]);
  return <>
    <details className={panel}>
      <summary className={heading}>{l('每日限额试算', 'Daily cap simulation')}</summary>
      <p>{l('8% 为参考假设，好友与友邻加成相加后乘基础率。上方始终显示不限额理论值。', '8% is a model assumption. Guest and NPC bonuses add before multiplying the base rate. Above values remain uncapped.')}</p>
      <select aria-label={l('限额', 'Caps')} className={field} value={mode} onChange={e => setMode(e.target.value)}>
        <option value="off">{l('不限额（默认）', 'Uncapped (default)')}</option>
        <option value="community">{l('TapTap 社区假设 · 蓝 10 / 紫 8 / 金 6', 'TapTap assumption · blue 10 / purple 8 / gold 6')}</option>
        <option value="custom">{l('自定义各品质', 'Custom per quality')}</option>
      </select>
      {mode !== 'off' && <>
        <p>{l('同品质目标共用额度，不假设花色优先级。其他花田占用手填。社区上限有争议，见 #1037。', 'Same-quality targets share a cap without color priority. Enter usage elsewhere. Presets are disputed, see #1037.')}</p>
        {grouped.map(({ index, grade, dist }) => {
          if (mode === 'community' && !index) return <p key={grade}>{renderGrade(index)} · {l('不限额', 'Uncapped')}</p>;
          const cap = mode === 'community' ? [0, 10, 8, 6][index] : limits[index];
          const result = cappedYield(dist.pmf, cap, used[index]);
          return <div key={grade} className="space-y-2 rounded-xl bg-bg-tertiary p-3">
            <div className="grid grid-cols-2 gap-2">
              <label>{renderGrade(index)} · {l('上限', 'Cap')}<input className={field} type="number" min={0}
                disabled={mode === 'community'} value={cap} onChange={e => setLimits(limits.map((n, i) => i === index ? qty(e.target.value) : n))} /></label>
              <label>{l('其他花田已占用', 'Used elsewhere')}<input className={field} type="number" min={0}
                value={used[index]} onChange={e => setUsed(used.map((n, i) => i === index ? qty(e.target.value) : n))} /></label>
            </div>
            <p>{l('理论 → 限额后', 'Uncapped → capped')} {dist.expectedTargetYield.toFixed(2)} → <b>{result.expected.toFixed(2)}</b>
              {' · '}{l('触顶概率', 'Cap reached')} {(100 * result.hit).toFixed(1)}%</p>
          </div>;
        })}
      </>}
    </details>
    <details className={panel}>
      <summary className={heading}>{l('本地实测与预测偏差', 'Local observations and forecast error')} · {history.length}</summary>
      <p>{l('自愿记录当前阵型。填写目标花新增数，实测无产出请填 0。未记录、扫描失败及其他花田干扰不参与统计。', 'Optional local log. Enter new target flowers, including explicit zeros. Missing, failed and contaminated observations are excluded.')}</p>
      <form className="space-y-2" onSubmit={e => {
        e.preventDefault();
        const values = new FormData(e.currentTarget);
        const row: Observation = { day: String(values.get('day')), version: String(values.get('version')),
          stage: String(values.get('stage')), weather: String(values.get('weather')), watered: bonus || watered,
          guest: input.guestWaterCount, npc: input.npcWaterCount, rate: input.baseRate,
          id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          garden, predicted: estimate.expectedTargetYield, actual: status === 'failed' ? null : actual.map(Number),
          byproducts: Number(values.get('other')), interference: values.has('interference') };
        if (status === 'none') return;
        setHistory([row, ...history]);
        setStatus('none');
        setActual(['', '', '', '']);
        e.currentTarget.reset();
      }}>
        <div className="grid grid-cols-2 gap-2">
          <label>{l('日期', 'Date')}<input required className={field} name="day" type="date" defaultValue={today()} /></label>
          <label>{l('游戏版本', 'Game version')}<input className={field} name="version" maxLength={40} /></label>
          <label>{l('亲本阶段', 'Growth stage')}<input className={field} name="stage" maxLength={40} /></label>
          <label>{l('天气 / 雨雪', 'Weather / rain / snow')}<input className={field} name="weather" maxLength={40} /></label>
        </div>
        <label className="mr-4"><input type="checkbox" checked={bonus || watered} disabled={bonus} onChange={e => setWatered(e.target.checked)} /> {l('已浇水', 'Watered')}</label>
        <label><input type="checkbox" name="interference" /> {l('有其他花田干扰', 'Other plot interference')}</label>
        <select className={field} aria-label={l('状态', 'Status')} value={status} onChange={e => setStatus(e.target.value)}>
          <option value="none">{l('未记录', 'Not recorded')}</option>
          <option value="actual">{l('已实测', 'Observed')}</option>
          <option value="failed">{l('扫描失败', 'Scan failed')}</option>
        </select>
        {status === 'actual' && <div className="grid grid-cols-3 gap-2">
          {grades.map((key, i) => <label key={key}>{renderGrade(i)}<input type="number" min={0} max={9999} required className={field}
            value={actual[i]} onChange={e => setActual(actual.map((n, j) => i === j ? e.target.value : n))} /></label>)}
          <label>{l('副产物', 'Byproducts')}<input type="number" name="other" required min={0} max={9999} defaultValue={0} className={field} /></label>
        </div>}
        <button type="submit" disabled={status === 'none'} className={action}>{l('保存实测', 'Save observation')}</button>
      </form>
      {failed && <p role="alert">{l('本地保存失败，请检查存储空间。', 'Local save failed. Check storage.')}</p>}
      {summary.days.length > 0 && <>
        <p>{summary.totals.map((n, i) => renderGrade(i)+' '+n).join(' · ')}</p>
        {summary.days.slice(-14).map(([day, count]) => <div className="flex items-center gap-2" key={day}>
          {day}<progress className="min-w-0 flex-1 accent-accent" value={count} max={peak} />{count}</div>)}
        {summary.groups.map(({ garden: g, n, delta }, i) => <p key={i}>#{i+1} {g.rows}×{g.cols} {g.targets.map(c => getFlowerDisplayName(g.family, c)).join('/')}
          {' · n='}{n} · {l('平均实测 − 预测', 'Mean actual − forecast')} {(delta/n).toFixed(2)}</p>)}
      </>}
      <div className="max-h-56 space-y-2 overflow-auto">
        {history.map((r, i) => <details key={r.id ?? `legacy-${i}`} className="rounded-lg bg-bg-tertiary p-2">
          <summary className="cursor-pointer">{r.day} · {r.garden.rows}×{r.garden.cols} · {r.actual ? r.actual.reduce((a,b)=>a+b,0) : l('扫描失败','Scan failed')}
            {r.interference && l(' · 干扰',' · interference')}</summary>
          <p>{r.version} · {r.stage} · {r.weather} · {r.watered ? l('已浇水','Watered') : l('未浇水','Dry')} ({r.guest} + {r.npc}) · {Math.round(r.rate*100)}%</p>
          <p>{l('预测','Forecast')} {r.predicted.toFixed(2)} · {r.actual?.map((n,j)=>renderGrade(j)+' '+n).join(' / ')} · {l('副产物','Byproducts')} {r.actual ? r.byproducts : '—'}</p>
          <button className={action} type="button" onClick={() => restoreText(JSON.stringify(r.garden))}>{l('查看阵型', 'Load layout')}</button>
          <button className={action} type="button" onClick={() => { if (window.confirm(l('删除此条实测？','Delete observation?'))) setHistory(history.filter((_,j) => i !== j)); }}>{l('删除','Delete')}</button>
        </details>)}
      </div>
    </details>
    <details className={panel}>
      <summary className={heading}>{l('目标反推、全图鉴路线与分享', 'Goal planning, catalog and sharing')}</summary>
      <div className="grid grid-cols-3 gap-2">{[needed, days, area].map((n, i) => <label key={i}>
        {[l('目标株数','Goal'),l('天数','Days'),l('可用格','Area')][i]}
        <input className={field} type="number" min={1} value={n || ''} onChange={e => [setNeeded,setDays,setArea][i](qty(e.target.value))} /></label>)}</div>
      <p>{l('按当前阵型独立重复、不限额估算，不能保证达标。开放边界另留出苗空间。', 'Independent uncapped repeats, not guaranteed. Leave extra space for open edges.')}</p>
      {copies > 0 ? <p>{copies} × {size} = {copies*size} {l('格','cells')} · {copies*size > area ? l('面积不足','Insufficient space') : l('面积足够','Fits')}
        {' · '}{[...requirement].map(([name,n])=>name+' ×'+n).join(' / ')}</p> : <p>{l('需要正的目标、天数及预测产量','Enter a positive goal, days and yield')}</p>}
      <p>{l('从可用库存推演，假设每阶段培育两株并保留亲本。未列出目标需补充亲本或配方。', 'From available stock. Retain parents and grow two of each result per stage. Unlisted targets need parents or recipes.')}</p>
      {stages.map((stage, i) => <p key={i}>{i+1} · {stage.map(r => getFlowerDisplayName(r.family,r.result)).join(' / ')}</p>)}
      {(getFamilyDef(family).category === 'seasonal' || stages.flat().some(r => getFamilyDef(r.family).category === 'seasonal')) &&
        <p className="text-warning">{l('冰凌花为季节限定，留意沐雪季种子获取。','Seasonal winter adonis • check winter seed availability.')}</p>}
      {compact.rows * compact.cols < size && <button type="button" className={action}
        onClick={() => setError(!restore(compact))}>{l('去掉外围空地', 'Trim empty borders')} → {compact.rows}×{compact.cols}</button>}
      <button type="button" className={action} onClick={() => setShare(JSON.stringify(garden))}>{l('生成分享文本','Export layout')}</button>
      <textarea className={field} aria-label={l('阵型文本','Layout JSON')} maxLength={100000} value={share} onChange={e => setShare(e.target.value)} onFocus={e => e.currentTarget.select()} />
      <button type="button" className={action} disabled={!share} onClick={() => restoreText(share)}>{l('载入手动排阵','Load manual layout')}</button>
    </details>
    {error && <p role="alert">{l('无效方案，手动阵型限 3–32 行列。','Invalid plan. Manual layouts require 3–32 rows and columns.')}</p>}
  </>;
}
