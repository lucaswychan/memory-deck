#!/usr/bin/env node
/**
 * Automated WCAG 2.1 contrast, semantic hue separation, and solid-control
 * invariant test for MemoryDeck's light and dark theme tokens.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function hexToRgb(hex) {
  const clean = hex.trim().replace(/^#/, "");
  const full = clean.length === 3 ? clean.replace(/(.)/g, "$1$1") : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    throw new Error(`Invalid hex color: ${hex}`);
  }
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatio(hexA, hexB) {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

function hueDegrees(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return ((h * 60) + 360) % 360;
}

function parseBlockVars(css, blockRegex) {
  const m = css.match(blockRegex);
  if (!m) throw new Error(`Could not locate CSS block matching ${blockRegex}`);
  const vars = {};
  for (const [, name, val] of m[1].matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[name] = val.trim();
  }
  return vars;
}

const failures = [];
let checks = 0;

function assertCheck(cond, msg) {
  checks += 1;
  if (!cond) failures.push(msg);
}

// 1 & 2 & 3: Parse src/index.css light & dark blocks
const appCss = fs.readFileSync(path.join(ROOT, "src/index.css"), "utf8");
const light = parseBlockVars(appCss, /:root\s*\{([\s\S]*?)\n\}/);
const dark = parseBlockVars(appCss, /html\.dark\s*\{([\s\S]*?)\n\}/);

const surfaces = ["surface", "canvas", "sidebar"];
const foregrounds = ["ink", "ink-2", "ink-3", "accent", "accent-sources", "ok", "warn", "err"];
const solids = ["accent-solid", "accent-solid-hover", "accent-sources-solid", "warn-solid", "err-solid"];
const semanticHues = ["accent", "accent-sources", "ok", "warn", "err"];

for (const [mode, vars] of [["light", light], ["dark", dark]]) {
  for (const fg of foregrounds) {
    assertCheck(Boolean(vars[fg]), `src/index.css [${mode}] missing --${fg}`);
    for (const bg of surfaces) {
      const ratio = contrastRatio(vars[fg], vars[bg]);
      assertCheck(
        ratio >= 4.5,
        `src/index.css [${mode}] --${fg} (${vars[fg]}) on --${bg} (${vars[bg]}) = ${ratio.toFixed(2)}:1 < 4.50:1 (WCAG AA)`
      );
    }
  }

  for (const solid of solids) {
    assertCheck(Boolean(vars[solid]), `src/index.css [${mode}] missing --${solid}`);
    const ratio = contrastRatio("#ffffff", vars[solid]);
    assertCheck(
      ratio >= 4.5,
      `src/index.css [${mode}] #ffffff on --${solid} (${vars[solid]}) = ${ratio.toFixed(2)}:1 < 4.50:1 (WCAG AA)`
    );
  }

  for (let i = 0; i < semanticHues.length; i += 1) {
    for (let j = i + 1; j < semanticHues.length; j += 1) {
      const a = semanticHues[i];
      const b = semanticHues[j];
      const diff = Math.abs(hueDegrees(vars[a]) - hueDegrees(vars[b]));
      const sep = Math.min(diff, 360 - diff);
      assertCheck(
        sep >= 30,
        `src/index.css [${mode}] hue collision: --${a} (${hueDegrees(vars[a]).toFixed(1)}°) vs --${b} (${hueDegrees(vars[b]).toFixed(1)}°) = ${sep.toFixed(1)}° < 30°`
      );
    }
  }
}

// Verify docs/index.html stays synchronized on core contrast tokens
const docsHtml = fs.readFileSync(path.join(ROOT, "docs/index.html"), "utf8");
const docsLight = parseBlockVars(docsHtml, /:root\s*\{([\s\S]*?)\n\s*\}/);
const docsDark = parseBlockVars(docsHtml, /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([\s\S]*?)\n\s*\}/);
for (const [mode, vars] of [["light", docsLight], ["dark", docsDark]]) {
  for (const fg of ["ink", "ink-2", "ink-3", "accent", "accent-sources", "ok"]) {
    for (const bg of surfaces) {
      const ratio = contrastRatio(vars[fg], vars[bg]);
      assertCheck(
        ratio >= 4.5,
        `docs/index.html [${mode}] --${fg} (${vars[fg]}) on --${bg} (${vars[bg]}) = ${ratio.toFixed(2)}:1 < 4.50:1`
      );
    }
  }
  for (const solid of ["accent-solid", "accent-solid-hover"]) {
    const ratio = contrastRatio("#ffffff", vars[solid]);
    assertCheck(
      ratio >= 4.5,
      `docs/index.html [${mode}] #ffffff on --${solid} (${vars[solid]}) = ${ratio.toFixed(2)}:1 < 4.50:1`
    );
  }
}

// 4: Static scan across src/ ensuring no white-foreground control uses a non-solid semantic var background
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(tsx|ts|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const nonSolidBgRe = /background(?:-color|Color)\s*[:=][^;\n}]*var\(--(accent|accent-sources|warn|err|ok)\)/;
const whiteFgRe = /(?:text-white|color\s*:\s*["']?#fff(?:fff)?["']?|switch-thumb)/i;

for (const file of walk(path.join(ROOT, "src"))) {
  const rel = path.relative(ROOT, file);
  const lines = fs.readFileSync(file, "utf8").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    if (!nonSolidBgRe.test(lines[i])) continue;
    const windowText = lines.slice(Math.max(0, i - 4), Math.min(lines.length, i + 5)).join("\n");
    if (whiteFgRe.test(windowText)) {
      assertCheck(
        false,
        `${rel}:${i + 1} pairs white foreground with non-solid semantic background (${lines[i].trim()}); use --*-solid instead`
      );
    }
  }
}

// 5: Banished UI copy & zero-legacy folder/skill guard across the entire repository
function walkAllText(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "target", "dist", ".git", "assets"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkAllText(full, out);
    else if (/\.(tsx|ts|css|rs|md|html|mjs|sh|rb)$/.test(entry.name)) out.push(full);
  }
  return out;
}

for (const file of walkAllText(path.join(ROOT, "src")).filter((f) => f.endsWith(".tsx"))) {
  const rel = path.relative(ROOT, file);
  const content = fs.readFileSync(file, "utf8");
  for (const [idx, line] of content.split("\n").entries()) {
    if (/^\s*(import|export|interface|type|const|onOpenVaultPath|\/\/|\*)/.test(line)) continue;
    const textMatches = line.match(/>([^<>{]*\bvault\b[^<>{]*)</i);
    assertCheck(
      !textMatches,
      `${rel}:${idx + 1} contains banished user-facing 'vault' wording: ${line.trim()}`
    );
  }
}

const legacyForbiddenRe =
  /agent_vault|vault-hygiene|vault_hygiene|--vault\b|MEMORYDECK_VAULT_PATH|<VAULT_PATH>|VAULT_MEMORY_POINTER|vault:read|vault:write|\bvault_(find|read|write|claim)\b/i;

for (const target of [
  "src",
  "src-tauri/src",
  "skills",
  "docs",
  "Casks",
  "README.md",
  "CONTRIBUTING.md",
  "install.sh",
  "bin",
]) {
  const fullTarget = path.join(ROOT, target);
  if (!fs.existsSync(fullTarget)) continue;
  const files = fs.statSync(fullTarget).isDirectory() ? walkAllText(fullTarget) : [fullTarget];
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, "utf8");
    const m = content.match(legacyForbiddenRe);
    assertCheck(!m, `${rel} contains forbidden legacy reference '${m?.[0]}'`);
  }
}

if (failures.length > 0) {
  console.error(`Theme invariant check FAILED (${failures.length} violation(s) out of ${checks} checks):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(`Theme invariants PASSED (${checks} WCAG 2.1 AA, hue separation, and solid-control checks).`);
