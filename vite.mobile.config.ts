import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * Zero-dependency Vite plugin that inlines the compiled mobile JS + CSS directly
 * into a single self-contained `src-tauri/assets/mobile.html` with full HTML5
 * script/style double-escape safety (`</script`, `<!--`, `<script`, `</style`).
 */
function inlineSingleHtml(): Plugin {
  return {
    name: "memorydeck-inline-mobile-html",
    enforce: "post",
    generateBundle(_, bundle) {
      const htmlAsset = bundle["mobile.html"];
      if (!htmlAsset || htmlAsset.type !== "asset") return;
      let html = String(htmlAsset.source);

      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === "asset" && fileName.endsWith(".css")) {
          const re = new RegExp(
            `<link[^>]*href=["']/?${fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>`
          );
          const safeCss = String(item.source).replace(/<\/style/gi, "<\\/style");
          html = html.replace(re, () => `<style>${safeCss}</style>`);
          delete bundle[fileName];
        } else if (item.type === "chunk" && item.isEntry) {
          const re = new RegExp(
            `<script[^>]*src=["']/?${fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*></script>`
          );
          // Prevent HTML5 Script Data Double Escaped State (`<!--` + `<script`) and premature `</script`
          const safeCode = item.code
            .replace(/<!--/g, "<\\!--")
            .replace(/<\/script/gi, "<\\/script")
            .replace(/<script/gi, "<\\script");
          html = html.replace(re, () => `<script type="module">${safeCode}</script>`);
          delete bundle[fileName];
        }
      }

      htmlAsset.source = html;
    },
  };
}

function katexWoff2Only(): Plugin {
  return {
    name: "memorydeck-katex-woff2-only",
    enforce: "pre",
    transform(code, id) {
      if (!id.includes("katex") || !id.endsWith(".css")) return null;
      return {
        code: code.replace(
          /,?\s*url\([^)]+\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/g,
          ""
        ),
        map: null,
      };
    },
  };
}

export default defineConfig({
  plugins: [katexWoff2Only(), react(), tailwindcss(), inlineSingleHtml()],
  clearScreen: false,
  build: {
    outDir: "src-tauri/assets",
    emptyOutDir: true,
    target: "safari15",
    modulePreload: { polyfill: false },
    cssMinify: true,
    assetsInlineLimit: 100_000,
    rollupOptions: {
      input: "mobile.html",
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
