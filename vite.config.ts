import { defineConfig } from "vite";
import fs from "node:fs";
import path from "node:path";

const isTauriBuild = Boolean(process.env.TAURI_ENV_PLATFORM);

export default defineConfig({
  base: "./",
  clearScreen: false,
  plugins: [
    {
      name: "exclude-web-catalog-for-tauri",
      closeBundle() {
        if (!isTauriBuild) return;
        for (const name of ["cards_web.json.gz", "cards_web.json", "sw.js", "manifest.json"]) {
          const target = path.resolve("dist", name);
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
