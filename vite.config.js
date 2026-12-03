import { defineConfig } from 'vite';

// COOP/COEP abilitano crossOriginIsolated → SharedArrayBuffer per parametri e meter.
// In produzione gli stessi header arrivano da public/_headers (Cloudflare Pages).
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  // Percorsi relativi: la build funziona anche in una sottocartella (GitHub Pages).
  base: './',
  server: { headers: isolation, host: true },
  preview: { headers: isolation, host: true },
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
  },
});
