import { describe, expect, it, vi } from 'vitest';
import { capsuleRenderer } from '../src/hooks/useNativeCapsule';

describe('capsule handoff', () => {
  it('drops queued paints when a drawer takes over, ignoring stale acknowledgements', async () => {
    let resolve!: (active: boolean) => void;
    const first = new Promise<boolean>(done => { resolve = done; });
    const send = vi.fn().mockReturnValueOnce(first).mockResolvedValue(true);
    const render = capsuleRenderer(send);
    const old = vi.fn();
    const drawer = vi.fn();
    const done = render({ catches: 101 }, old);
    void render({ catches: 102 }, old);
    void render(null, drawer);
    resolve(true);
    await done;
    expect(send.mock.calls).toEqual([[{ catches: 101 }], [null]]);
    expect(old).not.toHaveBeenCalled();
    expect(drawer).toHaveBeenCalledWith(false);
  });

  it('recovers transient loss without submitting a new harvest', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('device lost')).mockResolvedValueOnce(true);
    const shown = vi.fn();
    await capsuleRenderer(send)({ revision: 105 }, shown);
    expect(send.mock.calls).toEqual([[{revision: 105}], [{revision: 105}]]);
    expect(shown).toHaveBeenCalledWith(true);
  });

  it('resets the retry budget after a successful frame', async () => {
    const send = vi.fn();
    const render = capsuleRenderer(send);
    const shown = vi.fn();
    for (let revision = 1; revision <= 4; revision++) {
      send.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      await render({ revision }, shown);
      expect(shown).toHaveBeenLastCalledWith(true);
    }
    expect(send).toHaveBeenCalledTimes(8);
  });

  it('releases the surface after bounded failures', async () => {
    const send = vi.fn().mockResolvedValue(false);
    const shown = vi.fn();
    const render = capsuleRenderer(send);
    await render({}, shown);
    expect(send.mock.calls).toEqual([[{}], [{}], [{}], [null]]);
    expect(shown).toHaveBeenCalledWith(false);
    await render({ revision: 2 }, shown);
    expect(send).toHaveBeenCalledTimes(4);
  });
});
