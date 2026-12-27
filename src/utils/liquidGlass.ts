import type { LiquidGlassStyle } from "../types";

export interface LiquidGlassPrefs {
  style: LiquidGlassStyle;
  transparency: number; // 0 (opaque) to 100 (crystal clear)
}

const STYLE_KEY = "memorydeck-glass-style";
const TRANSPARENCY_KEY = "memorydeck-glass-transparency";

export function normalizeGlassStyle(raw?: string | null): LiquidGlassStyle {
  if (raw === "regular" || raw === "tinted") return raw;
  return "clear";
}

export function normalizeGlassTransparency(raw?: number | string | null): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return 78;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function loadLocalGlassPrefs(): LiquidGlassPrefs {
  if (typeof window === "undefined") {
    return { style: "clear", transparency: 78 };
  }
  const style = normalizeGlassStyle(localStorage.getItem(STYLE_KEY));
  const rawT = localStorage.getItem(TRANSPARENCY_KEY);
  const transparency = rawT !== null ? normalizeGlassTransparency(rawT) : 78;
  return { style, transparency };
}

export function saveLocalGlassPrefs(prefs: LiquidGlassPrefs): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(STYLE_KEY, prefs.style);
  localStorage.setItem(TRANSPARENCY_KEY, String(normalizeGlassTransparency(prefs.transparency)));
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

/**
 * Dynamically updates all Liquid Glass CSS optical variables on `<html>` so dragging
 * the transparency slider or toggling Clear / Regular / Tinted previews at 120Hz.
 */
export function applyLiquidGlassVars(prefs: LiquidGlassPrefs, dark: boolean): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const style = normalizeGlassStyle(prefs.style);
  const transparency = normalizeGlassTransparency(prefs.transparency);
  const t = transparency / 100; // 0 = solid opaque, 1 = maximum crystal clear

  root.dataset.glassStyle = style;
  root.dataset.glassTransparency = String(transparency);

  // Per-style clarity envelope (matching macOS 26/27 Clear vs Regular vs Tinted)
  const styleFactor = style === "clear" ? 1.0 : style === "regular" ? 0.72 : 0.44;
  const clarity = t * styleFactor;

  // Higher clarity -> lower surface opacity -> true behind-window macOS Liquid Glass lensing.
  // Split-pane children (paneList / paneDetail) composite over stage, so their alphas stay
  // calibrated to avoid stacking into an unintended opaque wall.
  const sidebarAlpha = dark
    ? lerp(0.96, 0.10, clarity)
    : lerp(0.96, 0.12, clarity);
  const stageAlpha = dark
    ? lerp(0.98, 0.26, clarity)
    : lerp(0.98, 0.30, clarity);
  const paneListAlpha = dark
    ? lerp(0.32, 0.08, clarity)
    : lerp(0.34, 0.10, clarity);
  const paneDetailAlpha = dark
    ? lerp(0.96, 0.22, clarity)
    : lerp(0.96, 0.28, clarity);
  const panelAlpha = dark
    ? lerp(0.97, 0.42, clarity)
    : lerp(0.97, 0.46, clarity);
  const drawerAlpha = dark
    ? lerp(0.98, 0.50, clarity)
    : lerp(0.98, 0.56, clarity);
  const popoverAlpha = dark
    ? lerp(0.96, 0.16, clarity)
    : lerp(0.96, 0.18, clarity);
  const controlAlpha = dark
    ? lerp(0.11, 0.09, clarity)
    : lerp(0.86, 0.46, clarity);
  const controlHoverAlpha = dark
    ? lerp(0.18, 0.15, clarity)
    : lerp(0.96, 0.72, clarity);
  const inputAlpha = dark
    ? lerp(0.10, 0.08, clarity)
    : lerp(0.92, 0.44, clarity);

  const blurPx = Math.round(lerp(0, style === "clear" ? 38 : style === "regular" ? 30 : 22, t));
  const satPct = Math.round(lerp(100, style === "clear" ? 220 : style === "regular" ? 190 : 155, t));
  const rimStrength = lerp(0.18, 1.0, Math.min(1, t * 1.15));

  const s = root.style;
  if (dark) {
    s.setProperty("--glass-sidebar", `rgba(18, 24, 32, ${sidebarAlpha.toFixed(3)})`);
    s.setProperty("--glass-stage", `rgba(17, 22, 28, ${stageAlpha.toFixed(3)})`);
    s.setProperty("--glass-pane-list", `rgba(19, 25, 33, ${paneListAlpha.toFixed(3)})`);
    s.setProperty("--glass-pane-detail", `rgba(22, 28, 36, ${paneDetailAlpha.toFixed(3)})`);
    s.setProperty("--glass-panel", `rgba(22, 29, 38, ${panelAlpha.toFixed(3)})`);
    s.setProperty("--glass-drawer", `rgba(20, 26, 34, ${drawerAlpha.toFixed(3)})`);
    s.setProperty("--glass-popover", `rgba(18, 24, 32, ${popoverAlpha.toFixed(3)})`);
    s.setProperty("--glass-control", `rgba(255, 255, 255, ${controlAlpha.toFixed(3)})`);
    s.setProperty("--glass-control-hover", `rgba(255, 255, 255, ${controlHoverAlpha.toFixed(3)})`);
    s.setProperty("--glass-input", `rgba(255, 255, 255, ${inputAlpha.toFixed(3)})`);
    s.setProperty("--glass-rim-top", `rgba(255, 255, 255, ${(0.34 * rimStrength).toFixed(3)})`);
    s.setProperty("--glass-rim-mid", `rgba(110, 192, 236, ${(0.14 * rimStrength).toFixed(3)})`);
    s.setProperty("--glass-rim-bot", `rgba(255, 255, 255, ${(0.18 * rimStrength).toFixed(3)})`);
  } else {
    s.setProperty("--glass-sidebar", `rgba(246, 250, 254, ${sidebarAlpha.toFixed(3)})`);
    s.setProperty("--glass-stage", `rgba(248, 251, 254, ${stageAlpha.toFixed(3)})`);
    s.setProperty("--glass-pane-list", `rgba(244, 249, 253, ${paneListAlpha.toFixed(3)})`);
    s.setProperty("--glass-pane-detail", `rgba(255, 255, 255, ${paneDetailAlpha.toFixed(3)})`);
    s.setProperty("--glass-panel", `rgba(252, 254, 255, ${panelAlpha.toFixed(3)})`);
    s.setProperty("--glass-drawer", `rgba(252, 254, 255, ${drawerAlpha.toFixed(3)})`);
    s.setProperty("--glass-popover", `rgba(248, 252, 255, ${popoverAlpha.toFixed(3)})`);
    s.setProperty("--glass-control", `rgba(255, 255, 255, ${controlAlpha.toFixed(3)})`);
    s.setProperty("--glass-control-hover", `rgba(255, 255, 255, ${controlHoverAlpha.toFixed(3)})`);
    s.setProperty("--glass-input", `rgba(255, 255, 255, ${inputAlpha.toFixed(3)})`);
    s.setProperty("--glass-rim-top", `rgba(255, 255, 255, ${(0.95 * rimStrength).toFixed(3)})`);
    s.setProperty("--glass-rim-mid", `rgba(14, 86, 125, ${(0.14 * rimStrength).toFixed(3)})`);
    s.setProperty("--glass-rim-bot", `rgba(255, 255, 255, ${(0.58 * rimStrength).toFixed(3)})`);
  }
  s.setProperty("--glass-blur-px", `${blurPx}px`);
  s.setProperty("--glass-sat-pct", `${satPct}%`);
}
