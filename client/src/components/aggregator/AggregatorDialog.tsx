import { useRef, type MouseEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ModalPortal, useModalFocusTrap } from '@/components/ui/Modal';

export const inputClass = 'w-full min-w-0 px-3 py-2 text-sm rounded-lg border border-border bg-bg-primary text-text-primary focus:outline-none focus:ring-2 focus:ring-accent/50 disabled:opacity-50';
export const buttonClass = 'inline-flex min-h-9 items-center justify-center gap-1.5 px-3 py-2 text-sm rounded-lg bg-bg-tertiary text-text-secondary hover:bg-bg-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-accent';
export const primaryClass = `${buttonClass} aggregator-primary`;
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="flex flex-col gap-1.5 min-w-0 text-xs font-medium text-text-secondary">{label}{children}</label>;
}
export function AggregatorDialog({ title, children, footer, onClose, busy = false, closeOnBackdrop = true, onBackdropBlocked }: { title: string; children: ReactNode; footer?: ReactNode; onClose: () => void; busy?: boolean; closeOnBackdrop?: boolean; onBackdropBlocked?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const backdropMouseDownRef = useRef(false);
  const { t } = useTranslation();
  useModalFocusTrap({ containerRef: ref, onEscape: () => { if (!busy) onClose(); } });
  const handleBackdropMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    backdropMouseDownRef.current = event.target === event.currentTarget;
  };
  const handleBackdropClick = (event: MouseEvent<HTMLDivElement>) => {
    const beganOnBackdrop = backdropMouseDownRef.current;
    backdropMouseDownRef.current = false;
    if (!beganOnBackdrop || event.target !== event.currentTarget || busy) return;
    if (closeOnBackdrop) onClose();
    else onBackdropBlocked?.();
  };
  return <ModalPortal>
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-bg-primary/70 backdrop-blur-sm" onMouseDown={handleBackdropMouseDown} onClick={handleBackdropClick}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} aria-busy={busy} className="aggregator-surface w-full max-w-3xl max-h-[90dvh] rounded-xl border border-border bg-bg-secondary text-text-primary shadow-2xl flex flex-col overflow-hidden">
        <header className="flex items-center justify-between gap-3 px-5 py-4 border-b border-border shrink-0"><h2 className="font-semibold">{title}</h2><button type="button" disabled={busy} onClick={onClose} className={buttonClass} aria-label={t('common.close')}><X className="w-4 h-4" /></button></header>
        <div className="p-5 flex-1 min-h-0 overflow-y-auto space-y-4">{children}</div>
        {footer && <footer className="px-5 py-3 border-t border-border flex flex-wrap gap-2 justify-end shrink-0">{footer}</footer>}
      </div>
    </div>
  </ModalPortal>;
}
