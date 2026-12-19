import { describe, expect, it } from 'vitest';
import { monthGrid, nextMinute, shiftDay, shiftMonth, validReminder } from '@/utils/calendarTime';

describe('local reminder calendar', () => {
  it('uses Monday first and includes every day even in six-row months', () => {
    const grid = monthGrid('2026-03');
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBe('2026-02-23');
    expect(grid[41]).toBe('2026-04-05');
    expect(monthGrid('2026-06')[0]).toBe('2026-06-01');
  });

  it('clamps month navigation and moves by calendar days', () => {
    expect(shiftMonth('2024-01-31', 1)).toBe('2024-02-29');
    expect(shiftMonth('2025-03-31', -1)).toBe('2025-02-28');
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-08', -1)).toBe('2026-03-07');
  });

  it('only accepts existing future local minutes', () => {
    const now = new Date(2026, 11, 31, 23, 59, 30).getTime();
    expect(nextMinute(now)).toBe('2027-01-01T00:00');
    expect(validReminder('2026-12-31T23:59', now)).toBe(false);
    expect(validReminder('2027-01-01T00:00', now)).toBe(true);
    expect(validReminder('2027-02-29T10:00', now)).toBe(false);
    expect(validReminder('', now)).toBe(false);
  });
});
