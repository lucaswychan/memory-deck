import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface LiquidGlassOption<T extends string> {
  id: T;
  label?: string;
  title?: string;
  disabled?: boolean;
  content: (state: { active: boolean; highlighted: boolean; dragging: boolean }) => React.ReactNode;
}

interface SlotRect {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

interface LiquidGlassTrackProps<T extends string> {
  options: Array<LiquidGlassOption<T>>;
  value: T;
  onChange: (next: T) => void;
  orientation?: "horizontal" | "vertical";
  /**
   * "ios-dock" renders the magnified crystalline iOS 26 floating tab bar lens;
   * "pill" renders a macOS/iOS segmented glass track;
   * "sidebar" renders a vertical floating macOS sidebar glass lens.
   */
  variant?: "pill" | "sidebar" | "ios-dock";
  /**
   * When true, crossing into a new slot while dragging triggers onChange immediately
   * so page transitions follow the finger/pointer live.
   */
  liveSelect?: boolean;
  onDragStart?: (startValue: T) => void;
  onDragEnd?: (endValue: T, didDrag: boolean) => void;
  className?: string;
  style?: React.CSSProperties;
  lensClassName?: string;
  itemClassName?: string;
  itemStyle?: (state: { active: boolean; highlighted: boolean; dragging: boolean }) => React.CSSProperties;
  ariaLabel?: string;
  title?: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function rubberBand(offset: number, maxOut = 20): number {
  if (offset === 0) return 0;
  return Math.sign(offset) * Math.min(maxOut, Math.pow(Math.abs(offset), 0.72) * 0.85);
}

/**
 * Interactive Apple Liquid Glass sliding & hold-drag track (macOS 26/27 + iOS 26).
 * Press and hold anywhere on the track and drag smoothly along its axis:
 * the refractive glass lens lifts into a magnified droplet, stretches with velocity,
 * illuminates targets under the lens, and springs cleanly into place on release.
 */
export function LiquidGlassTrack<T extends string>({
  options,
  value,
  onChange,
  orientation = "horizontal",
  variant = "pill",
  liveSelect = false,
  onDragStart,
  onDragEnd,
  className = "",
  style,
  lensClassName = "",
  itemClassName = "",
  itemStyle,
  ariaLabel,
  title,
}: LiquidGlassTrackProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const slotsRef = useRef<SlotRect[]>([]);
  const measuredOnceRef = useRef(false);

  const [lensBox, setLensBox] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
    ready: boolean;
  }>({ x: 0, y: 0, w: 0, h: 0, ready: false });

  const [isPressed, setIsPressed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [hoveredId, setHoveredId] = useState<T | null>(null);
  const [stretch, setStretch] = useState<{ sx: number; sy: number }>({ sx: 1, sy: 1 });
  const [glint, setGlint] = useState<{ gx: number; gy: number }>({ gx: 50, gy: 24 });

  // Refs for 120Hz drag tracking without stale closures
  const activeValueRef = useRef<T>(value);
  activeValueRef.current = value;
  const liveSelectRef = useRef(liveSelect);
  liveSelectRef.current = liveSelect;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onDragStartRef = useRef(onDragStart);
  onDragStartRef.current = onDragStart;
  const onDragEndRef = useRef(onDragEnd);
  onDragEndRef.current = onDragEnd;

  const dragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    lastAxisPos: number;
    lastTime: number;
    emaVel: number;
    grabOffset: number;
    startedOnActive: boolean;
    dragging: boolean;
    didMove: boolean;
    startValue: T;
    currentHover: T;
    holdTimer: number | null;
  } | null>(null);

  const suppressClickUntilRef = useRef(0);

  const measureSlots = useCallback((): SlotRect[] => {
    const container = containerRef.current;
    if (!container) return [];
    const next: SlotRect[] = [];
    for (const opt of options) {
      const el = itemRefs.current[opt.id];
      if (!el) continue;
      next.push({
        id: opt.id,
        left: el.offsetLeft,
        top: el.offsetTop,
        width: el.offsetWidth,
        height: el.offsetHeight,
      });
    }
    slotsRef.current = next;
    return next;
  }, [options]);

  const syncLensToValue = useCallback(
    (targetId: T) => {
      const slots = measureSlots();
      const match = slots.find((s) => s.id === targetId) ?? slots[0];
      if (!match) return;
      setLensBox({
        x: match.left,
        y: match.top,
        w: match.width,
        h: match.height,
        ready: true,
      });
      measuredOnceRef.current = true;
    },
    [measureSlots]
  );

