import details from '@/data/handbook/cookingDetails.json';
import { CUISINE_RECIPES, type CuisineRecipe } from './cuisineRecipes';
import type { HandbookNames } from './handbook';

interface RecipeDetails {
  enName: string;
  twName: string;
  description: HandbookNames | null;
  level: number | null;
  unlockKind: string;
  unlockSource: string | null;
  learnXp: number | null;
  cookXp: number | null;
  favor: number | null;
  notes: string[];
  slotItems: string[][];
  giftReactions: { neighborId: string; rules: { response: string; matchType: string; names: HandbookNames }[] }[];
}

export const cookingDetails: Readonly<Record<string, RecipeDetails>> = details.recipes;
export const cookingItems: Readonly<Record<string, { name: string; enName: string; price: number; quality: number }>> = details.items;
export const cuisineById = new Map(CUISINE_RECIPES.map((recipe) => [recipe.id, recipe]));
export const cuisineByName = new Map(CUISINE_RECIPES.map((recipe) => [recipe.name, recipe]));

export function recipeUsesItem(recipe: CuisineRecipe, itemId: string) {
  return cookingDetails[recipe.name]?.slotItems.some((slot) => slot.includes(itemId)) ?? false;
}

export function relatedRecipes(recipe: CuisineRecipe) {
  const itemIds = new Set(cookingDetails[recipe.name]?.slotItems.flat() ?? []);
  const accepts = new Set(recipe.ingredients.flatMap((slot) => slot.accepts));
  return CUISINE_RECIPES.filter((candidate) => candidate.id !== recipe.id).map((candidate) => {
    const items = new Set(cookingDetails[candidate.name]?.slotItems.flat() ?? []);
    const common = [...itemIds].filter((id) => items.has(id)).length;
    const sharedSlots = candidate.ingredients.filter((slot) => slot.accepts.some((id) => accepts.has(id))).length;
    return { candidate, common, sharedSlots };
  }).filter(({ common, sharedSlots }) => common || sharedSlots)
    .sort((a, b) => b.common - a.common || b.sharedSlots - a.sharedSlots)
    .slice(0, 12)
    .map(({ candidate }) => candidate);
}
