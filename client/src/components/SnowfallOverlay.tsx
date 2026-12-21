import { useEffect, useRef } from 'react';

interface Flake {
  x: number;
  y: number;
  radius: number;
  speed: number;
  drift: number;
  phase: number;
  depth: number;
}

/** A small, single-canvas winter layer. It never receives pointer input. */
export function SnowfallOverlay({ wallpaper }: { wallpaper: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const random = (() => {
      let seed = 0x5eeda11;
      return () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 0x100000000;
      };
    })();
    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let frame = 0;
    let lastPaint = 0;
    const interval = 1000 / 24;
    let nextPaint = 0;

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      width = Math.max(1, bounds.width);
      height = Math.max(1, bounds.height);
      const scale = Math.min(window.devicePixelRatio || 1, 1.25, Math.sqrt(2_100_000 / (width * height)));
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      const count = Math.max(42, Math.min(105, Math.round((width * height) / 12000)));
      flakes = Array.from({ length: count }, (_, index) => {
        const depth = index % 3;
        return {
          x: random() * width,
          y: random() * height,
          radius: depth === 0 ? 2.5 + random() * 2 : depth === 1 ? 1.5 + random() : 0.8 + random(),
          speed: depth === 0 ? 10 + random() * 13 : 16 + random() * 22,
          drift: (random() - 0.5) * (depth === 0 ? 12 : 8),
          phase: random() * Math.PI * 2,
          depth,
        };
      });
    };
    const paint = (timestamp: number) => {
      if (document.hidden || reducedMotion.matches) return;
      frame = requestAnimationFrame(paint);
      if (timestamp < nextPaint) return;
      nextPaint = Math.max(nextPaint + interval, timestamp + interval * 0.5);
      const delta = Math.min(0.08, (timestamp - (lastPaint || timestamp)) / 1000);
      lastPaint = timestamp;
      context.clearRect(0, 0, width, height);
      context.fillStyle = document.documentElement.classList.contains('dark') ? '#fff' : '#428ac9';
      for (const flake of flakes) {
        flake.y += flake.speed * delta;
        flake.x += Math.sin(timestamp / 1700 + flake.phase) * flake.drift * delta;
        if (flake.y > height + 8) {
          flake.y = -8;
          flake.x = random() * width;
        }
        if (flake.x < -8) flake.x = width + 8;
        if (flake.x > width + 8) flake.x = -8;
        context.globalAlpha = flake.depth === 0 ? 0.8 : flake.depth === 1 ? 0.65 : 0.45;
        context.beginPath();
        context.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
        context.fill();
        if (flake.depth === 0) {
          context.globalAlpha = 0.14;
          context.beginPath();
          context.arc(flake.x, flake.y, flake.radius * 1.55, 0, Math.PI * 2);
          context.fill();
        }
      }
    };
    const observer = new ResizeObserver(resize);
    const sync = () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      if (document.hidden || reducedMotion.matches) {
        context.clearRect(0, 0, width, height);
        return;
      }
      lastPaint = nextPaint = 0;
      observer.observe(canvas);
      frame = requestAnimationFrame(paint);
    };
    document.addEventListener('visibilitychange', sync);
    reducedMotion.addEventListener('change', sync);
    sync();
    return () => {
      document.removeEventListener('visibilitychange', sync);
      reducedMotion.removeEventListener('change', sync);
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`absolute inset-0 w-full h-full pointer-events-none z-0 ${wallpaper ? 'opacity-60' : 'winter-sky'}`}
    />
  );
}
