import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addAggregatorItemSubscription,
  buildAggregatorReminderItemText,
  defaultAggregatorReminderTime,
  dispatchDueAggregatorItemSubscriptions,
  listingMatchesSubscription,
  loadAggregatorItemSubscriptions,
  loadSavedAggregatorFavoriteNames,
  MAX_ITEM_SUBSCRIPTIONS,
  MAX_STAR_CODES_PER_ITEM,
  normalizeSubscriptionItemName,
  removeAggregatorItemSubscription,
  sanitizeAggregatorItemSubscriptions,
  saveAggregatorItemSubscriptions,
  toDateTimeLocalValue,
  updateAggregatorItemSubscription,
} from '../src/components/aggregator/aggregatorItemSubscriptions';

const subscriptionsKey = 'maapetit.aggregator.itemSubscriptions';
const favoritesKey = 'maapetit.aggregator.favorites';
let values: Map<string, string>;

beforeEach(() => {
  values = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('aggregator item subscriptions', () => {
  it('defaults to tomorrow at 09:00 local time and formats datetime-local values', () => {
    const now = new Date(2026, 11, 14, 16, 20).getTime();
    const reminder = new Date(defaultAggregatorReminderTime(now));

    expect(reminder.getDate()).toBe(new Date(now).getDate() + 1);
    expect(reminder.getHours()).toBe(9);
    expect(reminder.getMinutes()).toBe(0);
    expect(toDateTimeLocalValue(reminder.getTime())).toBe('2026-12-15T09:00');
  });

  it('normalizes names, rejects duplicate reminders, saves, updates, and removes items', () => {
    const reminder = 1_800_000_000_000;
    const added = addAggregatorItemSubscription([], '  ＡＢ  ', reminder);
    expect(added.status).toBe('added');
    expect(added.subscriptions[0].itemName).toBe('AB');
    expect(normalizeSubscriptionItemName(' AB ')).toBe('ab');
    expect(addAggregatorItemSubscription(added.subscriptions, 'ab', reminder).status).toBe('duplicate');
    expect(saveAggregatorItemSubscriptions(added.subscriptions)).toBe(true);
    expect(loadAggregatorItemSubscriptions()).toEqual(added.subscriptions);

    const updated = updateAggregatorItemSubscription(added.subscriptions, added.subscriptions[0].id, reminder + 60_000);
    expect(updated[0].remindAt).toBe(reminder + 60_000);
    expect(updated[0].sentAt).toBeUndefined();
    expect(removeAggregatorItemSubscription(updated, updated[0].id)).toEqual([]);
  });

  it('caps stored subscriptions and truncates names by Unicode code point', () => {
    const name = `${'x'.repeat(63)}😀tail`;
    const added = addAggregatorItemSubscription([], name, 1_800_000_000_000);
    expect(Array.from(added.subscriptions[0].itemName)).toHaveLength(64);
    expect(added.subscriptions[0].itemName.endsWith('😀')).toBe(true);

    const atLimit = Array.from({ length: MAX_ITEM_SUBSCRIPTIONS }, (_, index) => ({
      id: `id-${index}`,
      itemName: `item-${index}`,
      remindAt: 1_800_000_000_000 + index,
    }));
    values.set(subscriptionsKey, JSON.stringify([...atLimit, { id: 'overflow', itemName: 'overflow', remindAt: 1_900_000_000_000 }]));
    expect(sanitizeAggregatorItemSubscriptions(JSON.parse(values.get(subscriptionsKey) ?? '[]'))).toHaveLength(MAX_ITEM_SUBSCRIPTIONS);
    expect(addAggregatorItemSubscription(atLimit, 'new item', 1_900_000_000_000).status).toBe('limit');
  });

  it('reads favorites as item names only and matches names in bundled shop listings', () => {
    values.set(favoritesKey, JSON.stringify([
      { itemName: '小麦', authorName: 'ignored', starCode: 'SECRET' },
      { itemName: ' 小麦 ', starCode: 'ALSO_IGNORED' },
      { itemName: '蓝莓' },
      { itemName: 4 },
    ]));

    expect(loadSavedAggregatorFavoriteNames()).toEqual(['小麦', '蓝莓']);
    expect(listingMatchesSubscription('小麦', '小麦、水稻')).toBe(true);
    expect(listingMatchesSubscription('小麦', '丰硕小麦')).toBe(false);
  });

  it('limits each reminder to five unique star codes and explains missing stock or codes', async () => {
    const subscription = { id: 'due', itemName: '小麦', remindAt: 10 };
    const listings = Array.from({ length: 120 }, (_, index) => ({
      id: index,
      item_name: '小麦、水稻',
      star_code: `CODE${String(index).padStart(4, '0')}`,
      author_name: `publisher-${index}`,
    }));
    let sent = '';
    const result = await dispatchDueAggregatorItemSubscriptions(
      [subscription],
      10,
      async () => listings,
      async (_title, content) => { sent = content; return true; },
    );

    expect(result.sentIds).toEqual(['due']);
    expect(sent.match(/CODE\d{4}/g)).toHaveLength(MAX_STAR_CODES_PER_ITEM);
    expect(sent).not.toContain('publisher-');
    expect(buildAggregatorReminderItemText('小麦', [])).toContain('没有查到在售记录');
    expect(buildAggregatorReminderItemText('小麦', [{ id: 1, item_name: '小麦' }])).toContain('没有可用星空码');
  });

  it('does not mark future, failed lookup, or failed delivery reminders as sent', async () => {
    const subscriptions = [
      { id: 'future', itemName: '梨', remindAt: 20 },
      { id: 'lookup-failed', itemName: '麦芽糖', remindAt: 5 },
      { id: 'delivery-failed', itemName: '蜜桃', remindAt: 5 },
    ];
    const result = await dispatchDueAggregatorItemSubscriptions(
      subscriptions,
      10,
      async (name) => { if (name === '麦芽糖') throw new Error('network'); return [{ id: 1, item_name: '蜜桃', star_code: 'AA11BB22' }]; },
      async () => false,
    );

    expect(result.sentIds).toEqual([]);
    expect(result.retryIds.sort()).toEqual(['delivery-failed', 'lookup-failed']);
    expect(result.retryIds).not.toContain('future');
  });

  it('skips sending if a due item was edited or removed during the lookup', async () => {
    const notify = vi.fn(async () => true);
    const result = await dispatchDueAggregatorItemSubscriptions(
      [{ id: 'due', itemName: '梨', remindAt: 5 }],
      10,
      async () => [{ id: 1, item_name: '梨', star_code: 'AA11BB22' }],
      notify,
      undefined,
      () => false,
    );

    expect(notify).not.toHaveBeenCalled();
    expect(result.sentIds).toEqual([]);
    expect(result.retryIds).toEqual(['due']);
  });

  it('contains localStorage read and write failures', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('read denied'); },
      setItem: () => { throw new Error('write denied'); },
    });
    expect(loadAggregatorItemSubscriptions()).toEqual([]);
    expect(loadSavedAggregatorFavoriteNames()).toEqual([]);
    expect(saveAggregatorItemSubscriptions([])).toBe(false);
  });
});
