import React, { useRef, useState } from "react";

interface MagneticGlassButtonProps {
  onClick: () => void;
  disabled?: boolean;
  ariaLabel: string;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}

function rubber(v: number, cap = 10): number {
  if (v === 0) return 0;
  return Math.sign(v) * Math.min(cap, Math.pow(Math.abs(v), 0.72) * 0.75);
}

/**
 * Interactive iOS 26 / macOS 26 magnetic Liquid Glass orb button.
 * Holding and dragging pulls the glass orb elastically toward your thumb/cursor
 * with magnified refractive lift, then springs cleanly back on release.
 */
export function MagneticGlassButton({
  onClick,
  disabled = false,
  ariaLabel,
  className = "",
  style,
  children,
}: MagneticGlassButtonProps) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [held, setHeld] = useState(false);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    dist: number;
  } | null>(null);
  const suppressClickUntilRef = useRef(0);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || (e.button !== 0 && e.pointerType === "mouse")) return;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      dist: 0,
    };
    setHeld(true);
    try {
      btnRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const st = dragRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    st.dist = Math.hypot(dx, dy);
    setOffset({ x: rubber(dx, 10), y: rubber(dy, 10) });
  };

  const finish = (e: React.PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const st = dragRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const dist = st.dist;
    dragRef.current = null;
    try {
      btnRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setHeld(false);
    setOffset({ x: 0, y: 0 });

    if (!cancelled && dist >= 4 && dist <= 56 && !disabled) {
      suppressClickUntilRef.current = performance.now() + 90;
      onClick();
    } else if (dist > 56) {
      suppressClickUntilRef.current = performance.now() + 90;
    }
  };

  const scale = held ? 1.12 : 1;

  return (
    <button
      ref={btnRef}
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finish(e, false)}
      onPointerCancel={(e) => finish(e, true)}
      onClick={(e) => {
        if (performance.now() < suppressClickUntilRef.current) {
          e.preventDefault();
          return;
        }
        if (!disabled) onClick();
      }}
      className={`touch-none select-none cursor-pointer ${className}`}
      style={{
        ...style,
        transform: `translate3d(${offset.x.toFixed(1)}px, ${offset.y.toFixed(1)}px, 0) scale(${scale})`,
        transition: held
          ? "transform 60ms linear, box-shadow 140ms ease"
          : "transform 340ms cubic-bezier(0.22, 1.32, 0.36, 1), box-shadow 180ms ease",
      }}
    >
      {children}
    </button>
  );
}
