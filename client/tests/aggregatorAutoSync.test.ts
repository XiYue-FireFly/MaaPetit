
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AggregatorAutoReport, AggregatorAutoReportAck, AutoChannel, AutoObservation } from '../src/types/aggregator';
import * as service from '../src/services/aggregatorService';
import { buildPublishDraftIfDirty, clearPublishDraft, loadPublishDraft, PUBLISH_DRAFT_STORAGE_KEY, savePublishDraft } from '../src/components/aggregator/aggregatorDraft';
import { DEFAULT_VEGETABLE_CROPS, validateVegetableRows } from '../src/components/aggregator/aggregatorUtils';
import { buildTaskFailureHint } from '../src/utils/taskFailureHints';
import cn from '../src/i18n/locales/zh-CN';
import tw from '../src/i18n/locales/zh-TW';
import en from '../src/i18n/locales/en-US';
import ja from '../src/i18n/locales/ja-JP';
import ko from '../src/i18n/locales/ko-KR';
import { readFileSync } from 'node:fs';

const now = Date.parse('2026-12-09T12:00:00+08:00');
const identity = { starCode: 'SYNTHB02', authorName: 'Fixture', authorUid: '000000007' };
const previous = { starCode: 'SYNTHA01', authorName: 'Existing', authorUid: '000000008' };
const identityKey = 'maapetit.aggregator.identity';
const shopKey = 'maapetit.aggregator.owners.shop_items';
const vegetableKey = 'maapetit.aggregator.owners.vegetable_prices';
const accepted = { ok: true, matched: true };
const mismatched = { ok: true, matched: false };

