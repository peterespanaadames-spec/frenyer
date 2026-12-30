import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Lista explícita de hosts permitidos (protección ante DNS rebinding).
// Para usar otro dominio en el preview: FRENYER_ALLOWED_HOSTS="midominio.com".
const allowedHosts = (process.env.FRENYER_ALLOWED_HOSTS || 'localhost,127.0.0.1')
  .split(',')
  .map((host) => host.trim())
  .filter(Boolean);

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      // El backend (/api/*) nunca se cachea: siempre va al servidor con sesión.
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff2}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
            method: 'GET'
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
            method: 'POST'
          }
        ]
      },
      manifest: {
        name: 'FRENYER',
        short_name: 'FRENYER',
        description: 'Sistema de gestión empresarial bimonetario',
        theme_color: '#111827',
        background_color: '#f5f6f8',
        display: 'standalone',
        start_url: '/',
        lang: 'es',
        icons: []
      }
    })
  ],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts,
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts,
  },
  test: {
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    passWithNoTests: true,
  },
});
