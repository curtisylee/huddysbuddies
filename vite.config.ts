import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'exercises/*.png', 'icons.svg'],
      manifest: {
        name: "Hudson's Workout",
        short_name: 'Workout',
        description: 'Daily guided workout coach for kids',
        theme_color: '#1a1a1e',
        background_color: '#1a1a1e',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        runtimeCaching: [
          {
            // Recorded coach voice clips — names change when re-recorded, so cache forever
            urlPattern: /\/voice\/[^/]+\.(m4a|mp3|wav)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'coach-voice',
              expiration: { maxEntries: 500 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // List of recorded lines — fresh when online, cached copy offline
            urlPattern: /\/voice\/manifest\.json$/,
            handler: 'NetworkFirst',
            options: { cacheName: 'coach-voice-manifest', networkTimeoutSeconds: 3 },
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
    }),
  ],
})
