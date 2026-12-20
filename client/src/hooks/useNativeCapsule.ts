import { invoke } from '@tauri-apps/api/core';
import { useLayoutEffect, useRef, type RefObject } from 'react';

const host = globalThis as {
  __MAAPETIT_NATIVE_CAPSULE__?: boolean;
  __MAAPETIT_REPLAY__?: { nativePaint?: boolean };
};

export const nativeEnabled = host.__MAAPETIT_NATIVE_CAPSULE__ === true;

type Frame = {
  theme: string; opacity: number; today: boolean; locked: boolean; show_dot: boolean;
  danger: boolean; session: string; version: string; delta: string;
  labels: string[]; values: string[]; status: string; detail: string;
  progress: number; accent: number;
};

// Only the latest pending snapshot matters. Serialize handoffs so a stale paint
// cannot cover a drawer or the next scene after the renderer changes.
export function capsuleRenderer(send: (frame: object | null) => Promise<boolean>) {
  let pending: object | null | undefined;
  let busy = false;
  let failures = 0;
  let notify: (active: boolean) => void;
  return async (frame: object | null, applied: (active: boolean) => void) => {
    if (failures >= 3) return applied(false);
    notify = applied;
    pending = frame;
    if (busy) return;
    busy = true;
    try {
      while (pending !== undefined) {
        const next = pending;
        pending = undefined;
        let active = false;
        do {
          active = await send(next).catch(() => false);
          if (active) {
            failures = 0;
            break;
          }
          failures++;
        } while (failures < 3 && pending === undefined);
        if (failures >= 3) {
          host.__MAAPETIT_NATIVE_CAPSULE__ = false;
          await send(null).catch(() => false);
          pending = undefined;
        }
        if (pending === undefined) notify(Boolean(next && active));
      }
    } finally {
      busy = false;
    }
  };
}

const submit = capsuleRenderer(frame => invoke<boolean>('native_capsule', { frame }));

export function useNativeCapsule(root: RefObject<HTMLDivElement | null>, frame: Frame | null) {
  const json = frame && JSON.stringify(frame);
  const latest = useRef(json);
  useLayoutEffect(() => {
    latest.current = json;
    const element = root.current;
    if (!element || !nativeEnabled) return;
    let key = '';
    function update() {
      if (!element) return;
      const rect = element.getBoundingClientRect();
      const width = Math.round(rect.width * devicePixelRatio);
      const height = Math.round(rect.height * devicePixelRatio);
      const paint = latest.current && host.__MAAPETIT_NATIVE_CAPSULE__ && width && height
        && !element.matches(':hover, :focus-within') ? { ...JSON.parse(latest.current), width, height } : null;
      const next = JSON.stringify(paint);
      if (key === next) return;
      key = next;
      if (host.__MAAPETIT_REPLAY__) delete host.__MAAPETIT_REPLAY__.nativePaint;
      void submit(paint, active => {
        if (host.__MAAPETIT_REPLAY__) host.__MAAPETIT_REPLAY__.nativePaint = active;
        if (active) element.style.opacity = '0';
        else element.style.removeProperty('opacity');
      });
    }
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener('resize', update);
    for (const event of ['mouseenter', 'mouseleave', 'focusin', 'focusout']) element.addEventListener(event, update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      for (const event of ['mouseenter', 'mouseleave', 'focusin', 'focusout']) element.removeEventListener(event, update);
    };
  }, [root, json]);
  useLayoutEffect(() => () => {
    if (nativeEnabled) void submit(null, () => {});
  }, []);
}
