import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Build output goes to web/dist; deploy copies it to /opt/<app>/public.
// During `vite dev`, /actions is proxied to a locally running server.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
    // Never inline images: the installer swaps placeholder images for the
    // live ones by file name (see deploy/remote-install.sh, "brand images").
    assetsInlineLimit: 0,
  },
  server: {
    proxy: { "/actions": "http://127.0.0.1:3420" },
  },
});