  // Measure synchronously on layout/value changes when not actively dragging
  useLayoutEffect(() => {
    if (dragRef.current?.dragging) return;
    syncLensToValue(value);
  }, [value, options.length, syncLensToValue]);

  // Keep lens aligned on container/window resizes
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (!dragRef.current?.dragging) {
        syncLensToValue(activeValueRef.current);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncLensToValue]);

  // Cleanup any pending hold timer on unmount
  useEffect(() => {
    return () => {
      if (dragRef.current?.holdTimer !== null && dragRef.current?.holdTimer !== undefined) {
        window.clearTimeout(dragRef.current.holdTimer);
      }
    };
  }, []);

  const findNearestAndInterpolate = useCallback(
    (localAxisPos: number, grabOffset: number, startedOnActive: boolean) => {
      const slots = slotsRef.current;
      if (slots.length === 0) return null;
      const isHoriz = orientation === "horizontal";

      const first = slots[0];
      const last = slots[slots.length - 1];
      const minStart = isHoriz ? first.left : first.top;
      const maxEnd = isHoriz ? last.left + last.width : last.top + last.height;

      // Determine nearest slot by pointer center so unequal widths interpolate smoothly
      let nearest = slots[0];
      let nearestDist = Infinity;
      for (const s of slots) {
        const c = isHoriz ? s.left + s.width / 2 : s.top + s.height / 2;
        const d = Math.abs(localAxisPos - c);
        if (d < nearestDist) {
          nearestDist = d;
          nearest = s;
        }
      }

      // Smoothly interpolate lens width/height between adjacent slots around pointer
      let interpSize = isHoriz ? nearest.width : nearest.height;
      for (let i = 0; i < slots.length - 1; i++) {
        const a = slots[i];
        const b = slots[i + 1];
        const ca = isHoriz ? a.left + a.width / 2 : a.top + a.height / 2;
        const cb = isHoriz ? b.left + b.width / 2 : b.top + b.height / 2;
        if (localAxisPos >= ca && localAxisPos <= cb && cb > ca) {
          const u = (localAxisPos - ca) / (cb - ca);
          const sa = isHoriz ? a.width : a.height;
          const sb = isHoriz ? b.width : b.height;
          interpSize = sa + (sb - sa) * u;
          break;
        }
      }

      const rawStart = startedOnActive
        ? localAxisPos - grabOffset
        : localAxisPos - interpSize / 2;
      const maxStart = Math.max(minStart, maxEnd - interpSize);

      let finalStart = rawStart;
      if (rawStart < minStart) {
        finalStart = minStart + rubberBand(rawStart - minStart, variant === "ios-dock" ? 18 : 12);
      } else if (rawStart > maxStart) {
        finalStart = maxStart + rubberBand(rawStart - maxStart, variant === "ios-dock" ? 18 : 12);
      }

      const x = isHoriz ? finalStart : nearest.left;
      const y = isHoriz ? nearest.top : finalStart;
      const w = isHoriz ? interpSize : nearest.width;
      const h = isHoriz ? nearest.height : interpSize;

      return { x, y, w, h, nearestId: nearest.id as T };
    },
    [orientation, variant]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const container = containerRef.current;
    if (!container) return;

    const slots = measureSlots();
    if (slots.length === 0) return;

    const rect = container.getBoundingClientRect();
    const isHoriz = orientation === "horizontal";
    const localX = e.clientX - rect.left + container.scrollLeft;
    const localY = e.clientY - rect.top + container.scrollTop;
    const localAxis = isHoriz ? localX : localY;

    const activeSlot = slots.find((s) => s.id === activeValueRef.current) ?? slots[0];
    const activeStart = isHoriz ? activeSlot.left : activeSlot.top;
    const activeSize = isHoriz ? activeSlot.width : activeSlot.height;
    const startedOnActive = localAxis >= activeStart - 4 && localAxis <= activeStart + activeSize + 4;
    const grabOffset = startedOnActive
      ? clamp(localAxis - activeStart, activeSize * 0.2, activeSize * 0.8)
      : activeSize / 2;

    // Update pointer glint immediately
    setGlint({
      gx: clamp(((localX - activeSlot.left) / Math.max(1, activeSlot.width)) * 100, 8, 92),
      gy: clamp(((localY - activeSlot.top) / Math.max(1, activeSlot.height)) * 100, 8, 92),
    });

    setIsPressed(true);

    const state = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      lastAxisPos: isHoriz ? e.clientX : e.clientY,
      lastTime: performance.now(),
      emaVel: 0,
      grabOffset,
      startedOnActive,
      dragging: false,
      didMove: false,
      startValue: activeValueRef.current,
      currentHover: activeValueRef.current,
      holdTimer: null as number | null,
    };

