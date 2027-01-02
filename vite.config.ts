import { defineConfig } from "vite";
import fs from "node:fs";
import path from "node:path";

const tauriPlatform = String(process.env.TAURI_ENV_PLATFORM || "").toLowerCase();
const isDesktopTauri =
  Boolean(tauriPlatform) && tauriPlatform !== "android" && tauriPlatform !== "ios";
let resolvedOutDir = "dist";

export default defineConfig({
  base: "./",
  clearScreen: false,
  plugins: [
    {
      name: "exclude-web-catalog-for-desktop-tauri",
      configResolved(config) {
        resolvedOutDir = path.resolve(config.root, config.build.outDir);
      },
      closeBundle() {
        // Strip web-only SEO/PWA files from all Tauri bundles
        if (tauriPlatform) {
          for (const name of ["og-preview.png", "privacy.html", "iphone-install.html", "sw.js", "manifest.json", "robots.txt", "sitemap.xml", "google06fd7a0cd3639503.html"]) {
            const target = path.resolve(resolvedOutDir, name);
            if (fs.existsSync(target)) fs.unlinkSync(target);
          }
        }
        // Keep cards_web.json.gz bundled on Web/PWA and Tauri Mobile (no bundled SQLite there).
        // Strip it only on desktop Tauri builds where SQLite is already bundled locally.
        if (!isDesktopTauri) return;
        for (const name of ["cards_web.json.gz", "cards_web.json"]) {
          const target = path.resolve(resolvedOutDir, name);
          if (fs.existsSync(target)) fs.unlinkSync(target);
        }
      },
    },
  ],
  server: {
    port: 1420,
    strictPort: true,
    host: "0.0.0.0",
  },
});
