import React, { useEffect, useRef, useState } from "react";
import { Check, Pencil, Trash2 } from "lucide-react";

interface SwipeableNoteRowProps {
  rowId: string;
  isOpen: boolean;
  onOpenChange: (id: string | null) => void;
  canEdit?: boolean;
  canDelete?: boolean;
  selectMode?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  onTap: () => void;
  onQuickEdit?: () => void;
  onQuickDelete?: () => Promise<void> | void;
  children: React.ReactNode;
}

/**
 * Native iOS-style swipe-left action row.
 * Ignores touches starting in the left 44px edge strip so interactive edge-swipe back
 * (`useEdgeSwipeBack`) stays 100% conflict-free. Delete uses an in-place 2-tap confirm
 * so accidental swipes never remove notes.
 */
export function SwipeableNoteRow({
  rowId,
  isOpen,
  onOpenChange,
  canEdit = false,
  canDelete = false,
  selectMode = false,
  selectable = true,
  selected = false,
  onToggleSelect,
  onTap,
  onQuickEdit,
  onQuickDelete,
  children,
}: SwipeableNoteRowProps) {
  const actionCount = (canEdit ? 1 : 0) + (canDelete ? 1 : 0);
  const actionsEnabled = !selectMode && actionCount > 0;
  const openWidth = actionCount === 2 ? 142 : actionCount === 1 ? 74 : 0;

  const [offsetX, setOffsetX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const startXRef = useRef<number | null>(null);
  const startYRef = useRef<number | null>(null);
  const baseOffsetRef = useRef(0);
  const lockedAxisRef = useRef<"x" | "y" | null>(null);
  const didSwipeRef = useRef(false);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!dragging) {
      setOffsetX(isOpen && actionsEnabled ? -openWidth : 0);
    }
    if (!isOpen) {
      setConfirmingDelete(false);
    }
  }, [isOpen, actionsEnabled, openWidth, dragging]);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
    };
  }, []);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!actionsEnabled || deleting) return;
    const t = e.touches[0];
    if (!t) return;
    // Preserve leftmost 44px strip exclusively for interactive edge-swipe back
    if (t.clientX <= 44 && !isOpen) {
      startXRef.current = null;
      return;
    }
    startXRef.current = t.clientX;
    startYRef.current = t.clientY;
    baseOffsetRef.current = isOpen ? -openWidth : 0;
    lockedAxisRef.current = null;
    didSwipeRef.current = false;
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (startXRef.current === null || startYRef.current === null) return;
    const t = e.touches[0];
    if (!t) return;
    const dx = t.clientX - startXRef.current;
    const dy = t.clientY - startYRef.current;

    if (lockedAxisRef.current === null) {
      if (Math.abs(dy) > 9 && Math.abs(dy) > Math.abs(dx) * 1.1) {
        lockedAxisRef.current = "y";
        return;
      }
      if (Math.abs(dx) > 9 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        // Only lock horizontal swipe when opening left (dx < 0) or closing an already-open row
        if (dx < 0 || baseOffsetRef.current < 0) {
          lockedAxisRef.current = "x";
          setDragging(true);
          didSwipeRef.current = true;
        } else {
          lockedAxisRef.current = "y";
          return;
        }
      } else {
        return;
      }
    }

    if (lockedAxisRef.current !== "x") return;
    let next = baseOffsetRef.current + dx;
    if (next > 0) next = 0;
    if (next < -openWidth) {
      // Gentle rubber-band past openWidth
      next = -openWidth + (next + openWidth) * 0.25;
    }
    setOffsetX(next);
  };

  const handleTouchEnd = () => {
    if (lockedAxisRef.current === "x") {
      const shouldOpen = offsetX < -(openWidth * 0.42);
      setDragging(false);
      setOffsetX(shouldOpen ? -openWidth : 0);
      onOpenChange(shouldOpen ? rowId : null);
    } else {
      setDragging(false);
    }
    startXRef.current = null;
    startYRef.current = null;
    lockedAxisRef.current = null;
  };

  const handleRowClick = () => {
    if (didSwipeRef.current) {
      didSwipeRef.current = false;
      return;
    }
    if (selectMode) {
      if (selectable) onToggleSelect?.();
      return;
    }
    if (isOpen) {
      onOpenChange(null);
      return;
    }
    onTap();
  };

  const handleDeleteClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (deleting || !onQuickDelete) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = window.setTimeout(() => setConfirmingDelete(false), 3200);
      return;
    }
    setDeleting(true);
    try {
      await onQuickDelete();
      onOpenChange(null);
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  };

  return (
    <div className="relative overflow-hidden select-none">
      {/* Revealed Swipe Action Tray */}
      {actionsEnabled && (offsetX < -1 || isOpen) && (
        <div
          className="absolute inset-y-0 right-0 flex items-stretch"
          style={{ width: `${openWidth}px` }}
        >
          {canEdit && onQuickEdit && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenChange(null);
                onQuickEdit();
              }}
              aria-label="Edit note"
              className="flex-1 flex flex-col items-center justify-center gap-1 text-white text-[11px] font-semibold cursor-pointer"
              style={{ backgroundColor: "var(--accent-solid)" }}
            >
              <Pencil className="w-[15px] h-[15px]" strokeWidth={2.1} />
              <span>Edit</span>
            </button>
          )}
          {canDelete && onQuickDelete && (
            <button
              type="button"
              disabled={deleting}
              onClick={(e) => void handleDeleteClick(e)}
              aria-label={confirmingDelete ? "Confirm delete note" : "Delete note"}
              className="flex-1 flex flex-col items-center justify-center gap-1 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-60"
              style={{ backgroundColor: "var(--err-solid)" }}
            >
              <Trash2 className="w-[15px] h-[15px]" strokeWidth={2.1} />
              <span>{deleting ? "…" : confirmingDelete ? "Confirm" : "Delete"}</span>
            </button>
          )}
        </div>
      )}

      {/* Foreground Sliding Row Surface */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onClick={handleRowClick}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleRowClick();
          }
        }}
        className={`mobile-row relative w-full text-left flex items-center ${
          selectMode && !selectable ? "opacity-45 cursor-default" : "cursor-pointer"
        }`}
        style={{
          backgroundColor: selected ? "var(--accent-soft)" : "var(--surface)",
          transform: `translate3d(${offsetX.toFixed(1)}px, 0, 0)`,
          transition: dragging ? "none" : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
          willChange: dragging ? "transform" : undefined,
        }}
      >
        {selectMode && (
          <div className="pl-4 pr-1 py-3.5 shrink-0 flex items-center">
            {selectable ? (
              <span
                className="w-[22px] h-[22px] rounded-full border-2 inline-flex items-center justify-center transition-colors"
                style={{
                  backgroundColor: selected ? "var(--accent-solid)" : "transparent",
                  borderColor: selected ? "var(--accent-solid)" : "var(--hairline-strong)",
                }}
              >
                {selected && <Check className="w-3.5 h-3.5 text-white" strokeWidth={2.8} />}
              </span>
            ) : (
              <span
                className="w-[22px] h-[22px] rounded-full border border-dashed inline-block"
                style={{ borderColor: "var(--hairline-strong)" }}
              />
            )}
          </div>
        )}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
