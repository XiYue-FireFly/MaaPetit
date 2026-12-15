import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CreatureWorkbenchModal } from '@/components/CreatureWorkbenchModal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, defaultOrParams?: string | Record<string, unknown>) =>
      typeof defaultOrParams === 'string' ? defaultOrParams : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));

vi.mock('@/components/handbook/HandbookItemIcon', () => ({
  HandbookItemIcon: ({ name, size }: { name: string; size?: number }) =>
    createElement('span', { 'data-icon': name, 'data-size': size }),
}));

describe('CreatureWorkbenchModal Artideck UI sizing', () => {
  it('renders adaptive minmax(285px,1fr) grid with 72x72 rank-tinted thumbs and 26x26 corner checks', () => {
    const html = renderToStaticMarkup(
      createElement(CreatureWorkbenchModal, {
        open: true,
        onClose: () => {},
        variant: 'page',
      }),
    );

    expect(html).toContain('data-creature-grid="true"');
    expect(html).toContain('grid-cols-[repeat(auto-fill,minmax(285px,1fr))] gap-4 pt-2 pr-2');
    expect(html).toContain('w-[72px] h-[72px] rounded-[10px] p-1 border');
    expect(html).toContain('data-size="64"');
    expect(html).toContain('-top-[7px] -right-[7px] z-10 w-[26px] h-[26px] rounded-full');
    expect(html).toContain('text-[16px] font-bold leading-[22px]');
    expect(html).toContain('px-[clamp(14px,5cqi,18px)]');
  });
});
