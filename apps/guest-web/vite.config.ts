import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const root = path.dirname(fileURLToPath(import.meta.url));
const api = process.env.RMS_API_URL ?? 'http://127.0.0.1:3000';
// Path-boundary regexes: '/g' must not swallow '/guest/'.
const proxy = Object.fromEntries(
  ['g', 's', 'a', 'i', 'webhooks', 'health'].map((segment) => [
    `^/${segment}(/|$)`,
    { target: api, changeOrigin: false },
  ]),
) as Record<string, { target: string; changeOrigin: boolean }>;

export default defineConfig({
  base: '/guest/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      devOptions: { enabled: false },
      manifest: {
        name: 'RMS Guest',
        short_name: 'RMS',
        start_url: '/guest/',
        display: 'standalone',
        background_color: '#0e1014',
        theme_color: '#0e1014',
        icons: [],
      },
      workbox: {
        navigateFallback: '/guest/index.html',
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
      },
    }),
  ],
  resolve: {
    alias: [
      {
        find: /^@rms\/shared-types$/,
        replacement: path.resolve(root, '../../packages/shared-types/src/index.ts'),
      },
      {
        find: /^@rms\/ui-kit$/,
        replacement: path.resolve(root, '../../packages/ui-kit/src/index.ts'),
      },
    ],
  },
  server: {
    proxy: {
      ...proxy,
      '/socket.io': { target: api, ws: true, changeOrigin: false },
      '/voice': {
        target: process.env.RMS_VOICE_URL ?? 'http://127.0.0.1:3100',
        ws: true,
        changeOrigin: false,
      },
    },
  },
  preview: {
    proxy: {
      ...proxy,
      '/socket.io': { target: api, ws: true, changeOrigin: false },
      '/voice': {
        target: process.env.RMS_VOICE_URL ?? 'http://127.0.0.1:3100',
        ws: true,
        changeOrigin: false,
      },
    },
  },
});
