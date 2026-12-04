import { describe, it, expect } from 'vitest';
import { SpaceStage, SPACE_PARAM as P, DELAY_DIVISIONS } from '../src/dsp/space.js';
import { PitchShifter } from '../src/dsp/pitchShifter.js';
import { sine, noise, stats, expectClean, rms, runBlocks } from './helpers.js';

function make(sr, params = {}) {
  const s = new SpaceStage();
  s.prepare(sr, 128);
  for (const [k, v] of Object.entries(params)) s.setParam(P[k], v);
  // i tempi partono dal valore impostato, non scivolano dal default
  s.sTime.reset(s._delaySamples());
  return s;
}

function impulse(n, at = 0) {
  const x = new Float32Array(n);
  x[at] = 1;
  return x;
}

function upCrossings(buf, from, to) {
  let c = 0;
  for (let i = from + 1; i < to; i++) if (buf[i - 1] <= 0 && buf[i] > 0) c++;
  return c;
}

describe('SpaceStage', () => {
  for (const sr of [44100, 48000]) {
    it(`@ ${sr}: con i due MIX a zero è un bypass esatto`, () => {
      const s = make(sr);
      const x = noise(sr / 2, 1);
      const [L] = runBlocks(s, x, x);
      expect(Array.from(L)).toEqual(Array.from(x));
    });

    it(`@ ${sr}: delay di 100 ms, eco al campione giusto`, () => {
      const s = make(sr, { DLY_TIME: 100, DLY_FEEDBACK: 0, DLY_MIX: 1 });
      s.sDlyMix.reset(1);
      const x = impulse(sr / 2, 10);
      const [L] = runBlocks(s, x, x);
      const d = Math.round(0.1 * sr);
      let best = 0;
      for (let i = 0; i < L.length; i++) if (Math.abs(L[i]) > Math.abs(L[best])) best = i;
      expect(best).toBe(10 + d);
      expect(L[10 + d]).toBeGreaterThan(0.9);
    });

    it(`@ ${sr}: nessun NaN o denormale, livelli limitati con feedback 100 % e freeze`, () => {
      const s = make(sr, { DLY_TIME: 50, DLY_FEEDBACK: 1, DLY_PITCH: 7, DLY_TONE: -0.3, DLY_MIX: 0.5, DLY_PINGPONG: 1,
        REV_SIZE: 1, REV_DECAY: 30000, REV_DAMP: 0, REV_MOD: 1, REV_SHIMMER: 1, REV_MIX: 0.5 });
      const x = noise(sr * 3, 2, 0.8);
      const [L, R] = runBlocks(s, x, x, 128, (b) => {
        if (b === 400) s.setParam(P.FREEZE, 1);
        if (b === 800) s.setParam(P.FREEZE, 0);
      });
      expectClean(expect, L, R);
      expect(stats(L).peak).toBeLessThan(4);
      expect(stats(R).peak).toBeLessThan(4);
      const z = new Float32Array(sr * 8);
      s.setParam(P.DLY_FEEDBACK, 0.5);
      s.setParam(P.REV_DECAY, 500);
      s.setParam(P.REV_SHIMMER, 0);
      const [L2, R2] = runBlocks(s, z, z);
      expectClean(expect, L2, R2);
      expect(rms(L2, sr * 7, sr * 8)).toBeLessThan(1e-4);
    });
  }

  it('delay sincronizzato: 1/4 a 120 BPM = 500 ms', () => {
    const sr = 48000;
    const q = DELAY_DIVISIONS.findIndex((d) => d.name === '1/4');
    const s = make(sr, { DLY_SYNC: 1, DLY_DIV: q, DLY_FEEDBACK: 0, DLY_MIX: 1 });
    s.setTempo(120);
    s.sTime.reset(s._delaySamples());
    s.sDlyMix.reset(1);
    const [L] = runBlocks(s, impulse(sr), impulse(sr));
    expect(L[sr / 2]).toBeGreaterThan(0.9);
  });

  it('ping-pong: la prima eco a sinistra, la seconda a destra', () => {
    const sr = 48000;
    const s = make(sr, { DLY_TIME: 100, DLY_FEEDBACK: 0.8, DLY_MIX: 1, DLY_PINGPONG: 1 });
    s.sDlyMix.reset(1);
    const x = impulse(sr / 2);
    const [L, R] = runBlocks(s, x, x);
    const d = 4800;
    expect(Math.abs(L[d])).toBeGreaterThan(0.5);
    expect(Math.abs(R[d])).toBeLessThan(1e-3);
    expect(Math.abs(R[2 * d])).toBeGreaterThan(0.3);
    expect(Math.abs(L[2 * d])).toBeLessThan(1e-3);
  });

  it('feedback 100 %: le ripetizioni non crescono', () => {
    const sr = 48000;
    const s = make(sr, { DLY_TIME: 20, DLY_FEEDBACK: 1, DLY_MIX: 1 });
    s.sDlyMix.reset(1);
    const x = noise(sr * 6, 4, 0.9);
    const [L] = runBlocks(s, x, x);
    expect(stats(L).peak).toBeLessThan(2.2);
  });

  it('riverbero: RT60 di 1 s → circa −60 dB dopo 1 s', () => {
    const sr = 48000;
    const s = make(sr, { REV_DECAY: 1000, REV_DAMP: 0, REV_MOD: 0, REV_MIX: 1 });
    s.sRevMix.reset(1);
    const x = noise(sr / 10, 5, 0.5);
    const n = sr * 2;
    const inL = new Float32Array(n);
    inL.set(x);
    const [L] = runBlocks(s, inL, inL);
    const a = rms(L, sr * 0.2, sr * 0.3);
    const b = rms(L, sr * 1.2, sr * 1.3);
    const drop = 20 * Math.log10(b / a);
    expect(drop).toBeLessThan(-50);
    expect(drop).toBeGreaterThan(-70);
  });

  it('riverbero in freeze mantiene la coda', () => {
    const sr = 48000;
    const s = make(sr, { REV_DECAY: 500, REV_DAMP: 0.5, REV_MIX: 1 });
    s.sRevMix.reset(1);
    const x = noise(sr / 2, 6, 0.5);
    runBlocks(s, x, x);
    s.setParam(P.FREEZE, 1);
    const z = new Float32Array(sr * 3);
    const [L] = runBlocks(s, z, z);
    const a = rms(L, sr * 0.5, sr), b = rms(L, sr * 2.5, sr * 3);
    expect(a).toBeGreaterThan(0.01);
    expect(b / a).toBeGreaterThan(0.5);
  });

  it('riaprendo il MIX dopo una pausa non riappare la coda vecchia', () => {
    const sr = 48000;
    const s = make(sr, { DLY_TIME: 500, DLY_FEEDBACK: 0.9, DLY_MIX: 1, REV_MIX: 1, REV_DECAY: 10000 });
    s.sDlyMix.reset(1); s.sRevMix.reset(1);
    const x = noise(sr, 7, 0.5);
    runBlocks(s, x, x);
    s.setParam(P.DLY_MIX, 0); s.setParam(P.REV_MIX, 0);
    const z = new Float32Array(sr * 2);
    runBlocks(s, z, z); // abbastanza per svuotare a pezzi
    s.setParam(P.DLY_MIX, 1); s.setParam(P.REV_MIX, 1);
    const [L] = runBlocks(s, z.subarray(0, sr), z.subarray(0, sr));
    expect(stats(L).peak).toBe(0);
  });
});

describe('PitchShifter', () => {
  it('+12 st raddoppia la frequenza', () => {
    const sr = 48000;
    const p = new PitchShifter();
    p.prepare(sr);
    p.setRatio(2);
    const x = sine(sr, 300, sr, 0.5);
    const y = new Float32Array(sr);
    for (let i = 0; i < sr; i++) y[i] = p.next(x[i]);
    const c = upCrossings(y, sr / 2, sr);
    expect(c).toBeGreaterThan(280);
    expect(c).toBeLessThan(320);
  });
});
