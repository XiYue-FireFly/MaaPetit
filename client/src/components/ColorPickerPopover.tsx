import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { HexColorPicker } from 'react-colorful';
import clsx from 'clsx';
import { normalizeHex } from '@/utils/color';

const POPOVER_WIDTH = 256;
const POPOVER_EST_HEIGHT = 276;
const VIEWPORT_MARGIN = 12;

function clampChannel(value: number) {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(255, value));
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return { r: 0, g: 0, b: 0 };
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return { r, g, b };
}

function rgbToHex(r: number, g: number, b: number): string {
  const nr = clampChannel(r);
  const ng = clampChannel(g);
  const nb = clampChannel(b);
  return `#${nr.toString(16).padStart(2, '0')}${ng
    .toString(16)
    .padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`.toUpperCase();
}

export function ColorPickerPopover({
  value,
  onChange,
  label,
  className,
  swatchClassName,
  swatchAttr,
  emptySwatch = false,
  disabled = false,
}: {
  value: string;
  onChange: (next: string) => void;
  label?: string;
  className?: string;
  swatchClassName?: string;
  swatchAttr?: string;
  emptySwatch?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const color = useMemo(() => normalizeHex(value) ?? '#000000', [value]);

  const [rgbInput, setRgbInput] = useState(() => {
    const { r, g, b } = hexToRgb(color);
    return { r: String(r), g: String(g), b: String(b) };
  });

  useEffect(() => {
    const { r, g, b } = hexToRgb(color);
    setRgbInput({ r: String(r), g: String(g), b: String(b) });
  }, [color]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const popWidth = popoverRef.current?.offsetWidth || POPOVER_WIDTH;
    const popHeight = popoverRef.current?.offsetHeight || POPOVER_EST_HEIGHT;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = rect.left;
    if (left + popWidth > vw - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, vw - popWidth - VIEWPORT_MARGIN);
    }
    if (left < VIEWPORT_MARGIN) left = VIEWPORT_MARGIN;

    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - VIEWPORT_MARGIN;
    const top =
      spaceBelow >= popHeight || spaceBelow >= spaceAbove
        ? Math.min(vh - popHeight - VIEWPORT_MARGIN, rect.bottom + 8)
        : Math.max(VIEWPORT_MARGIN, rect.top - popHeight - 8);

    setPos({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, updatePosition]);

  const handleRgbChange = (channel: 'r' | 'g' | 'b') => (e: ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    if (raw === '') {
      setRgbInput((prev) => ({ ...prev, [channel]: '' }));
      return;
    }
    if (!/^\d+$/.test(raw)) return;
    const numeric = parseInt(raw, 10);
    if (Number.isNaN(numeric)) return;

    const clamped = clampChannel(numeric);
    setRgbInput((prev) => ({ ...prev, [channel]: String(clamped) }));

    const current = hexToRgb(color);
    const merged = { ...current, [channel]: clamped };
    onChange(rgbToHex(merged.r, merged.g, merged.b));
  };

  const popoverNode =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={popoverRef}
            id={`color-popover-${id}`}
            style={
              pos
                ? { top: pos.top, left: pos.left, width: POPOVER_WIDTH }
                : { top: -9999, left: -9999, width: POPOVER_WIDTH }
            }
            className="mxu-overlay-surface fixed z-[120] rounded-xl border border-border bg-bg-secondary shadow-2xl p-3"
          >
            {label && <div className="text-xs font-medium text-text-secondary mb-2">{label}</div>}
            <div className="space-y-3">
              <div className="rounded-lg overflow-hidden border border-border bg-bg-tertiary">
                <HexColorPicker
                  color={color}
                  style={{ width: '100%', height: 176 }}
                  onChange={(c: string) => {
                    const next = normalizeHex(c);
                    if (next) onChange(next);
                  }}
                />
              </div>

              <div className="flex min-w-0 items-center gap-2">
                <div
                  className="w-8 h-8 rounded-lg border border-border-strong shadow-sm shrink-0"
                  style={{ backgroundColor: color }}
                />
                <div className="flex min-w-0 items-center gap-1.5 flex-1">
                  {(['r', 'g', 'b'] as const).map((channel) => (
                    <div key={channel} className="flex min-w-0 flex-col gap-0.5 flex-1">
                      <span className="text-micro font-medium text-text-muted leading-none uppercase">
                        {channel}
                      </span>
                      <input
                        type="number"
                        min={0}
                        max={255}
                        value={rgbInput[channel]}
                        onChange={handleRgbChange(channel)}
                        className="w-full min-w-0 px-1.5 py-1 rounded-lg bg-bg-tertiary border border-border text-caption font-mono text-center tabular-nums text-text-primary mp-field"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div ref={rootRef} className={clsx('relative shrink-0', className)}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={`color-popover-${id}`}
        data-color-swatch={swatchAttr}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        className={clsx(
          'block shrink-0 overflow-hidden shadow-sm transition-transform',
          !disabled && 'cursor-pointer hover:scale-[1.03] active:scale-[0.98]',
          disabled && 'cursor-not-allowed opacity-55',
          swatchClassName ?? 'w-10 h-10 rounded-lg border-2 border-border',
          emptySwatch && 'border-dashed border-border',
        )}
        style={emptySwatch ? undefined : { backgroundColor: color }}
        data-mp-tooltip=""
        aria-label={label}
      />
      {popoverNode}
    </div>
  );
}
