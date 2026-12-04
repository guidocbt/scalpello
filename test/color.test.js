import { describe, it, expect } from 'vitest';
import { ColorStage, COLOR_PARAM as P } from '../src/dsp/color.js';
import { HB_LATENCY, Halfband2x } from '../src/dsp/oversampler.js';
import { sine, noise, stats, expectClean, rms, runBlocks } from './helpers.js';

function make(sr, params = {}) {
  const c = new ColorStage();
  c.prepare(sr, 128);
  for (const [k, v] of Object.entries(params)) c.setParam(P[k], v);
  return c;
}

function goertzel(buf, freq, sr, from = 0, to = buf.length) {
  const c = 2 * Math.cos(2 * Math.PI * freq / sr);
  let s1 = 0, s2 = 0;
  for (let i = from; i < to; i++) { const s = buf[i] + c * s1 - s2; s2 = s1; s1 = s; }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) * 2 / (to - from);
}

describe('Oversampler 2x', () => {
  it('su + giù restituisce il segnale ritardato di HB_LATENCY (banda utile)', () => {
    const sr = 48000;
    for (const f of [100, 1000, 8000]) {
      const h = new Halfband2x();
      const x = sine(4000, f, sr, 0.8);
      let err = 0;
      for (let i = 0; i < x.length; i++) {
        h.upsample(x[i]);
        const y = h.downsample(h.up0, h.up1);
        if (i > 200) err = Math.max(err, Math.abs(y - x[i - HB_LATENCY]));
      }
      expect(err).toBeLessThan(1e-3);
    }
  });
});

describe('ColorStage', () => {
  for (const sr of [44100, 48000]) {
    it(`@ ${sr}: a riposo è il segnale ritardato di ${HB_LATENCY} campioni, esatto`, () => {
      const c = make(sr);
      const x = noise(sr / 2, 1);
      const [L] = runBlocks(c, x, x);
      for (let i = HB_LATENCY; i < x.length; i++) expect(L[i]).toBe(x[i - HB_LATENCY]);
    });

    it(`@ ${sr}: nessun NaN o denormale con tutto al massimo`, () => {
      const c = make(sr, { DRIVE: 36, ASYM: 1, BITS: 1, DOWNSAMPLE: 64, TILT: 12, THRESHOLD: -60, RATIO: 20, MAKEUP: 24, ATTACK: 0.1, RELEASE: 10 });
      const x = noise(sr, 2, 0.9);
      const [L, R] = runBlocks(c, x, x);
      expectClean(expect, L, R);
      // Poi silenzio: le code si spengono senza denormali
      const z = new Float32Array(sr * 2);
      const [L2, R2] = runBlocks(c, z, z);
      expectClean(expect, L2, R2);
    });
  }

  it('saturazione: genera armoniche dispari, l\'asimmetria anche pari, nessuna continua', () => {
    const sr = 48000;
    const x = sine(sr, 200, sr, 0.8);
    const [sym] = runBlocks(make(sr, { DRIVE: 24 }), x, x);
    const [asy] = runBlocks(make(sr, { DRIVE: 24, ASYM: 1 }), x, x);
    const a = sr / 2, b = sr;
    expect(goertzel(sym, 600, sr, a, b)).toBeGreaterThan(0.05);
    expect(goertzel(sym, 400, sr, a, b)).toBeLessThan(0.005);
    expect(goertzel(asy, 400, sr, a, b)).toBeGreaterThan(0.02);
    let dc = 0;
    for (let i = a; i < b; i++) dc += asy[i];
    expect(Math.abs(dc / (b - a))).toBeLessThan(0.01);
    expect(stats(sym).peak).toBeLessThan(1.1);
  });

  it('oversampling: una nota acuta saturata produce poco aliasing', () => {
    const sr = 48000;
    const f = 5000; // 5ª armonica a 25 kHz → alias a 23 kHz senza oversampling
    const x = sine(sr, f, sr, 0.9);
    const [L] = runBlocks(make(sr, { DRIVE: 30 }), x, x);
    const fund = goertzel(L, f, sr, sr / 2, sr);
    // Alias della 7ª armonica (35 kHz → 13 kHz) e della 9ª (45 kHz → 3 kHz): cadono in
    // banda udibile senza oversampling. (La 5ª, 25 kHz → 23 kHz, cade nella banda di
    // transizione del filtro a mezza banda: attenuata poco, ma a 23 kHz.)
    expect(goertzel(L, 13000, sr, sr / 2, sr) / fund).toBeLessThan(0.01);
    expect(goertzel(L, 3000, sr, sr / 2, sr) / fund).toBeLessThan(0.01);
  });

  it('bitcrush: a 4 bit i valori stanno sulla griglia di 1/8', () => {
    const sr = 48000;
    const x = sine(4800, 100, sr, 0.7);
    const [L] = runBlocks(make(sr, { BITS: 4 }), x, x);
    for (let i = 1000; i < L.length; i++) expect(Math.abs(L[i] * 8 - Math.round(L[i] * 8))).toBeLessThan(1e-6);
  });

  it('downsample ÷4: il valore resta fermo per 4 campioni', () => {
    const sr = 48000;
    const x = noise(4800, 3);
    const [L] = runBlocks(make(sr, { DOWNSAMPLE: 4 }), x, x);
    let changes = 0;
    for (let i = 1000; i < 2000; i++) if (L[i] !== L[i - 1]) changes++;
    expect(changes).toBeGreaterThan(240);
    expect(changes).toBeLessThanOrEqual(251);
  });

  it('compressore: ratio 4, soglia −20 dB, un segnale a −6 dB viene ridotto di ~10,5 dB', () => {
    const sr = 48000;
    const x = sine(sr, 1000, sr, 0.5); // picco −6 dB
    const c = make(sr, { THRESHOLD: -20, RATIO: 4, ATTACK: 1, RELEASE: 100 });
    const [L] = runBlocks(c, x, x);
    const outDb = 20 * Math.log10(stats(L.subarray(sr / 2)).peak);
    expect(outDb).toBeGreaterThan(-6 - 10.5 - 1);
    expect(outDb).toBeLessThan(-6 - 10.5 + 1.5);
    expect(c.gainReductionDb).toBeGreaterThan(9);
  });

  it('tilt +12: alte su di ~6 dB, basse giù di ~6 dB', () => {
    const sr = 48000;
    for (const [f, sign] of [[60, -1], [12000, 1]]) {
      const x = sine(sr, f, sr, 0.25);
      const [L] = runBlocks(make(sr, { TILT: 12 }), x, x);
      const db = 20 * Math.log10(rms(L, sr / 2, sr) / rms(x, sr / 2, sr));
      expect(db * sign).toBeGreaterThan(4.5);
      expect(db * sign).toBeLessThan(6.5);
    }
  });
});