const observation = (patch: Partial<AutoObservation> = {}): AutoObservation => ({
  cropName: null, price: null, trend: null, confidence: null, rawText: null, candidate: null,
  itemName: null, reason: null, ...patch,
});
const published = (id: string, patch: Partial<AutoChannel['published'][number]> = {}) => ({
  id, ownerToken: 'fixture-token-' + id, starCode: previous.starCode, cropName: null, price: null, itemName: null, ...patch,
});
function report(patch: Partial<AggregatorAutoReport> = {}): AggregatorAutoReport {
  const channel = (windowKey: string): AutoChannel => ({
    windowKey, items: [], itemNames: [], lowConfidenceItems: [], uncertainItems: [], published: [],
    status: 'draft', error: null,
  });
  return {
    schemaVersion: 1, updatedAt: new Date(now).toISOString(), reportId: 'report-1', mode: 'draft_only',
    identity, shop: channel('2026-12-09'), vegetablePrice: channel('2026-12-09#12'),
    consumedByUiReportId: null, ...patch,
  };
}
function useStorage(data = new Map<string, string>()) {
  const storage = {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void data.set(key, value)),
    removeItem: vi.fn((key: string) => void data.delete(key)),
  };
  vi.stubGlobal('localStorage', storage);
  return { data, storage };
}
let local: ReturnType<typeof useStorage>;
beforeEach(() => { local = useStorage(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function note(kind: string, detail: string): string {
  return kind === 'uncertain' ? '请先核对是否已发布 ' + detail : kind + ' ' + detail;
}
async function setup(value: unknown = report(), options: { editor?: 'shop' | 'vegetable_price'; clock?: number } = {}) {
  const { createAggregatorAutoSync } = await import('../src/components/aggregator/aggregatorAutoSync');
  const read = vi.fn<() => Promise<unknown>>().mockResolvedValue(value);
  const ack = vi.fn<(id: string) => Promise<AggregatorAutoReportAck>>().mockResolvedValue(accepted);
  const complete = vi.fn();
  const controller = createAggregatorAutoSync({
    read, ack, complete, note, getOpenDraft: () => options.editor, now: () => options.clock ?? now,
  });
  return { ...controller, read, ack, complete };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('automatic report consumption', () => {
  it.each([6, 12, 20])('FQ9-F03 rollover at %s preserves current credentials and an explicit review reminder', async hour => {
    const clock = Date.parse(`2026-12-09T${String(hour).padStart(2, '0')}:00:01+08:00`);
    const dto = report({ mode: 'auto_publish' });
    const channel = hour === 6 ? dto.shop : dto.vegetablePrice;
    channel.status = 'partial';
    channel.windowKey = hour === 6 ? '2026-12-09' : `2026-12-09#${hour}`;
    const item = hour === 6 ? { itemName: '旋律音响桌' } : { cropName: '小麦', price: 18 };
    channel.items.push(observation({ ...item, reason: 'publication_uncertain' }));
    channel.uncertainItems.push(observation({ ...item, reason: 'window_rollover' }));
    channel.published.push(published('rollover', { ...item, starCode: identity.starCode }));
    if (hour === 6) channel.itemNames.push('旋律音响桌');
    const sync = await setup(dto, { clock });
    await sync.sync();
    expect(service.getAggregatorOwnerTokens(hour === 6 ? 'shop_items' : 'vegetable_prices', clock).rollover).toBe('fixture-token-rollover');
    const draft = loadPublishDraft(hour === 6 ? 'shop' : 'vegetable_price');
    if (hour === 6) expect(draft).toMatchObject({ names: '', auto: { reviewNotes: [expect.stringContaining('请先核对是否已发布')] } });
    else expect(draft).toMatchObject({ vegetables: [{ cropName: '小麦', price: '', note: expect.stringContaining('请先核对是否已发布') }] });
    expect(sync.ack).toHaveBeenCalledExactlyOnceWith(dto.reportId);
  });
  it('integration distinguishes historical, pending and confirmed-unsent outcomes without guessing', async () => {
    const dto = report({ mode: 'auto_publish' });
    dto.vegetablePrice.status = 'partial';
    dto.vegetablePrice.items.push(
      observation({ cropName: '小麦', price: 18, reason: 'already_published' }),
      observation({ cropName: '水稻', price: 18, reason: 'not_published' }),
      observation({ cropName: '辣椒', price: 18, reason: 'publication_uncertain' }),
    );
    dto.shop.status = 'partial';
    dto.shop.itemNames.push('Historical', 'Unsent', 'Pending');
    dto.shop.items.push(
      observation({ itemName: 'Historical', reason: 'already_published' }),
      observation({ itemName: 'Unsent', reason: 'not_published' }),
      observation({ itemName: 'Pending', reason: 'publication_uncertain' }),
    );
    await (await setup(dto)).sync();
    expect(loadPublishDraft('shop')).toMatchObject({ names: 'Unsent', auto: { reviewNotes: ['请先核对是否已发布 Pending'] } });
    expect(loadPublishDraft('vegetable_price')).toMatchObject({ vegetables: [
      { cropName: '水稻', price: '18' }, { cropName: '辣椒', price: '', note: expect.stringContaining('请先核对是否已发布') },
    ] });
  });
  it('integration retains credentials but does not ack or expose drafts while publication is pending', async () => {
    const dto = report({ mode: 'auto_publish' });
    dto.shop.published.push(published('intermediate'));
    dto.shop.items.push(observation({ itemName: 'Pending', reason: 'publication_pending' }));
    const sync = await setup(dto);
    await sync.sync();
    expect(service.getAggregatorOwnerTokens('shop_items', now).intermediate).toBe('fixture-token-intermediate');
    expect(loadPublishDraft('shop')).toBeNull();
    expect(sync.ack).not.toHaveBeenCalled();
    expect(sync.complete).not.toHaveBeenCalled();
  });
  it('FE01 merges only valid identity and preserves existing empty-field fallbacks', async () => {
    service.setAggregatorIdentity(previous);
    const sync = await setup(report({ identity: { ...identity, authorName: ' ', authorUid: '' } }));
    await sync.sync();
    expect(service.getAggregatorIdentity()).toEqual({ ...previous, starCode: identity.starCode });
    sync.read.mockResolvedValue(report({ ...report(), reportId: 'report-2' }));
    await sync.sync();
    expect(service.getAggregatorIdentity()).toEqual(identity);
    sync.read.mockResolvedValue(report({ reportId: 'report-3', identity: { ...previous, starCode: 'INVALID' } }));
    await sync.sync();
    expect(service.getAggregatorIdentity()).toEqual(identity);
    sync.read.mockResolvedValue(null);
    local.storage.setItem.mockClear();
    await sync.sync();
    expect(local.storage.setItem).not.toHaveBeenCalled();
  });

  it('FE02 persists and reads back both channels before ack, including cross-account and existing IDs', async () => {
    service.setAggregatorOwnerToken('shop_items', 'prior', 'fixture-prior', now);
    const dto = report();
    dto.shop.published.push(published('account-a'), published('account-b', { starCode: identity.starCode }));
    dto.vegetablePrice.published.push(published('crop-1'));
    const sync = await setup(dto);
    sync.ack.mockImplementation(async () => {
      for (const key of [shopKey, vegetableKey, identityKey]) {
        const writeIndex = local.storage.setItem.mock.calls.findLastIndex(([candidate]) => candidate === key);
        const readIndex = local.storage.getItem.mock.calls.findLastIndex(([candidate]) => candidate === key);
        expect(writeIndex).toBeGreaterThanOrEqual(0);
        expect(local.storage.getItem.mock.invocationCallOrder[readIndex])
          .toBeGreaterThan(local.storage.setItem.mock.invocationCallOrder[writeIndex]);
      }
      expect(service.getAggregatorOwnerTokens('shop_items', now)).toEqual({
        prior: 'fixture-prior', 'account-a': 'fixture-token-account-a', 'account-b': 'fixture-token-account-b',
      });
      expect(service.getAggregatorOwnerTokens('vegetable_prices', now)).toEqual({ 'crop-1': 'fixture-token-crop-1' });
      return accepted;
    });
    await sync.sync();
    expect(sync.ack).toHaveBeenCalledExactlyOnceWith(dto.reportId);
    expect(sync.complete).toHaveBeenCalledWith({ kind: 'synced', published: true, review: false }, false);
  });

  it.each([
    ['2026-12-09T05:59:59+08:00', false, true],
    ['2026-12-09T06:00:00+08:00', true, true],
    ['2026-12-09T11:59:59+08:00', true, true],
    ['2026-12-09T12:00:00+08:00', true, false],
    ['2026-12-09T19:59:59+08:00', true, false],
    ['2026-12-09T20:00:00+08:00', true, false],
  ])('FE03 only restores the channel window at %s, regardless of updatedAt', async (time, shopCurrent, vegetableCurrent) => {
    const clock = Date.parse(time);
    const dto = report({ updatedAt: new Date(clock).toISOString() });
    dto.shop.published.push(published('shop-1'));
    dto.vegetablePrice.windowKey = '2026-12-08#20';
    dto.vegetablePrice.published.push(published('crop-1'));
    service.setAggregatorOwnerToken('featured_flowers', 'other', 'fixture-other', clock);
    await (await setup(dto, { clock })).sync();
    expect(service.getAggregatorOwnerTokens('shop_items', clock)).toEqual(shopCurrent ? { 'shop-1': 'fixture-token-shop-1' } : {});
    expect(service.getAggregatorOwnerTokens('vegetable_prices', clock)).toEqual(vegetableCurrent ? { 'crop-1': 'fixture-token-crop-1' } : {});
    expect(service.getAggregatorOwnerTokens('featured_flowers', clock)).toEqual({ other: 'fixture-other' });
  });

  it('FE04 skips unusable credentials, preserves other IDs and does not repeat a consumed report', async () => {
    service.setAggregatorOwnerToken('shop_items', 'prior', 'fixture-prior', now);
    const dto = report();
    dto.shop.published.push(published('same'), published('same'), published(''), published('toString', { ownerToken: null }));
    const sync = await setup(dto);
    await sync.sync();
    expect(service.getAggregatorOwnerTokens('shop_items', now)).toEqual({ prior: 'fixture-prior', same: 'fixture-token-same' });
    expect(service.getAggregatorOwnerTokens('shop_items', now)['toString']).toBeUndefined();
    local.storage.setItem.mockClear();
    await sync.sync();
    expect(local.storage.setItem).not.toHaveBeenCalled();
    expect(sync.ack).toHaveBeenCalledOnce();
  });

  it.each([
    [identityKey, 'quota'], [shopKey, 'security'], [PUBLISH_DRAFT_STORAGE_KEY, 'quota'],
    [identityKey, 'read'], [shopKey, 'read'], [PUBLISH_DRAFT_STORAGE_KEY, 'read'],
  ])('FE05 blocks consumption when %s fails with %s', async (key, failure) => {
    const dto = report();
    dto.shop.published.push(published('post-1'));
    dto.shop.itemNames.push('Tea');
    const sync = await setup(dto);
    let written = false;
    local.storage.setItem.mockImplementation((target, value) => {
      if (target === key && failure !== 'read') {
        throw new DOMException('fixture-token-post-1', failure === 'quota' ? 'QuotaExceededError' : 'SecurityError');
      }
      local.data.set(target, value);
      if (target === key) written = true;
    });
    local.storage.getItem.mockImplementation(target => {
      if (target === key && written && failure === 'read') throw new DOMException('secret', 'SecurityError');
      return local.data.get(target) ?? null;
    });
    await sync.sync();
    expect(sync.ack).not.toHaveBeenCalled();
    expect(sync.complete).toHaveBeenCalledExactlyOnceWith({ kind: 'storage' }, false);
  });

  it.each([
    [identityKey, 'unchanged'], [shopKey, 'truncated'], [PUBLISH_DRAFT_STORAGE_KEY, 'wrong-key'],
    [shopKey, 'drop-entry'], [identityKey, 'stale-read'],
  ])('FE06 rejects a silent %s write failure (%s)', async (key, failure) => {
    const dto = report();
    dto.shop.itemNames.push('Tea');
    dto.shop.published.push(published('post-1'), published('post-2'));
    service.setAggregatorIdentity(previous);
    const stale = local.data.get(key) ?? null;
    local.storage.getItem.mockImplementation(target => target === key && failure === 'stale-read' ? stale : local.data.get(target) ?? null);
    local.storage.setItem.mockImplementation((target, value) => {
      if (target !== key) return void local.data.set(target, value);
      if (failure === 'wrong-key') local.data.set('wrong-key', value);
      if (failure === 'truncated') local.data.set(target, value.slice(0, -1));
      if (failure === 'stale-read') local.data.set(target, value);
      if (failure === 'drop-entry') {
        const entry = JSON.parse(value);
        delete entry.tokens['post-2'];
        local.data.set(target, JSON.stringify(entry));
      }
    });
    const sync = await setup(dto);
    await sync.sync();
    expect(sync.ack).not.toHaveBeenCalled();
    expect(sync.complete).toHaveBeenCalledExactlyOnceWith({ kind: 'storage' }, false);
  });

  it('FE07 retries an ack failure using the already durable draft and credentials', async () => {
    const dto = report();
    dto.shop.itemNames.push('Tea');
    dto.shop.published.push(published('post-1'));
    const sync = await setup(dto);
    sync.ack.mockRejectedValueOnce(new Error('private acknowledgement failure'));
    await sync.sync();
    const firstDraft = loadPublishDraft('shop');
    expect(firstDraft).toMatchObject({ names: 'Tea' });
    expect(service.getAggregatorOwnerTokens('shop_items', now)).toEqual({ 'post-1': 'fixture-token-post-1' });
    expect(sync.complete).toHaveBeenLastCalledWith({ kind: 'failed' }, false);
    local.storage.setItem.mockClear();
    await sync.sync();
    expect(sync.ack).toHaveBeenCalledTimes(2);
    expect(loadPublishDraft('shop')).toEqual(firstDraft);
    expect(local.storage.setItem).not.toHaveBeenCalled();
    expect(sync.complete).toHaveBeenLastCalledWith({ kind: 'synced', published: true, review: false }, false);
  });

  it('FE06 rechecks earlier credentials after the last required draft write', async () => {
    const dto = report();
    dto.shop.published.push(published('post-1'));
    dto.shop.itemNames.push('Tea');
    local.storage.setItem.mockImplementation((key, value) => {
      local.data.set(key, value);
      if (key === PUBLISH_DRAFT_STORAGE_KEY) local.data.delete(shopKey);
    });
    const sync = await setup(dto);
    await sync.sync();
    expect(sync.ack).not.toHaveBeenCalled();
    expect(sync.complete).toHaveBeenCalledExactlyOnceWith({ kind: 'storage' }, false);
  });

  it('FE09 leaves unknown crops and invalid prices for manual review', async () => {
    const { buildAutoPublishDrafts } = await import('../src/components/aggregator/aggregatorAutoSync');
    const dto = report();
    dto.vegetablePrice.items.push(
      observation({ cropName: '未登记作物', price: 18 }),
      ...[NaN, Infinity, true, null].map(price => observation({ cropName: '辣椒', price: price as number | null })),
    );
    const built = buildAutoPublishDrafts(dto, identity, note);
    const cropDraft = built.vegetable_price;
    expect(cropDraft?.vegetables[0]).toMatchObject({ cropName: '', price: '18', note: expect.stringContaining('未登记作物') });
    expect(cropDraft?.vegetables.slice(1).map(row => row.price)).toEqual(['', '', '', '']);
    savePublishDraft('vegetable_price', cropDraft);
    const draft = loadPublishDraft('vegetable_price');
    expect(draft).toMatchObject({ vegetables: [{ cropName: '' }, ...Array.from({ length: 4 }, () => ({ price: '' }))] });
    if (draft?.channel !== 'vegetable_price') throw new Error('Expected a vegetable draft');
    expect(validateVegetableRows(draft.vegetables)?.code).toBe('crop_required');
  });

  it.each([false, true])('FE10 protects a hand-written draft or an open editor (%s)', async open => {
    if (!open) savePublishDraft('shop', { names: 'Manual draft' });
    const dto = report();
    dto.shop.itemNames.push('Automated draft');
    dto.vegetablePrice.items.push(observation({ cropName: '百香果', price: 0 }));
    const options = { editor: open ? 'shop' as const : undefined };
    const sync = await setup(dto, options);
    await sync.sync();
    expect(loadPublishDraft('shop')).toEqual(open ? null : { channel: 'shop', names: 'Manual draft' });
    expect(loadPublishDraft('vegetable_price')).toMatchObject({ vegetables: [{ cropName: '百香果', price: '0' }] });
    expect(sync.ack).not.toHaveBeenCalled();
    expect(sync.complete).toHaveBeenLastCalledWith({ kind: 'conflict', channels: ['shop'] }, false);
    clearPublishDraft('shop');
    options.editor = undefined;
    await sync.sync();
    expect(loadPublishDraft('shop')).toMatchObject({ names: 'Automated draft' });
    expect(sync.ack).toHaveBeenCalledOnce();
  });

  it('FE11 excludes published entries and retains uncertain items and overflow for review', async () => {
    const dto = report();
    dto.vegetablePrice.status = 'partial';
    dto.vegetablePrice.items.push(...[
      { cropName: '百香果', price: 0 }, { cropName: '小麦', price: 20 }, { cropName: '水稻', price: 12 },
    ].map(observation));
    dto.vegetablePrice.lowConfidenceItems.push(observation({ cropName: '辣椒', price: 9 }));
    dto.vegetablePrice.uncertainItems.push(observation({ cropName: '水稻', price: 12 }));
    dto.vegetablePrice.published.push(published('crop-1', { cropName: '百香果', price: 0, starCode: identity.starCode }));
    const overflow = Array.from({ length: 280 }, (_, i) => 'Item' + String(i).padStart(11, '0'));
    dto.shop.status = 'partial';
    dto.shop.itemNames.push('Sent', 'Check', 'Shared', ...overflow);
    dto.shop.lowConfidenceItems.push(observation({ rawText: 'unverified item' }));
    dto.shop.uncertainItems.push(observation({ itemName: 'Check' }));
    dto.shop.published.push(published('post-1', { itemName: 'Sent', starCode: identity.starCode }), published('post-2', { itemName: 'Shared' }));
    const sync = await setup(dto);
    await sync.sync();
    expect(loadPublishDraft('vegetable_price')).toMatchObject({ vegetables: [
      { cropName: '小麦', price: '20' },
      { cropName: '辣椒', price: '9', note: expect.stringContaining('lowConfidence') },
      { cropName: '水稻', price: '', note: expect.stringContaining('请先核对是否已发布') },
    ] });
    const shop = loadPublishDraft('shop');
    expect(shop).toMatchObject({
      names: ['Shared', ...overflow].join('\n'),
      auto: { reviewNotes: [expect.stringContaining('Check'), expect.stringContaining('unverified item')] },
    });
    if (shop?.channel !== 'shop') throw new Error('Expected a shop draft');
    const edited = buildPublishDraftIfDirty('shop', { names: 'New item\n' + shop.names, identity }, identity, shop.auto);
    savePublishDraft('shop', edited);
    expect(loadPublishDraft('shop')).toMatchObject({ names: 'New item\n' + ['Shared', ...overflow].join('\n') });
    expect(sync.complete).toHaveBeenCalledWith({ kind: 'synced', published: true, review: true }, false);
  });

  it('FE12 preserves independent channels, legacy content-only drafts and the draft sanitizers', async () => {
    savePublishDraft('wanted', { itemName: 'Lamp', itemCount: '1', post: 'Post' });
    savePublishDraft('featured_flower', { flowers: [{ flower: '雏菊', starCode: previous.starCode }] });
    savePublishDraft('consignment', { consignments: [{ itemName: 'C', itemCount: '1' }] });
    savePublishDraft('shop', { names: 'x'.repeat(4100) });
    expect(loadPublishDraft('shop')).toEqual({ channel: 'shop', names: 'x'.repeat(4000) });
    clearPublishDraft('shop');
    const dto = report();
    dto.shop.itemNames.push('Tea');
    await (await setup(dto)).sync();
    expect(loadPublishDraft('wanted')).toMatchObject({ itemName: 'Lamp' });
    expect(loadPublishDraft('featured_flower')).toMatchObject({ flowers: [{ starCode: previous.starCode }] });
    expect(loadPublishDraft('consignment')).toMatchObject({ consignments: [{ itemName: 'C' }] });
    clearPublishDraft('shop');
    expect(loadPublishDraft('shop')).toBeNull();
    expect(loadPublishDraft('wanted')).not.toBeNull();
  });

  it('FE11 puts ambiguous attempted items in review and keeps the unsent batch remainder editable', async () => {
    const dto = report({ mode: 'auto_publish' });
    dto.shop.status = 'partial';
    dto.shop.itemNames.push(...Array.from({ length: 51 }, (_, i) => 'Item' + i));
    dto.shop.published.push(published('post-1', { itemName: 'Item0', starCode: identity.starCode }));
    await (await setup(dto)).sync();
    expect(loadPublishDraft('shop')).toMatchObject({
      names: 'Item50',
      auto: { reviewNotes: Array.from({ length: 49 }, (_, i) => '请先核对是否已发布 Item' + (i + 1)) },
    });
  });

  it('FE13 coalesces mount, focus and refresh during both read and ack', async () => {
    const read = deferred<AggregatorAutoReport>();
    const ack = deferred<AggregatorAutoReportAck>();
    const ackStarted = deferred<void>();
    const sync = await setup();
    const dto = report();
    dto.shop.published.push(published('post-1'));
    sync.read.mockReturnValue(read.promise);
    sync.ack.mockImplementation(() => { ackStarted.resolve(); return ack.promise; });
    const mounted = sync.sync();
    expect(sync.sync()).toBe(mounted);
    expect(sync.sync(true)).toBe(mounted);
    read.resolve(dto);
    await ackStarted.promise;
    expect(sync.sync(true)).toBe(mounted);
    expect(sync.complete).not.toHaveBeenCalled();
    ack.resolve(accepted);
    await mounted;
    expect(sync.read).toHaveBeenCalledOnce();
    expect(sync.ack).toHaveBeenCalledOnce();
    expect(sync.complete).toHaveBeenCalledExactlyOnceWith({ kind: 'synced', published: true, review: false }, true);
  });

  it('FE14 ignores null, consumed and repeated IDs, then rereads a mismatched ack for a newer ID', async () => {
    const sync = await setup(null);
    await sync.sync();
    sync.read.mockResolvedValueOnce(report({ consumedByUiReportId: 'report-1' }));
    await sync.sync();
    expect(sync.complete).not.toHaveBeenCalled();
    sync.read.mockResolvedValueOnce(report());
    await sync.sync();
    sync.read.mockResolvedValueOnce(report());
    await sync.sync();
    expect(sync.ack).toHaveBeenCalledOnce();
    sync.read.mockResolvedValueOnce(report({ reportId: 'stale-report' })).mockResolvedValueOnce(report({ reportId: 'new-report' }));
    sync.ack.mockResolvedValueOnce(mismatched);
    await sync.sync();
    expect(sync.ack.mock.calls).toEqual([['report-1'], ['stale-report'], ['new-report']]);
    expect(sync.complete).toHaveBeenCalledTimes(2);
  });

  it('FE15 cancels a delayed read across cleanup and remount', async () => {
    const delayed = deferred<AggregatorAutoReport>();
    const old = await setup();
    old.read.mockReturnValue(delayed.promise);
    const pending = old.sync();
    old.dispose();
    const newMount = await setup(report({ reportId: 'new', identity: previous }));
    await newMount.sync();
    delayed.resolve(report());
    await pending;
    expect(old.ack).not.toHaveBeenCalled();
    expect(old.complete).not.toHaveBeenCalled();
    expect(service.getAggregatorIdentity()).toEqual(previous);
    expect(newMount.ack).toHaveBeenCalledExactlyOnceWith('new');
  });

  it('FE14 advances an untouched draft when the replacement report carries the same contents', async () => {
    const dto = report();
    dto.shop.itemNames.push('Tea');
    const sync = await setup(dto);
    sync.read.mockResolvedValueOnce(dto).mockResolvedValueOnce({ ...dto, reportId: 'new-report' });
    sync.ack.mockResolvedValueOnce(mismatched);
    await sync.sync();
    expect(sync.ack.mock.calls).toEqual([['report-1'], ['new-report']]);
    expect(loadPublishDraft('shop')).toMatchObject({ names: 'Tea', auto: { reportId: 'new-report' } });
    expect(sync.complete).toHaveBeenCalledExactlyOnceWith({ kind: 'synced', published: false, review: false }, false);
  });

  it('FE16 surfaces read/ack failures and bounds re-reading the same mismatched report', async () => {
    service.setAggregatorIdentity(previous);
    savePublishDraft('shop', { names: 'Manual' });
    const sync = await setup();
    sync.read.mockRejectedValueOnce(new Error('bad read')).mockResolvedValueOnce({ ...report(), shop: {} });
    await sync.sync();
    await sync.sync();
    expect(sync.ack).not.toHaveBeenCalled();
    expect(service.getAggregatorIdentity()).toEqual(previous);
    expect(loadPublishDraft('shop')).toEqual({ channel: 'shop', names: 'Manual' });
    sync.ack.mockResolvedValueOnce(mismatched).mockResolvedValueOnce({ ok: false, matched: true });
    await sync.sync();
    expect(sync.read).toHaveBeenCalledTimes(4);
    expect(sync.ack).toHaveBeenCalledOnce();
    expect(sync.complete).toHaveBeenLastCalledWith({ kind: 'failed' }, false);
    await sync.sync();
    expect(sync.complete).toHaveBeenLastCalledWith({ kind: 'failed' }, false);
    await sync.sync();
    expect(sync.complete).toHaveBeenLastCalledWith({ kind: 'synced', published: false, review: false }, false);
  });

  it.each(['published', 'draft', 'skipped_duplicate', 'partial', 'failed', 'skipped'])('FE17 accepts the Rust camelCase shape with status %s', async status => {
    const dto = JSON.parse(JSON.stringify(report()));
    dto.shop.status = status;
    dto.shop.error = 'private backend detail';
    dto.shop.published.push(published('legacy-post', { starCode: null }));
    const sync = await setup(dto);
    await sync.sync();
    expect(sync.ack).toHaveBeenCalledOnce();
  });

  it.each([
    { schemaVersion: 2 }, { reportId: '../wrong' }, { consumedByUiReportId: false },
    { shop: { ...report().shop, uncertainItems: undefined } },
    { shop: { ...report().shop, published: [{ id: 'post', owner_token: 'private' }] } },
  ])('FE17 rejects malformed DTO fields without storing or acknowledging', async patch => {
    const sync = await setup({ ...report(), ...patch });
    await sync.sync();
    expect(local.storage.setItem).not.toHaveBeenCalled();
    expect(sync.ack).not.toHaveBeenCalled();
    expect(sync.complete).toHaveBeenCalledExactlyOnceWith({ kind: 'failed' }, false);
  });

  it('FE18 assigns credentials only to the origin that consumed them', async () => {
    const dto = report();
    dto.shop.published.push(published('post'));
    const a = await setup(dto);
    a.ack.mockImplementation(async id => {
      dto.consumedByUiReportId = id;
      dto.shop.published[0].ownerToken = null;
      return accepted;
    });
    await a.sync();
    useStorage();
    const b = await setup(dto);
    await b.sync();
    expect(service.getAggregatorOwnerTokens('shop_items', now)).toEqual({});
    expect(b.ack).not.toHaveBeenCalled();
    useStorage(local.data);
    expect(service.getAggregatorOwnerTokens('shop_items', now)).toEqual({ post: 'fixture-token-post' });
  });

  it('FE21 reports failure through fixed result codes with no sensitive runtime output', async () => {
    const error = new Error([identity.starCode, identity.authorUid, 'fixture-token-post'].join(' '));
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    const consoleError = vi.spyOn(console, 'error');
    const sync = await setup();
    sync.read.mockRejectedValueOnce(error);
    sync.ack.mockRejectedValueOnce(error);
    await sync.sync();
    await sync.sync();
    expect(sync.complete.mock.calls).toEqual([[{ kind: 'failed' }, false], [{ kind: 'failed' }, false]]);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('FE22 keeps edits made after a partially successful absorb pending on disk', async () => {
    const dto = report();
    dto.shop.itemNames.push('Collected');
    dto.vegetablePrice.items.push(observation({ cropName: '百香果', price: 48 }));
    const sync = await setup(dto);
    sync.ack.mockRejectedValueOnce(new Error('disk failure'));
    await sync.sync();
    const staged = loadPublishDraft('shop');
    if (staged?.channel !== 'shop') throw new Error('Expected a shop draft');
    const edited = buildPublishDraftIfDirty('shop', { names: 'User revised', identity }, identity, staged.auto);
    savePublishDraft('shop', edited);
    await sync.sync();
    expect(loadPublishDraft('shop')).toMatchObject({ names: 'User revised' });
    expect(sync.ack).toHaveBeenCalledOnce();
    expect(sync.complete).toHaveBeenLastCalledWith({ kind: 'conflict', channels: ['shop'] }, false);
    clearPublishDraft('shop');
    await sync.sync();
    expect(loadPublishDraft('shop')).toMatchObject({ names: 'Collected' });
    expect(sync.ack).toHaveBeenCalledTimes(2);
  });
});

const crops = [
  ['小麦', 6, 24], ['辣椒', 6, 24], ['水稻', 6, 24], ['番茄', 12, 48], ['菠萝', 12, 48],
  ['卷心菜', 12, 48], ['玉米', 12, 48], ['土豆', 12, 48], ['甜瓜', 12, 48], ['胡萝卜', 12, 48],
  ['茄子', 12, 48], ['黄瓜', 12, 48], ['草莓', 12, 48], ['百香果', 0, 48],
] as const;
it.each(crops)('FE08 round-trips %s and both numeric price endpoints through editing', async (cropName, min, max) => {
  expect(DEFAULT_VEGETABLE_CROPS).toContain(cropName);
  expect(service.CROP_PRICE_RANGES[cropName]).toEqual([min, max]);
  const dto = report();
  dto.vegetablePrice.items.push(observation({ cropName, price: min }), observation({ cropName, price: max }));
  const sync = await setup(dto);
  await sync.sync();
  const draft = loadPublishDraft('vegetable_price');
  expect(draft).toMatchObject({ vegetables: [{ cropName, price: String(min) }, { cropName, price: String(max) }] });
  if (draft?.channel !== 'vegetable_price') throw new Error('Expected a vegetable draft');
  const edited = { vegetables: draft.vegetables.map(row => ({ ...row, note: 'Reviewed' })) };
  savePublishDraft('vegetable_price', buildPublishDraftIfDirty('vegetable_price', edited, identity, draft.auto));
  expect(loadPublishDraft('vegetable_price')).toMatchObject(edited);
});

it('FE19 matches all locale leaves and provides every new message in each language', () => {
  function flatten(value: unknown, prefix = ''): Record<string, unknown> {
    if (!value || typeof value !== 'object') return { [prefix]: value };
    return Object.assign({}, ...Object.entries(value).map(([key, child]) => flatten(child, prefix ? prefix + '.' + key : key)));
  }
  const leaves = [cn, tw, en, ja, ko].map(locale => flatten(locale));
  const keys = Object.keys(leaves[0]).sort();
  for (const locale of leaves) {
    expect(Object.keys(locale).sort()).toEqual(keys);
    for (const key of ['synced', 'failed', 'storage', 'conflict', 'review', 'uncertain', 'unknownCrop', 'invalidPrice', 'lowConfidence', 'overflow']) {
      expect(locale['aggregator.autoSync.' + key]).toMatch(/\S/);
    }
    expect(locale['taskRuntime.failureHints.glen_shop_publish']).toMatch(/\S/);
  }
});

it('FE20 keeps the Stage B task foreground-only and supplies an actionable failure hint', async () => {
  const { isTaskBackgroundAllowed } = await import('../src/stores/helpers');
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const config = JSON.parse(read('../../tasks/Routine.json'));
  const task = config.task.find(({ name }: { name: string }) => name === 'glen_shop_publish');
  expect(task).toMatchObject({
    default_check: false, group: ['routine'], controller: ['petit_windows'], entry: 'MaaPetit_GlenShopPublish',
    option: ['GlenShop_Scope', 'GlenShop_PublishMode', 'GlenShop_AutoEnableStarCode', 'GlenShop_Identity'],
  });
  const pipeline = JSON.parse(read('../../resource/pipeline/common.json'));
  expect(pipeline.MaaPetit_GlenShopPublish).toMatchObject({ custom_action: 'maapetit.glen_shop_publish', timeout: 300000 });
  expect(read('../../agent/main.py')).toContain('import agent.action.glen_shop_publish');
  expect(read('../../agent/action/glen_shop_publish.py')).toContain('maapetit.glen_shop_publish');
  expect(isTaskBackgroundAllowed('glen_shop_publish', true)).toBe(false);
  expect(buildTaskFailureHint({ entryName: 'glen_shop_publish', taskLabel: 'Glen shop' }))
    .toBe('taskRuntime.failureHints.glen_shop_publish');
});
