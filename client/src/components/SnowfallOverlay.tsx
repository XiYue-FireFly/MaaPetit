import { useEffect, useRef } from 'react';

interface SnowfallOverlayProps {
  enabled: boolean;
  interfaceMotionEnabled: boolean;
}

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
export function SnowfallOverlay({ enabled, interfaceMotionEnabled }: SnowfallOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled || !interfaceMotionEnabled) return;
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reducedMotion.matches) return;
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
    let running = true;

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      width = Math.max(1, bounds.width);
      height = Math.max(1, bounds.height);
      const scale = Math.min(window.devicePixelRatio || 1, 1.25);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      const count = Math.max(42, Math.min(105, Math.round((width * height) / 18000)));
      flakes = Array.from({ length: count }, (_, index) => {
        const depth = index % 3;
        return {
          x: random() * width,
          y: random() * height,
          radius: depth === 0 ? 1.1 + random() * 1.7 : 0.55 + random() * 1.1,
          speed: depth === 0 ? 10 + random() * 13 : 16 + random() * 22,
          drift: (random() - 0.5) * (depth === 0 ? 12 : 8),
          phase: random() * Math.PI * 2,
          depth,
        };
      });
    };
    const paint = (timestamp: number) => {
      if (!running) return;
      frame = requestAnimationFrame(paint);
      if (timestamp - lastPaint < 40 || document.visibilityState === 'hidden') return;
      const delta = Math.min(0.08, (timestamp - (lastPaint || timestamp)) / 1000);
      lastPaint = timestamp;
      context.clearRect(0, 0, width, height);
      for (const flake of flakes) {
        flake.y += flake.speed * delta;
        flake.x += Math.sin(timestamp / 1700 + flake.phase) * flake.drift * delta;
        if (flake.y > height + 8) {
          flake.y = -8;
          flake.x = random() * width;
        }
        if (flake.x < -8) flake.x = width + 8;
        if (flake.x > width + 8) flake.x = -8;
        const alpha = flake.depth === 0 ? 0.58 : flake.depth === 1 ? 0.4 : 0.25;
        context.fillStyle = `rgba(255, 255, 255, ${alpha})`;
        context.beginPath();
        context.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
        context.fill();
      }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    frame = requestAnimationFrame(paint);
    return () => {
      running = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      context.clearRect(0, 0, width, height);
    };
  }, [enabled, interfaceMotionEnabled]);

  if (!enabled || !interfaceMotionEnabled) return null;
  return <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-0 pointer-events-none z-0" />;
}
