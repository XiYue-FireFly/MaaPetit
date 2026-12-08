import { useState } from 'react';
import type { AggregatorItemIcon } from './aggregatorIcons';
import { aggregatorIconFallback } from './aggregatorIcons';

export function getItemVisualLayout(icons: readonly AggregatorItemIcon[], variant: 'card' | 'list') {
  const count = icons.length;
  const maximum = variant === 'list' ? 3 : count > 4 ? 3 : 4;
  return { shown: icons.slice(0, maximum), remaining: Math.max(0, count - maximum) };
}

export function AggregatorItemVisual({ icons, variant = 'card' }: { icons: readonly AggregatorItemIcon[]; variant?: 'card' | 'list' }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const available = icons.filter(icon => !failed.has(icon.url));
  if (!available.length) return null;
  const { shown, remaining } = getItemVisualLayout(available, variant), count = available.length;
  const title = available.map(icon => icon.label).join('、');
  const size = variant === 'list' ? 'flex items-center gap-1'
    : count === 1 ? 'w-[68px] h-[68px] p-1.5 flex items-center justify-center'
      : count === 2 ? 'w-[76px] h-[68px] p-1 grid grid-cols-2 items-center gap-1'
        : 'w-[72px] h-[72px] p-1 grid grid-cols-2 grid-rows-2 gap-1';
  return <div data-item-visual={variant} title={title} className={`shrink-0 ${size} ${variant === 'card' ? 'rounded-xl border border-border/60 bg-bg-primary/60 overflow-hidden' : ''}`}>
    {shown.map((icon, index) => <img key={icon.url} src={icon.url} alt={icon.label} title={icon.label} loading="lazy" decoding="async" referrerPolicy="no-referrer"
      className={`object-contain min-w-0 min-h-0 ${variant === 'list' ? count === 1 ? 'w-9 h-9' : 'w-7 h-7' : `w-full h-full ${count === 3 && index === 2 ? '!w-[30px] col-span-2 justify-self-center' : ''}`}`}
      onError={async event => {
        const image = event.currentTarget;
        const hide = () => { image.hidden = true; setFailed(previous => new Set([...previous, icon.url])); };
        if (image.dataset?.fallbackAttempted) { hide(); return; }
        if (image.dataset) image.dataset.fallbackAttempted = 'true';
        try { const source = await aggregatorIconFallback(icon); if (image.isConnected) image.src = source; else hide(); } catch { hide(); }
      }} />)}
    {remaining > 0 && <span className={`flex items-center justify-center rounded-md text-xs font-semibold tabular-nums text-text-secondary bg-bg-tertiary ${variant === 'list' ? 'min-w-6 h-7 px-1' : 'w-full h-full'}`} title={title}>+{remaining}</span>}
  </div>;
}
