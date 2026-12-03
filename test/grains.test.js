import { describe, it, expect } from 'vitest';
import { GrainCloud, GRAIN_PARAM as P, MAX_GRAINS, GRAIN_SHAPE } from '../src/dsp/grains.js';
import { sine, noise, stats, expectClean, rms, runBlocks, lcg } from './helpers.js';

function make(sr, params = {}, block = 128) {
  const g = new GrainCloud();
  g.prepare(sr, block);
  for (const [k, v] of Object.entries(params)) g.setParam(P[k], v);
  return g;
}

function goertzel(buf, freq, sr, from = 0, to = buf.length) {
  const w = 2 * Math.PI * freq / sr;
  const c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = from; i < to; i++) {
    const s = buf[i] + c * s1 - s2;
    s2 = s1; s1 = s;
  }
  return s1 * s1 + s2 * s2 - c * s1 * s2;
}

describe('GrainCloud', () => {
  for (const sr of [44100, 48000]) {
    it(`@ ${sr}: spento è un bypass esatto`, () => {
      const g = make(sr);
      const x = noise(sr, 3);
      const [L, R] = runBlocks(g, x, x);
      expect(Array.from(L)).toEqual(Array.from(x));
      expect(Array.from(R)).toEqual(Array.from(x));
    });

    it(`@ ${sr}: nessun NaN o denormale con parametri estremi`, () => {
      const r = lcg(11);
      const g = make(sr, { ON: 1, MIX: 1 });
      const x = noise(sr * 6, 5);
      const y = noise(sr * 6, 6);
      const [L, R] = runBlocks(g, x, y, 128, (b) => {
        if (b % 40 === 0) {
          g.setParam(P.SIZE, 5 + (r() * 0.5 + 0.5) * 995);
          g.setParam(P.DENSITY, 1 + (r() * 0.5 + 0.5) * 199);
          g.setParam(P.POSITION, r() * 0.5 + 0.5);
          g.setParam(P.SPRAY, r() * 0.5 + 0.5);
          g.setParam(P.PITCH, r() * 24);
          g.setParam(P.PITCH_RAND, (r() * 0.5 + 0.5) * 24);
          g.setParam(P.REVERSE, r() * 0.5 + 0.5);
          g.setParam(P.SHAPE, Math.floor((r() * 0.5 + 0.5) * 3));
          g.setParam(P.FREEZE, r() > 0.6 ? 1 : 0);
        }
      });
      expectClean(expect, L, R);
      expect(stats(L).peak).toBeLessThan(4);
      expect(stats(R).peak).toBeLessThan(4);
    });

    it(`@ ${sr}: i grani non leggono mai oltre la testina né materiale sovrascritto`, () => {
      const r = lcg(21);
      const g = make(sr, { ON: 1, MIX: 1, DENSITY: 150 });
      const x = noise(sr * 20, 7);
      let violations = 0, checked = 0;
      runBlocks(g, x, x, 128, (b) => {
        // Controllo prima di elaborare il blocco b: stato alla fine del blocco b−1.
        for (let k = 0; k < MAX_GRAINS; k++) {
          if (!g.gActive[k] || g.gRel[k] > 0) continue; // in chiusura dopo un cambio di FREEZE
          let d = g.writePos - g.gPos[k];
          if (d < 0) d += g.bufLen;
          checked++;
          if (d < 1 || d > g.filled) violations++;
        }
        if (b % 25 === 0) {
          g.setParam(P.SIZE, 5 + (r() * 0.5 + 0.5) * 995);
          g.setParam(P.POSITION, r() * 0.5 + 0.5);
          g.setParam(P.SPRAY, r() * 0.5 + 0.5);
          g.setParam(P.PITCH, r() * 24);
          g.setParam(P.PITCH_RAND, (r() * 0.5 + 0.5) * 24);
          g.setParam(P.REVERSE, r() * 0.5 + 0.5);
          g.setParam(P.FREEZE, r() > 0.7 ? 1 : 0);
        }
      });
      expect(checked).toBeGreaterThan(10000);
      expect(violations).toBe(0);
    });
  }

  it('spegnendo i grani si torna al bypass esatto dopo la coda', () => {
    const sr = 48000;
    const g = make(sr, { ON: 1, MIX: 1, SIZE: 200 });
    const x = noise(sr * 2, 9);
    runBlocks(g, x, x);
    expect(g.activeCount).toBeGreaterThan(0);
    g.setParam(P.ON, 0);
    runBlocks(g, x.subarray(0, sr / 2), x.subarray(0, sr / 2)); // coda ≤ 200 ms + dissolvenza
    expect(g.activeCount).toBe(0);
    const y = noise(4096, 10);
    const [L] = runBlocks(g, y, y);
    expect(Array.from(L)).toEqual(Array.from(y));
  });

  it('FREEZE: con ingresso muto i grani continuano a suonare il materiale congelato', () => {
    const sr = 48000;
    const g = make(sr, { ON: 1, MIX: 1, SIZE: 100, DENSITY: 40, POSITION: 0.05 });
    const x = noise(sr * 2, 12);
    runBlocks(g, x, x);
    g.setParam(P.FREEZE, 1);
    const before = g.bufL.slice();
    const z = new Float32Array(sr * 2);
    const [L] = runBlocks(g, z, z);
    expect(rms(L, sr / 2, sr * 2)).toBeGreaterThan(0.05);
    expect(g.bufL).toEqual(before); // il buffer non viene toccato
    // Senza freeze lo stesso scenario si spegne: il buffer si riempie di silenzio.
    const h = make(sr, { ON: 1, MIX: 1, SIZE: 100, DENSITY: 40, POSITION: 0.05 });
    runBlocks(h, x, x);
    const [L2] = runBlocks(h, z, z);
    expect(rms(L2, sr, sr * 2)).toBeLessThan(1e-6);
  });

  it('livello: la normalizzazione tiene il wet vicino al dry anche con molta sovrapposizione', () => {
    const sr = 48000;
    const x = noise(sr * 6, 13, 0.3);
    const dry = rms(x);
    for (const [size, dens] of [[50, 10], [200, 50], [1000, 200]]) {
      const g = make(sr, { ON: 1, MIX: 1, SIZE: size, DENSITY: dens, POSITION: 0.2, SPRAY: 0.5 });
      const [L] = runBlocks(g, x, x);
      const wet = rms(L, sr * 3, sr * 6);
      expect(wet).toBeGreaterThan(dry * 0.25);
      expect(wet).toBeLessThan(dry * 2);
    }
  });

  it('pitch +12 sposta l\'energia all\'ottava superiore', () => {
    const sr = 48000;
    const x = sine(sr * 4, 440, sr, 0.5);
    const g = make(sr, { ON: 1, MIX: 1, SIZE: 150, DENSITY: 20, PITCH: 12, SPREAD: 0 });
    const [L] = runBlocks(g, x, x);
    const e880 = goertzel(L, 880, sr, sr * 2, sr * 4);
    const e440 = goertzel(L, 440, sr, sr * 2, sr * 4);
    expect(e880).toBeGreaterThan(e440 * 50);
  });

  it('deterministico: stesso seme stesso risultato; il blocco cambia solo la normalizzazione', () => {
    const sr = 44100;
    const x = noise(sr * 2, 14);
    const params = { ON: 1, MIX: 1, PITCH_RAND: 7, SPRAY: 0.4, REVERSE: 0.5, SHAPE: GRAIN_SHAPE.PERCUSSIVE };
    const a = make(sr, params, 128); a.setSeed(42);
    const b = make(sr, params, 128); b.setSeed(42);
    const c = make(sr, params, 128); c.setSeed(43);
    const d = make(sr, params, 64); d.setSeed(42);
    const [La] = runBlocks(a, x, x, 128);
    const [Lb] = runBlocks(b, x, x, 128);
    const [Lc] = runBlocks(c, x, x, 128);
    const [Ld] = runBlocks(d, x, x, 64);
    expect(Array.from(Lb)).toEqual(Array.from(La));
    expect(Array.from(Lc)).not.toEqual(Array.from(La));
    let maxDiff = 0;
    for (let i = 0; i < La.length; i++) maxDiff = Math.max(maxDiff, Math.abs(La[i] - Ld[i]));
    // Unica differenza: la normalizzazione aggiornata a ogni blocco (vedi DECISIONS.md).
    expect(maxDiff).toBeLessThan(0.01);
  });
});
