import { useCallback, useEffect, useRef, useState } from "react";

interface UseEdgeSwipeBackOptions {
  enabled: boolean;
  /** Width of the left-edge activation strip in CSS pixels (default 44px for iOS ergonomics). */
  edgeWidth?: number;
  /** Fraction of viewport width required to commit a slow drag (default 0.28). */
  commitRatio?: number;
  /** Velocity threshold (px/ms) for a quick flick back (default 0.42). */
  commitVelocity?: number;
  /** Optional guard invoked before animating exit (return false to snap back instead, e.g. unsaved edits). */
  canCommit?: () => boolean;
  onProgress?: (progress: number) => void;
  onCommit: () => void;
  /** Called immediately when an edge swipe locks horizontally so pull-to-refresh can cancel cleanly. */
  onLock?: () => void;
}

export interface EdgeSwipeState {
  dragX: number;
  progress: number;
  dragging: boolean;
  exiting: boolean;
  triggerExit: () => void;
}

/**
 * Native iOS UINavigationController-style interactive left-edge swipe-right back gesture.
 * Attaches non-passive touch listeners (so iOS Safari never fights preventDefault)
 * plus mouse pointer fallback for desktop/simulator testing.
 */
export function useEdgeSwipeBack(
  containerRef: React.RefObject<HTMLElement | null>,
  {
    enabled,
    edgeWidth = 44,
    commitRatio = 0.28,
    commitVelocity = 0.42,
    canCommit,
    onProgress,
    onCommit,
    onLock,
  }: UseEdgeSwipeBackOptions
): EdgeSwipeState {
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [exiting, setExiting] = useState(false);

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const canCommitRef = useRef(canCommit);
  canCommitRef.current = canCommit;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const onLockRef = useRef(onLock);
  onLockRef.current = onLock;

  const exitTimerRef = useRef<number | null>(null);

  const swipeRef = useRef<{
    active: boolean;
    locked: boolean;
    aborted: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    lastX: number;
    lastTime: number;
    vx: number;
    currentDx: number;
  }>({
    active: false,
    locked: false,
    aborted: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastTime: 0,
    vx: 0,
    currentDx: 0,
  });

  const vw = () => (typeof window !== "undefined" ? Math.max(320, window.innerWidth) : 390);

  const triggerExit = useCallback(() => {
    if (exitTimerRef.current !== null) return;
    if (canCommitRef.current && !canCommitRef.current()) {
      setDragging(false);
      setDragX(0);
      onProgressRef.current?.(0);
      return;
    }
    const width = vw();
    setDragging(false);
    setExiting(true);
    setDragX(width);
    onProgressRef.current?.(1);
    exitTimerRef.current = window.setTimeout(() => {
      exitTimerRef.current = null;
      setExiting(false);
      setDragX(0);
      onProgressRef.current?.(0);
      onCommitRef.current();
    }, 220);
  }, []);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const begin = (clientX: number, clientY: number, pointerId: number | null) => {
      if (!enabledRef.current || exitTimerRef.current !== null) return;
      if (clientX > edgeWidth) return;
      swipeRef.current = {
        active: true,
        locked: false,
        aborted: false,
        pointerId,
        startX: clientX,
        startY: clientY,
        lastX: clientX,
        lastTime: performance.now(),
        vx: 0,
        currentDx: 0,
      };
    };

    const move = (clientX: number, clientY: number, prevent: () => void) => {
      const s = swipeRef.current;
      if (!s.active || s.aborted) return;

      const dx = clientX - s.startX;
      const dy = clientY - s.startY;

      if (!s.locked) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.15) {
          s.aborted = true;
          return;
        }
        if (dx < 6) return;
        if (dx > Math.abs(dy) * 1.15) {
          s.locked = true;
          setDragging(true);
          onLockRef.current?.();
        } else {
          return;
        }
      }

      prevent();
      const now = performance.now();
      const dt = Math.max(4, now - s.lastTime);
      const instVx = (clientX - s.lastX) / dt;
      s.vx = s.vx * 0.6 + instVx * 0.4;
      s.lastX = clientX;
      s.lastTime = now;

      const clampedDx = Math.max(0, dx);
      s.currentDx = clampedDx;
      setDragX(clampedDx);
      onProgressRef.current?.(Math.min(1, clampedDx / vw()));
    };

    const end = (cancelled: boolean) => {
      const s = swipeRef.current;
      if (!s.active) return;
      const wasLocked = s.locked;
      const finalDx = s.currentDx;
      const finalVx = s.vx;
      s.active = false;
      s.locked = false;
      s.pointerId = null;

      if (!wasLocked) return;

      const width = vw();
      const shouldCommit =
        !cancelled &&
        (finalDx >= width * commitRatio || (finalVx >= commitVelocity && finalDx > 32));

      if (shouldCommit) {
        if (canCommitRef.current && !canCommitRef.current()) {
          // Guard rejected exit (e.g. unsaved draft prompt shown) -> spring cleanly back
          setDragging(false);
          setDragX(0);
          onProgressRef.current?.(0);
          return;
        }
        setDragging(false);
        setExiting(true);
        setDragX(width);
        onProgressRef.current?.(1);
        exitTimerRef.current = window.setTimeout(() => {
          exitTimerRef.current = null;
          setExiting(false);
          setDragX(0);
          onProgressRef.current?.(0);
          onCommitRef.current();
        }, 210);
      } else {
        setDragging(false);
        setDragX(0);
        onProgressRef.current?.(0);
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      begin(t.clientX, t.clientY, null);
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      move(t.clientX, t.clientY, () => {
        if (e.cancelable) e.preventDefault();
      });
    };
    const onTouchEnd = () => end(false);
    const onTouchCancel = () => end(true);

    // Mouse-only pointer fallback so edge-swipe also works seamlessly in Chrome DevTools / Mac trackpad preview
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      begin(e.clientX, e.clientY, e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || swipeRef.current.pointerId !== e.pointerId) return;
      move(e.clientX, e.clientY, () => e.preventDefault());
    };
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || swipeRef.current.pointerId !== e.pointerId) return;
      end(false);
    };
    const onPointerCancel = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || swipeRef.current.pointerId !== e.pointerId) return;
      end(true);
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchCancel, { passive: true });
    el.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);

    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchCancel);
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [containerRef, edgeWidth, commitRatio, commitVelocity]);

  const progress = Math.min(1, dragX / vw());
  return { dragX, progress, dragging, exiting, triggerExit };
}
