import type { AggregatorChannel, AggregatorIdentity, AggregatorMutateRequest } from '@/market/contract';
import { normalizeStarCode } from '@/services/aggregatorService';
import {
  buildVegetableContent,
  buildVegetableTitle,
  validateConsignmentInput,
  validateFlowerRows,
  validateShopPublishInput,
  validateVegetableRows,
  validateWantedInput,
  type ValidationIssue,
  type VegetableRowInput,
} from '@/components/aggregator/aggregatorUtils';

export interface PublishFormPayload {
  identity: AggregatorIdentity;
  names: string;
  vegetables: readonly VegetableRowInput[];
  flowers: readonly { flower: string; starCode: string }[];
  consignments: readonly { itemName: string; itemCount: string }[];
  itemName: string;
  itemCount: string;
  post: string;
}

export function validatePublishPayload(
  channel: AggregatorChannel,
  payload: PublishFormPayload,
): { error: ValidationIssue | null; shopItemNames: string[] } {
  switch (channel) {
    case 'shop': {
      const result = validateShopPublishInput({ ...payload.identity, rawItemNames: payload.names });
      return { error: result.error ?? null, shopItemNames: result.itemNames };
    }
    case 'vegetable_price':
      return { error: validateVegetableRows([...payload.vegetables]), shopItemNames: [] };
    case 'featured_flower':
      return { error: validateFlowerRows([...payload.flowers]), shopItemNames: [] };
    case 'consignment':
      return {
        error: validateConsignmentInput({ ...payload.identity, items: [...payload.consignments] }),
        shopItemNames: [],
      };
    case 'wanted':
      return {
        error: validateWantedInput({ ...payload.identity, itemName: payload.itemName, itemCount: payload.itemCount }),
        shopItemNames: [],
      };
  }
}

export function buildPublishRequests(
  channel: AggregatorChannel,
  payload: PublishFormPayload,
  shopItemNames: readonly string[],
  clientToken: string,
): AggregatorMutateRequest[] {
  switch (channel) {
    case 'shop':
      return [{
        action: 'create_shop_items_batch',
        data: { ...payload.identity, itemNames: [...shopItemNames], authorClientToken: clientToken },
      }];
    case 'vegetable_price':
      return payload.vegetables.map((row) => ({
        action: 'create_vegetable_price',
        data: {
          type: 'vegetable_price',
          title: buildVegetableTitle(row.cropName, Number(row.price)),
          content: buildVegetableContent(normalizeStarCode(row.starCode), row.gameUid, row.note),
          authorName: row.authorName,
          starCode: normalizeStarCode(row.starCode),
          gameUid: row.gameUid,
          additionalData: { cropName: row.cropName, price: Number(row.price), unit: '碎钱' },
          authorClientToken: clientToken,
        },
      }));
    case 'featured_flower':
      return [{
        action: 'create_featured_flowers',
        data: {
          items: payload.flowers.map((row) => ({
            flower: row.flower,
            starCode: normalizeStarCode(row.starCode),
          })),
        },
      }];
    case 'consignment':
      return [{
        action: 'create_consignment_items_batch',
        data: {
          items: payload.consignments.map((row) => ({
            ...payload.identity,
            itemName: row.itemName,
            itemCount: Number(row.itemCount),
          })),
          authorClientToken: clientToken,
        },
      }];
    case 'wanted':
      return [{
        action: 'create_wanted_item',
        data: {
          ...payload.identity,
          itemName: payload.itemName,
          itemCount: Number(payload.itemCount),
          miyoushePost: payload.post,
          clientToken,
          authorClientToken: clientToken,
        },
      }];
  }
}
