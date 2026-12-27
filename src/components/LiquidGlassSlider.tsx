import React, { useCallback, useRef, useState } from "react";

interface LiquidGlassSliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  ariaLabel: string;
  onPreview: (value: number) => void;
  onCommit: (value: number) => void;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Apple macOS 26/27 Liquid Glass tactile slider.
 * Holding and dragging the glass capsule morphs the thumb into a magnified translucent
 * refractive droplet so the track refracts directly through the glass as you slide it.
 */
export function LiquidGlassSlider({
  value,
  min = 0,
  max = 100,
  step = 1,
  ariaLabel,
  onPreview,
  onCommit,
}: LiquidGlassSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [stretch, setStretch] = useState(1);
  const pointerIdRef = useRef<number | null>(null);
  const lastRef = useRef<{ x: number; t: number; vel: number }>({ x: 0, t: 0, vel: 0 });
  const latestValueRef = useRef(value);
  latestValueRef.current = value;

  const valueFromClientX = useCallback(
    (clientX: number): number => {
      const el = trackRef.current;
      if (!el) return latestValueRef.current;
      const rect = el.getBoundingClientRect();
      const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const raw = min + ratio * (max - min);
      const stepped = Math.round(raw / step) * step;
      return clamp(stepped, min, max);
    },
    [min, max, step]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    pointerIdRef.current = e.pointerId;
    lastRef.current = { x: e.clientX, t: performance.now(), vel: 0 };
    try {
      trackRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setDragging(true);
    const next = valueFromClientX(e.clientX);
    latestValueRef.current = next;
    onPreview(next);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    const now = performance.now();
    const dt = Math.max(4, now - lastRef.current.t);
    const v = (e.clientX - lastRef.current.x) / dt;
    lastRef.current.vel = lastRef.current.vel * 0.65 + v * 0.35;
    lastRef.current.x = e.clientX;
    lastRef.current.t = now;
    setStretch(1 + Math.min(0.14, Math.abs(lastRef.current.vel) * 0.06));

    const next = valueFromClientX(e.clientX);
    if (next !== latestValueRef.current) {
      latestValueRef.current = next;
      onPreview(next);
    }
  };

  const finish = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    pointerIdRef.current = null;
    try {
      trackRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setDragging(false);
    setStretch(1);
    onCommit(latestValueRef.current);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = clamp(value + step, min, max);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = clamp(value - step, min, max);
    else if (e.key === "PageUp") next = clamp(value + step * 10, min, max);
    else if (e.key === "PageDown") next = clamp(value - step * 10, min, max);
    else if (e.key === "Home") next = min;
    else if (e.key === "End") next = max;
    if (next !== null) {
      e.preventDefault();
      onPreview(next);
      onCommit(next);
    }
  };

  const pct = ((clamp(value, min, max) - min) / Math.max(1, max - min)) * 100;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onKeyDown={handleKeyDown}
      className="relative h-7 flex items-center select-none touch-none cursor-pointer group outline-none"
    >
      {/* Recessed Liquid Glass Track */}
      <div
        className="w-full h-[7px] rounded-full overflow-hidden relative"
        style={{
          backgroundColor: "var(--hairline-strong)",
          boxShadow: "inset 0 1px 2px rgba(0, 0, 0, 0.14)",
        }}
      >
        <div
          className="h-full rounded-full"
          style={{
            width: `${pct}%`,
            background: "linear-gradient(90deg, var(--accent-solid), var(--accent))",
            transition: dragging ? "none" : "width 160ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        />
      </div>

      {/* Tactile Magnifying Liquid Glass Droplet Thumb */}
      <div
        aria-hidden="true"
        data-dragging={dragging}
        className="glass-slider-thumb pointer-events-none absolute top-1/2"
        style={{
          left: `calc(${pct}% - 15px)`,
          transform: dragging
            ? `translate3d(0, -50%, 0) scale(${(1.24 * stretch).toFixed(3)}, ${(1.18 / Math.sqrt(stretch)).toFixed(3)})`
            : "translate3d(0, -50%, 0) scale(1)",
          transition: dragging
            ? "background 140ms ease, box-shadow 140ms ease, backdrop-filter 140ms ease"
            : "left 160ms cubic-bezier(0.22, 1, 0.36, 1), transform 260ms cubic-bezier(0.22, 1.24, 0.36, 1), background 180ms ease, box-shadow 180ms ease",
        }}
      />
    </div>
  );
}
