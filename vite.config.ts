import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { visualizer } from "rollup-plugin-visualizer";
import { VitePWA } from "vite-plugin-pwa";


export default defineConfig({
  plugins: [
    react(),
    visualizer({
      open: true,
      filename: 'dist/stats.html',
      gzipSize: true,
      brotliSize: true,
    }) as any,
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "script",
      strategies: "generateSW", // Changed back to generateSW ok
      manifest: false,
      workbox: {
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        // The item-delivery screens and their words are fetched when opened,
        // not downloaded in the background for every food customer.
        globIgnores: ["**/RidePage-*", "**/SendFlow-*", "**/ReceiverPage-*", "**/PlaceSearch-*", "**/useTurnstile-*", "**/en-*", "**/sw-*"],
        // /v/* are vendor order pages served by the Worker through Netlify's
        // proxy (public/_redirects). The service worker must not answer them
        // with the SPA shell or cache them.
        navigateFallbackDenylist: [/^\/v\//],
        runtimeCaching: [
          {
            urlPattern: ({ request, url }) => request.destination === "document" && !url.pathname.startsWith("/v/") && !url.pathname.startsWith("/l/"),
            handler: "NetworkFirst",
            options: {
              cacheName: "html-cache",
            },
          },
          {
            urlPattern: ({ request }) =>
              ["style", "script", "worker"].includes(request.destination),
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "assets-cache",
            },
          },
        ],
      },
    }),
  ],
  base: "/",
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    headers: {
      'Cross-Origin-Embedder-Policy': 'unsafe-none',
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    },
    hmr: {
      path: "/__hmr",
      protocol: "ws",
      clientPort: 5173,
    },
  },
});