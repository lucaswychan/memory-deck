import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** Strip legacy .woff / .ttf font fallbacks from KaTeX CSS (modern macOS/iOS WKWebView uses .woff2 only, saving ~850 KB). */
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

const devHost = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [katexWoff2Only(), react(), tailwindcss()],
  clearScreen: false,
  build: {
    target: "safari15",
    modulePreload: { polyfill: false },
    cssMinify: true,
    rollupOptions: {
      output: {
        manualChunks: {
          katex: ["katex"],
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: devHost || false,
    hmr: devHost
      ? {
          protocol: "ws",
          host: devHost,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