    // Holding on the glass for 125ms lifts the droplet lens automatically (Apple macOS/iOS feel)
    state.holdTimer = window.setTimeout(() => {
      if (!dragRef.current || dragRef.current.pointerId !== e.pointerId) return;
      if (!dragRef.current.dragging) {
        dragRef.current.dragging = true;
        setIsDragging(true);
        onDragStartRef.current?.(dragRef.current.startValue);
        try {
          container.setPointerCapture(e.pointerId);
        } catch {
          // ignore if capture unavailable
        }
        const computed = findNearestAndInterpolate(
          localAxis,
          dragRef.current.grabOffset,
          dragRef.current.startedOnActive
        );
        if (computed) {
          const targetOpt = options.find((o) => o.id === computed.nearestId);
          setLensBox({ x: computed.x, y: computed.y, w: computed.w, h: computed.h, ready: true });
          if (!targetOpt?.disabled) {
            dragRef.current.currentHover = computed.nearestId;
            setHoveredId(computed.nearestId);
            if (liveSelectRef.current && computed.nearestId !== activeValueRef.current) {
              onChangeRef.current(computed.nearestId);
            }
          }
        }
      }
    }, 125);

    dragRef.current = state;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragRef.current;
    const container = containerRef.current;
    if (!st || st.pointerId !== e.pointerId || !container) return;

    const isHoriz = orientation === "horizontal";
    const dx = e.clientX - st.startClientX;
    const dy = e.clientY - st.startClientY;
    const axisDelta = isHoriz ? dx : dy;
    const crossDelta = isHoriz ? dy : dx;

    if (!st.dragging) {
      // If user moves decisively along the cross axis (e.g. scrolling), abort drag cleanly
      if (Math.abs(crossDelta) > 10 && Math.abs(crossDelta) > Math.abs(axisDelta) * 1.4) {
        if (st.holdTimer !== null) window.clearTimeout(st.holdTimer);
        dragRef.current = null;
        setIsPressed(false);
        return;
      }
      if (Math.abs(axisDelta) < 4) return;

      if (st.holdTimer !== null) {
        window.clearTimeout(st.holdTimer);
        st.holdTimer = null;
      }
      st.dragging = true;
      st.didMove = true;
      setIsDragging(true);
      onDragStartRef.current?.(st.startValue);
      try {
        container.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }

    if (Math.abs(axisDelta) >= 4) {
      st.didMove = true;
    }

    const rect = container.getBoundingClientRect();
    const localX = e.clientX - rect.left + container.scrollLeft;
    const localY = e.clientY - rect.top + container.scrollTop;
    const localAxis = isHoriz ? localX : localY;

    // Velocity-coupled area-preserving liquid squash & stretch
    const now = performance.now();
    const dt = Math.max(4, now - st.lastTime);
    const axisPos = isHoriz ? e.clientX : e.clientY;
    const instVel = (axisPos - st.lastAxisPos) / dt; // px / ms
    st.emaVel = st.emaVel * 0.65 + instVel * 0.35;
    st.lastAxisPos = axisPos;
    st.lastTime = now;

    const stretchAmt = 1 + Math.min(0.11, Math.abs(st.emaVel) * 0.05);
    const squeezeAmt = 1 / Math.sqrt(stretchAmt);
    setStretch(isHoriz ? { sx: stretchAmt, sy: squeezeAmt } : { sx: squeezeAmt, sy: stretchAmt });

    const computed = findNearestAndInterpolate(localAxis, st.grabOffset, st.startedOnActive);
    if (!computed) return;

    setLensBox({ x: computed.x, y: computed.y, w: computed.w, h: computed.h, ready: true });
    setGlint({
      gx: clamp(((localX - computed.x) / Math.max(1, computed.w)) * 100, 8, 92),
      gy: clamp(((localY - computed.y) / Math.max(1, computed.h)) * 100, 8, 92),
    });

    if (computed.nearestId !== st.currentHover) {
      const targetOpt = options.find((o) => o.id === computed.nearestId);
      if (!targetOpt?.disabled) {
        st.currentHover = computed.nearestId;
        setHoveredId(computed.nearestId);
        // Subtle haptic tick on mobile devices when crossing between slots
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          try {
            navigator.vibrate(5);
          } catch {
            // ignore
          }
        }
        if (liveSelectRef.current && computed.nearestId !== activeValueRef.current) {
          onChangeRef.current(computed.nearestId);
        }
      }
    }
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const st = dragRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    if (st.holdTimer !== null) {
      window.clearTimeout(st.holdTimer);
      st.holdTimer = null;
    }

