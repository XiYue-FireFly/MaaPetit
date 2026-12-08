
import { isValidStarCode, mergeAutoAggregatorIdentity, mergeAutoAggregatorOwnerTokens } from '@/services/aggregatorService';
import type { AggregatorAutoReport, AggregatorAutoReportAck, AggregatorIdentity, AutoChannel, AutoObservation } from '@/types/aggregator';
import { autoObservationPrice, persistAutoPublishDraft, type ShopPublishDraft, type VegetablePublishDraft } from './aggregatorDraft';
import { DEFAULT_VEGETABLE_CROPS } from './aggregatorUtils';

type AutoDraftChannel = 'shop' | 'vegetable_price';
type ReviewKind = 'uncertain' | 'lowConfidence' | 'unknownCrop' | 'invalidPrice';
type ReviewNote = (kind: ReviewKind, detail: string) => string;
type AutoSyncResult =
  | { kind: 'synced'; published: boolean; review: boolean }
  | { kind: 'conflict'; channels: AutoDraftChannel[] }
  | { kind: 'storage' | 'failed' | 'idle' };

const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const nullableString = (value: unknown) => value === null || typeof value === 'string';
const nullableNumber = (value: unknown) => value === null || typeof value === 'number' && Number.isFinite(value);
const arrayOf = (values: unknown, matches: (value: unknown) => boolean) => Array.isArray(values) && values.every(matches);
const observationFields = ['cropName', 'trend', 'rawText', 'candidate', 'itemName', 'reason'];
const channelStatuses = new Set(['published', 'draft', 'skipped_duplicate', 'partial', 'failed', 'skipped']);

function isObservation(value: unknown): boolean {
  return object(value) && observationFields.every(field => nullableString(value[field]))
    && nullableNumber(value.price) && nullableNumber(value.confidence);
}

function isAutoChannel(value: unknown): boolean {
  return object(value)
    && typeof value.windowKey === 'string' && channelStatuses.has(value.status as string) && nullableString(value.error)
    && arrayOf(value.items, isObservation) && arrayOf(value.itemNames, item => typeof item === 'string')
    && arrayOf(value.lowConfidenceItems, isObservation) && arrayOf(value.uncertainItems, isObservation)
    && arrayOf(value.published, item => object(item) && typeof item.id === 'string'
      && ['ownerToken', 'starCode', 'cropName', 'itemName'].every(field => nullableString(item[field]))
      && nullableNumber(item.price));
}

function isAutoReport(value: unknown): value is AggregatorAutoReport {
  return object(value) && value.schemaVersion === 1
    && typeof value.updatedAt === 'string' && safeId(value.reportId)
    && (value.consumedByUiReportId === null || safeId(value.consumedByUiReportId))
    && (value.mode === 'draft_only' || value.mode === 'auto_publish')
    && object(value.identity) && ['starCode', 'authorName', 'authorUid'].every(field => typeof (value.identity as Record<string, unknown>)[field] === 'string')
    && isAutoChannel(value.shop) && isAutoChannel(value.vegetablePrice);
}

function publishedForDraft(channel: AutoChannel, identity: AggregatorIdentity) {
  return channel.published.filter(post => {
    if (!safeId(post.id)) return false;
    const code = post.starCode?.trim().toUpperCase();
    return !code || !isValidStarCode(code) || !identity.starCode || identity.starCode === code;
  });
}

const cropKey = (item: Pick<AutoObservation, 'cropName' | 'price'>) => JSON.stringify([item.cropName?.trim(), autoObservationPrice(item.price)]);
const observationName = (item: AutoObservation) => (item.itemName ?? item.candidate ?? item.rawText ?? '').trim();
const limitNote = (value: string) => Array.from(value).slice(0, 500).join('');

