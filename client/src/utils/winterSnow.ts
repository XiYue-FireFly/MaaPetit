/** Seasonal window for the optional winter snow layer. */
export const WINTER_SNOW_START = Date.UTC(2026, 11, 21);
export const WINTER_SNOW_END = Date.UTC(2027, 1, 3);

export function isWinterSnowSeason(now = Date.now()): boolean {
  return now >= WINTER_SNOW_START && now < WINTER_SNOW_END;
}
