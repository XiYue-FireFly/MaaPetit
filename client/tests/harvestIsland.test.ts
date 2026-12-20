import { describe, expect, it } from 'vitest';
import { activityLifetime, nextActivity, readActivity } from '@/utils/harvestIsland';

const now = 100000;
const at = now * 1000;
const event = {
  scene: 'insect', at, caught: true, name: '蝴蝶', catches: 3, species: 1,
  gold: 0, purple: 3, radiant: 1, discoveries: 1, top: [['蝴蝶', 3]],
};

describe('harvest island', () => {
  it('accepts a catch and clears it on fishing or stop without replaying the old catch', () => {
    expect(readActivity(event, 0, now)?.activity).toEqual(event);
    const clear = readActivity({ scene: 'idle', at: at + 1 }, at, now)!;
    expect(clear.activity).toBeNull();
    expect(readActivity(event, clear.at, now)).toBeUndefined();
  });
  it('does not invent a catch from an input action', () => {
    const action = { scene: 'insect', at, caught: false };
    expect(readActivity(action, 0, now)?.activity).toEqual(action);
  });
  it('retains confirmed metrics on another attempt but yields to actual fishing', () => {
    const caught = readActivity(event, 0, now)!.activity;
    const attempt = { scene: 'insect', caught: false, at: at + 1 } as const;
    expect(nextActivity(caught, attempt)).toEqual({ ...event, at: at + 1 });
    const fish = readActivity({ scene: 'fish', at: at + 2 }, at, now)!.activity;
    expect(nextActivity(caught, fish)?.scene).toBe('fish');
    expect(nextActivity(fish, attempt)).toEqual(attempt);
  });
  it('rejects expired, invalid and duplicate events', () => {
    expect(readActivity(event, at, now)).toBeUndefined();
    expect(readActivity(event, 0, now + activityLifetime)).toBeUndefined();
    for (const invalid of [{ scene: 'unknown' }, { top: [null] }, { catches: -1 }, { at: Infinity }]) {
      expect(readActivity({ ...event, ...invalid }, 0, now)).toBeUndefined();
    }
  });
});
