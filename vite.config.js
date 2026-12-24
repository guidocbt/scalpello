import { defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// Scrive sw.js a fine build: elenco di tutti i file pubblicati e una versione che cambia
// quando cambia il loro contenuto.
function serviceWorker() {
  let outDir;
  const walk = (dir) => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  return {
    name: 'scalpello-sw',
    apply: 'build',
    configResolved(c) { outDir = join(c.root, c.build.outDir); },
    closeBundle() {
      const files = walk(outDir)
        .map((p) => relative(outDir, p).split('\\').join('/'))
        .filter((f) => f !== 'sw.js' && f !== '_headers')
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)));
      const template = readFileSync('sw.template.js', 'utf8');
      writeFileSync(join(outDir, 'sw.js'), template
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__FILES__', JSON.stringify(['./', ...files.map((f) => `./${f}`)])));
    },
  };
}

// COOP/COEP abilitano crossOriginIsolated → SharedArrayBuffer per parametri e meter.
// In produzione gli stessi header arrivano da public/_headers (Cloudflare Pages).
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  // Percorsi relativi: la build funziona anche in una sottocartella (GitHub Pages).
  base: './',
  plugins: [serviceWorker()],
  server: { headers: isolation, host: true },
  preview: { headers: isolation, host: true },
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
  },
});
