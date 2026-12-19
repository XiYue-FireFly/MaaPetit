import { describe, expect, it } from 'vitest';
import { interpolateRect } from '../src/utils/dialogMotion';
import { motionAllowed } from '../src/utils/controlMotion';

describe('dialog motion', () => {
  const source = { left: 780, top: 580, width: 40, height: 32 } as DOMRect;
  const panel = { left: 200, top: 140, width: 480, height: 300 } as DOMRect;

  it('starts and ends exactly at the control and panel bounds', () => {
    expect(interpolateRect(source, panel, 0)).toEqual({ x: 780, y: 580, width: 40, height: 32 });
    expect(interpolateRect(source, panel, 1)).toEqual({ x: 200, y: 140, width: 480, height: 300 });
  });

  it('retraces the same coordinates when interrupted', () => {
    expect(interpolateRect(source, panel, .25)).toEqual(interpolateRect(panel, source, .75));
  });

  it('does not start animations outside the browser', () => {
    expect(motionAllowed()).toBe(false);
  });
});