export function buildAutoPublishDrafts(
  report: AggregatorAutoReport, identity: AggregatorIdentity, note: ReviewNote,
): { shop: ShopPublishDraft | null; vegetable_price: VegetablePublishDraft | null } {
  const crops = report.vegetablePrice;
  const postedCrops = new Set(publishedForDraft(crops, identity).map(cropKey));
  // Current writers label outcomes; older schema-v1 reports remain conservative.
  const autoPublish = report.mode === 'auto_publish';
  const uncertainCrops = new Map(crops.uncertainItems.map(item => [cropKey(item), item]));
  const pendingCrops: { item: AutoObservation; review?: 'uncertain' | 'lowConfidence' }[] = [];
  for (const item of crops.items) {
    const key = cropKey(item);
    if (postedCrops.has(key) || item.reason === 'already_published' || uncertainCrops.has(key) || crops.status === 'skipped') continue;
    if (autoPublish && item.reason !== 'not_published') {
      if (crops.status !== 'published' && crops.status !== 'skipped_duplicate') uncertainCrops.set(key, item);
    } else {
      pendingCrops.push({ item });
    }
  }
  for (const item of crops.lowConfidenceItems) {
    const key = cropKey(item);
    if (!postedCrops.has(key) && !uncertainCrops.has(key)) pendingCrops.push({ item, review: 'lowConfidence' });
  }
  for (const [key, item] of uncertainCrops) {
    // A reset crossed in flight leaves window ownership uncertain even when
    // the response returned a usable management credential.
    if (!postedCrops.has(key) || item.reason === 'window_rollover') pendingCrops.push({ item, review: 'uncertain' });
  }
  const vegetables = pendingCrops.map(({ item, review }) => {
    const name = (item.cropName ?? item.candidate ?? item.rawText ?? '').trim();
    const cropName = DEFAULT_VEGETABLE_CROPS.includes(name) ? name : '';
    const price = autoObservationPrice(item.price);
    const notes = [];
    if (review === 'uncertain') notes.push(note(review, [name, price].filter(Boolean).join(' ')));
    if (review === 'lowConfidence') notes.push(note(review, (item.rawText ?? name).trim()));
    if (!cropName) notes.push(note('unknownCrop', name));
    if (!price) notes.push(note('invalidPrice', ''));
    return {
      starCode: identity.starCode, authorName: identity.authorName, gameUid: identity.authorUid,
      cropName, price: review === 'uncertain' ? '' : price, note: limitNote(notes.join(' · ')),
    };
  });

  const shop = report.shop;
  const postedNames = new Set(publishedForDraft(shop, identity).map(item => item.itemName?.trim()));
  const uncertainNames = new Set(shop.uncertainItems.map(observationName));
  const rolloverNames = new Set(shop.uncertainItems.filter(item => item.reason === 'window_rollover').map(observationName));
  const names = new Set<string>();
  const shopNames = [...new Set(shop.itemNames.map(name => name.trim()).filter(Boolean))];
  const additionalNames = [...new Set(shop.items.map(observationName))].filter(name => !shopNames.includes(name));
  const outcomes = new Map(shop.items.map(item => [observationName(item), item.reason]));
  for (const [index, name] of shopNames.entries()) {
    if (!name || postedNames.has(name) || outcomes.get(name) === 'already_published' || uncertainNames.has(name) || shop.status === 'skipped') continue;
    if (autoPublish && index < 50 && outcomes.get(name) !== 'not_published') {
      if (shop.status !== 'published' && shop.status !== 'skipped_duplicate') uncertainNames.add(name);
    } else {
      names.add(name);
    }
  }
  for (const name of additionalNames) {
    if (!name || postedNames.has(name) || outcomes.get(name) === 'already_published' || uncertainNames.has(name) || shop.status === 'skipped') continue;
    if (autoPublish && outcomes.get(name) !== 'not_published') uncertainNames.add(name);
    else names.add(name);
  }
  const reviewNotes = [
    ...[...uncertainNames].filter(name => !postedNames.has(name) || rolloverNames.has(name)).map(name => limitNote(note('uncertain', name))),
    ...shop.lowConfidenceItems
      .filter(item => !postedNames.has(observationName(item)) && !uncertainNames.has(observationName(item)))
      .map(item => limitNote(note('lowConfidence', (item.rawText ?? observationName(item)).trim()))),
  ];
  return {
    shop: names.size || reviewNotes.length
      ? { channel: 'shop', names: [...names].join('\n'), identity, auto: { reportId: report.reportId, reviewNotes } }
      : null,
    vegetable_price: vegetables.length
      ? { channel: 'vegetable_price', vegetables, auto: { reportId: report.reportId, reviewNotes: [] } }
      : null,
  };
}

