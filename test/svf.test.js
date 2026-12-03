import { describe, it, expect } from 'vitest';
import { SvfFilter, SVF_PARAM } from '../src/dsp/svf.js';
import { sine, noise, runBlocks, stats, expectClean, rms } from './helpers.js';

function makeFilter(sr, params) {
  const f = new SvfFilter();
  for (const id of Object.values(SVF_PARAM)) f.setSmoothingMs(id, 0);
  f.prepare(sr, 128);
  for (const [id, v] of Object.entries(params)) f.setParam(SVF_PARAM[id], v);
  return f;
}

// Guadagno RMS a regime per una sinusoide.
function gainAt(sr, freq, params) {
  const f = makeFilter(sr, params);
  const x = sine(sr, freq, sr, 0.25);
  const [y] = runBlocks(f, x, x);
  return rms(y, sr / 2) / rms(x, sr / 2);
}

describe('SvfFilter', () => {
  for (const sr of [44100, 48000]) {
    describe(`@ ${sr} Hz`, () => {
      it('LP: passa le basse, attenua le alte', () => {
        const p = { CUTOFF: 1000, RESONANCE: 0, MORPH: 0 };
        expect(gainAt(sr, 100, p)).toBeGreaterThan(0.95);
        expect(gainAt(sr, 10000, p)).toBeLessThan(0.02);
      });

      it('HP: attenua le basse, passa le alte', () => {
        const p = { CUTOFF: 1000, RESONANCE: 0, MORPH: 2 };
        expect(gainAt(sr, 100, p)).toBeLessThan(0.02);
        expect(gainAt(sr, 10000, p)).toBeGreaterThan(0.95);
      });

      it('BP: picco unitario al cutoff con risonanza zero', () => {
        const g = gainAt(sr, 1000, { CUTOFF: 1000, RESONANCE: 0, MORPH: 1 });
        expect(g).toBeGreaterThan(0.9);
        expect(g).toBeLessThan(1.1);
      });

      it('NOTCH: buca al cutoff', () => {
        const p = { CUTOFF: 1000, RESONANCE: 0.5, MORPH: 3 };
        expect(gainAt(sr, 1000, p)).toBeLessThan(0.05);
        expect(gainAt(sr, 100, p)).toBeGreaterThan(0.9);
      });

      it('cutoff a 20 kHz in LP è quasi trasparente sotto i 5 kHz', () => {
        expect(gainAt(sr, 5000, { CUTOFF: 20000, MORPH: 0 })).toBeGreaterThan(0.97);
      });

      it('auto-oscillazione controllata: suona da solo dopo un impulso e resta limitato', () => {
        const f = makeFilter(sr, { CUTOFF: 440, RESONANCE: 1, MORPH: 1 });
        const x = new Float32Array(sr * 2);
        x[0] = 0.1;
        const [y] = runBlocks(f, x, x);
        const s = stats(y);
        expect(s.nan).toBe(0);
        expect(s.peak).toBeLessThan(4);
        expect(rms(y, sr, 2 * sr)).toBeGreaterThan(0.1); // oscilla ancora dopo 1 s
      });

      it('rumore forte + sweep di tutti i parametri: niente NaN, livelli limitati', () => {
        const f = new SvfFilter();
        f.prepare(sr, 128);
        const x = noise(sr * 2, 7, 1.0);
        const [y, z] = runBlocks(f, x, x, 128, (b) => {
          const t = b / 200;
          f.setParam(SVF_PARAM.CUTOFF, 20 * Math.pow(1000, (Math.sin(t) + 1) / 2));
          f.setParam(SVF_PARAM.RESONANCE, (Math.sin(t * 1.7) + 1) / 2);
          f.setParam(SVF_PARAM.MORPH, 1.5 + 1.5 * Math.sin(t * 0.9));
          f.setParam(SVF_PARAM.DRIVE, (Math.sin(t * 2.3) + 1) / 2);
        });
        expectClean(expect, y, z);
        expect(stats(y).peak).toBeLessThan(20);
      });

      it('silenzio dopo il segnale: nessun denormal, uscita che decade a zero esatto', () => {
        const f = makeFilter(sr, { CUTOFF: 200, RESONANCE: 0.8, MORPH: 0 });
        const x = new Float32Array(sr * 20);
        x.set(noise(1000, 3, 0.5));
        const [y] = runBlocks(f, x, x);
        expectClean(expect, y);
        expect(y[y.length - 1]).toBe(0);
      });
    });
  }
});
