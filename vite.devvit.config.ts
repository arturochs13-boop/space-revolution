import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { devvit } from '@devvit/start/vite';

// Devvit builds the Reddit client + Node server. The Vercel build keeps using
// the original vite.config.ts so both targets can ship from the same sources.
export default defineConfig({
  plugins: [react(), devvit()],
  build: {
    target: 'es2020',
    assetsInlineLimit: 4096,
  },
});
