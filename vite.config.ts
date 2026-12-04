import { defineConfig } from "vite";
import path from "path";

export default defineConfig({
  base: "./",
  clearScreen: false,
  resolve: {
    alias: {
      "@tauri-apps/api/window": path.resolve(__dirname, "src/tauriBridge.ts"),
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: "0.0.0.0",
  },
});
