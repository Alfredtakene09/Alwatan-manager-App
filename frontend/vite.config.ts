import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'
import { fileURLToPath, URL } from 'node:url'

const APP_NAME = 'Clinique Alwatan — Manager Pro'
const APP_SHORT_NAME = 'Alwatan Manager'
const THEME_COLOR = '#1b4f9c'

export default defineConfig({
  plugins: [
    vue(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['logo-alwatan.jpeg', 'logo-alwatan-256.jpeg', 'pwa/favicon-64.png', 'pwa/icon-192.png', 'pwa/icon-512.png'],
      manifest: {
        name: APP_NAME,
        short_name: APP_SHORT_NAME,
        description: 'Gestion clinique Alwatan — réception, consultation, laboratoire, pharmacie.',
        theme_color: THEME_COLOR,
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'any',
        scope: '/',
        start_url: '/',
        lang: 'fr',
        categories: ['medical', 'business', 'productivity'],
        icons: [
          {
            src: '/pwa/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,jpeg,svg,woff2}'],
        // logo.png (650 Ko) n’est pas utilisé par l’interface ; .woff = doublon des .woff2.
        globIgnores: ['**/logo.png'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/maj\.html$/],
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        cacheId: 'alwatan-sw-v4-browser-print',
        // Ne pas intercepter /api ni /assets : évite les erreurs Workbox « no-response » sur le LAN.
        runtimeCaching: [],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    // Postes avec ancien Edge (92) : garder les replis CSS (ex. height: 100% avant 100dvh),
    // sinon le minifieur les supprime et la sidebar ne défile plus.
    cssTarget: ['chrome92', 'edge92', 'firefox90', 'safari14'],
  },
  css: {
    lightningcss: {
      // Edge 92 gère déjà inset-inline / margin-inline : ne pas les réécrire en left/right
      // selon :lang() (casserait le placement en arabe). 524288 = Features.LogicalProperties.
      exclude: 524288,
    },
  },
  optimizeDeps: {
    include: ['@lucide/vue', 'vue', 'vue-router', 'pinia', 'axios'],
  },
  server: {
    port: 5173,
    host: '0.0.0.0',
    allowedHosts: true,
    strictPort: true,
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:4000',
        changeOrigin: true,
      },
    },
  },
})