    const wasDragging = st.dragging;
    const didMove = st.didMove;
    const targetId = cancelled ? st.startValue : st.currentHover;

    try {
      containerRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    dragRef.current = null;
    setIsPressed(false);
    setIsDragging(false);
    setHoveredId(null);
    setStretch({ sx: 1, sy: 1 });

    if (wasDragging) {
      suppressClickUntilRef.current = performance.now() + 90;
      const targetOpt = options.find((o) => o.id === targetId);
      const finalId = targetOpt && !targetOpt.disabled ? targetId : st.startValue;
      if (finalId !== activeValueRef.current) {
        onChangeRef.current(finalId);
      }
      // Spring lens smoothly into final slot bounds
      syncLensToValue(finalId);
      onDragEndRef.current?.(finalId, didMove);
    }
  };

  const lensBaseClass =
    variant === "ios-dock"
      ? "ios-liquid-lens"
      : variant === "sidebar"
      ? "liquid-glass-lens liquid-glass-lens-sidebar"
      : "liquid-glass-lens";

  const liftScaleX = isDragging
    ? (variant === "ios-dock" ? 1.07 : variant === "sidebar" ? 1.022 : 1.04) * stretch.sx
    : isPressed
    ? variant === "ios-dock"
      ? 1.03
      : 1.015
    : 1;
  const liftScaleY = isDragging
    ? (variant === "ios-dock" ? 1.15 : variant === "sidebar" ? 1.055 : 1.10) * stretch.sy
    : isPressed
    ? variant === "ios-dock"
      ? 1.05
      : 1.02
    : 1;

  const displayedActiveId = isDragging && hoveredId ? hoveredId : value;

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      title={title}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishDrag(e, false)}
      onPointerCancel={(e) => finishDrag(e, true)}
      className={`relative select-none ${
        orientation === "horizontal" ? "touch-none" : "touch-pan-x"
      } ${className}`}
      style={style}
    >
      {/* Floating Refractive Apple Liquid Glass Lens */}
      {lensBox.ready && (
        <div
          aria-hidden="true"
          data-dragging={isDragging}
          data-pressed={isPressed}
          className={`${lensBaseClass} pointer-events-none absolute top-0 left-0 ${lensClassName}`}
          style={
            {
              width: `${lensBox.w}px`,
              height: `${lensBox.h}px`,
              transform: `translate3d(${lensBox.x}px, ${lensBox.y}px, 0) scale(${liftScaleX.toFixed(
                4
              )}, ${liftScaleY.toFixed(4)})`,
              transition: isDragging
                ? "box-shadow 140ms ease, background 140ms ease, backdrop-filter 140ms ease"
                : measuredOnceRef.current
                ? "transform 340ms cubic-bezier(0.22, 1.16, 0.36, 1), width 300ms cubic-bezier(0.22, 1.16, 0.36, 1), height 300ms cubic-bezier(0.22, 1.16, 0.36, 1), box-shadow 200ms ease, background 200ms ease"
                : "none",
              "--glint-x": `${glint.gx.toFixed(1)}%`,
              "--glint-y": `${glint.gy.toFixed(1)}%`,
            } as React.CSSProperties
          }
        />
      )}

      {options.map((opt) => {
        const active = value === opt.id;
        const highlighted = displayedActiveId === opt.id;
        return (
          <button
            key={opt.id}
            ref={(el) => {
              itemRefs.current[opt.id] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={opt.disabled}
            title={opt.title}
            data-glass-item-id={opt.id}
            data-selected={highlighted}
            onClick={(e) => {
              if (performance.now() < suppressClickUntilRef.current) {
                e.preventDefault();
                return;
              }
              if (!opt.disabled && opt.id !== value) {
                onChange(opt.id);
              }
            }}
            className={`relative z-10 cursor-pointer ${itemClassName}`}
            style={itemStyle?.({ active, highlighted, dragging: isDragging })}
          >
            {opt.content({ active, highlighted, dragging: isDragging })}
          </button>
        );
      })}
    </div>
  );
}