interface AutoSyncOptions {
  read(): Promise<unknown>;
  ack(reportId: string): Promise<AggregatorAutoReportAck>;
  complete(result: AutoSyncResult, refreshFeed: boolean): void;
  note: ReviewNote;
  getOpenDraft(): AutoDraftChannel | undefined;
  now?: () => number;
}

export function createAggregatorAutoSync(options: AutoSyncOptions) {
  let active = true;
  let inFlight: Promise<void> | undefined;
  let refreshRequested = false;
  let lastConsumed: string | undefined;

  async function absorb(): Promise<AutoSyncResult> {
    let mismatchedReport: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const report = await options.read();
      if (!active) return { kind: 'idle' };
      if (report === null) return { kind: mismatchedReport ? 'failed' : 'idle' };
      if (!isAutoReport(report)) return { kind: 'failed' };
      if (report.reportId === lastConsumed || report.consumedByUiReportId === report.reportId) return { kind: 'idle' };
      if (report.reportId === mismatchedReport) return { kind: 'failed' };

      const conflicts: AutoDraftChannel[] = [];
      let drafts: ReturnType<typeof buildAutoPublishDrafts>;
      try {
        const at = (options.now ?? Date.now)();
        const verify = [
          mergeAutoAggregatorOwnerTokens('shop_items', report.shop.windowKey, report.shop.published, at),
          mergeAutoAggregatorOwnerTokens('vegetable_prices', report.vegetablePrice.windowKey, report.vegetablePrice.published, at),
        ];
        const { identity, verify: verifyIdentity } = mergeAutoAggregatorIdentity(report.identity);
        verify.push(verifyIdentity);
        // Persist management credentials as they arrive, but do not expose an
        // editable intermediate draft or ack a publisher that is still running.
        if (report.mode === 'auto_publish' && [report.shop, report.vegetablePrice]
          .some(channel => channel.items.some(item => item.reason === 'publication_pending'))) {
          for (const check of verify) check?.();
          return { kind: 'idle' };
        }
        drafts = buildAutoPublishDrafts(report, identity, options.note);
        const open = options.getOpenDraft();
        for (const draft of [drafts.shop, drafts.vegetable_price]) {
          if (!draft) continue;
          const verifyDraft = draft.channel === open ? null : persistAutoPublishDraft(draft);
          if (verifyDraft) verify.push(verifyDraft);
          else conflicts.push(draft.channel);
        }
        for (const check of verify) check?.();
      } catch {
        return { kind: 'storage' };
      }
      if (conflicts.length) return { kind: 'conflict', channels: conflicts };

      const ack = await options.ack(report.reportId);
      if (!active) return { kind: 'idle' };
      if (ack?.ok !== true) return { kind: 'failed' };
      if (ack.matched === false) {
        mismatchedReport = report.reportId;
        continue;
      }
      if (ack.matched !== true) return { kind: 'failed' };
      lastConsumed = report.reportId;
      return {
        kind: 'synced',
        published: report.shop.published.length > 0 || report.vegetablePrice.published.length > 0,
        review: Boolean(drafts.shop?.auto?.reviewNotes.length || (drafts.shop?.names.split('\n').length ?? 0) > 50
          || (drafts.vegetable_price?.vegetables.length ?? 0) > 50 || drafts.vegetable_price?.vegetables.some(row => row.note)),
      };
    }
    return { kind: 'failed' };
  }

  return {
    sync(refreshFeed = false): Promise<void> {
      if (!active) return Promise.resolve();
      refreshRequested ||= refreshFeed;
      inFlight ??= absorb()
        .catch((): AutoSyncResult => ({ kind: 'failed' }))
        .then(result => {
          if (active && (result.kind !== 'idle' || refreshRequested)) options.complete(result, refreshRequested);
        })
        .finally(() => { inFlight = undefined; refreshRequested = false; });
      return inFlight;
    },
    dispose() {
      active = false;
    },
  };
}
