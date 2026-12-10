import { describe, it, expect } from 'vitest';
import { Clock, CLOCK_SOURCE, CLOCK_PPQN } from '../src/dsp/clock.js';
import { Engine } from '../src/dsp/engine.js';
import { modTargetTable } from '../src/params.js';

const SR = 48000;
const N = 128;

// Simula un clock esterno a `bpm` per `beats` quarti, avanzando a blocchi di N campioni.
function runExternal(c, bpm, beats, engineBpm = bpm, jitterBlocks = 0) {
  const samplesPerTick = (60 / bpm) * SR / CLOCK_PPQN;
  let nextTick = 0;
  let s = 0;
  const end = beats * (60 / bpm) * SR;
  let k = 0;
  while (s < end) {
    // i tick vengono consegnati all'inizio del blocco in cui cadono (come i messaggi del worklet)
    while (nextTick < s + N) {
      const j = jitterBlocks ? ((k * 7919) % 3) - 1 : 0; // ±1 blocco di ritardo/anticipo deterministico
      if (j <= 0) c.tick();
      else c.tick();
      nextTick += samplesPerTick;
      k++;
    }
    c.advance(N, SR, engineBpm);
    s += N;
  }
  return k;
}

describe('Clock', () => {
  it('interno: avanza esattamente con il BPM', () => {
    const c = new Clock();
    for (let i = 0; i < SR / N * 2; i++) c.advance(N, SR, 120);
    expect(c.beatPos).toBeCloseTo(4, 2);
  });

  it('esterno: segue i tick con un BPM stimato sbagliato del 3%', () => {
    const c = new Clock();
    c.setSource(CLOCK_SOURCE.EXTERNAL);
    c.start();
    const ticks = runExternal(c, 128, 32, 124);
    // dopo 32 quarti la posizione è entro un tick da quella dettata dal clock esterno
    expect(Math.abs(c.beatPos - (ticks - 1) / CLOCK_PPQN)).toBeLessThan(1 / CLOCK_PPQN + 1e-9);
  });

  it('esterno: senza tick si ferma entro un tick', () => {
    const c = new Clock();
    c.setSource(CLOCK_SOURCE.EXTERNAL);
    c.start();
    runExternal(c, 120, 2);
    const p = c.beatPos;
    for (let i = 0; i < 400; i++) c.advance(N, SR, 120); // ~1 s senza tick
    expect(c.beatPos - p).toBeLessThanOrEqual(1 / CLOCK_PPQN + 1e-9);
  });

  it('Start riporta a zero, Stop ferma, Continue riparte', () => {
    const c = new Clock();
    c.setSource(CLOCK_SOURCE.EXTERNAL);
    runExternal(c, 120, 3);
    expect(c.beatPos).toBeGreaterThan(2);
    const r = c.resetCount;
    c.start();
    expect(c.beatPos).toBe(0);
    expect(c.resetCount).toBe(r + 1);
    c.advance(N, SR, 120);
    expect(c.beatPos).toBe(0); // fermo fino al primo tick
    runExternal(c, 120, 1);
    const p = c.beatPos;
    c.stop();
    for (let i = 0; i < 10; i++) { c.tick(); c.advance(N, SR, 120); }
    expect(c.beatPos).toBe(p);
    c.continue();
    for (let i = 0; i < 10; i++) { c.tick(); c.advance(N, SR, 120); }
    expect(c.beatPos).toBeGreaterThan(p);
  });

  it('passando a esterno non salta: il primo tick si aggancia alla posizione attuale', () => {
    const c = new Clock();
    for (let i = 0; i < 1000; i++) c.advance(N, SR, 120);
    const p = c.beatPos;
    c.setSource(CLOCK_SOURCE.EXTERNAL);
    c.tick();
    expect(Math.abs(c.beatPos - p)).toBeLessThan(1 / CLOCK_PPQN);
  });

  it('Song Position: posizione in sedicesimi', () => {
    const c = new Clock();
    c.setSource(CLOCK_SOURCE.EXTERNAL);
    c.songPosition(32); // 8 quarti
    expect(c.beatPos).toBe(8);
    c.tick();
    expect(c.beatPos).toBeCloseTo(8, 9);
    c.tick();
    expect(c.beatPos).toBeGreaterThan(8);
  });

  it('valori sempre finiti', () => {
    const c = new Clock();
    c.setSource(CLOCK_SOURCE.EXTERNAL);
    for (let i = 0; i < 5000; i++) {
      if (i % 3 === 0) c.tick();
      if (i % 997 === 0) c.start();
      c.advance(N, SR, 40 + (i % 200));
      expect(Number.isFinite(c.beatPos)).toBe(true);
    }
  });
});

describe('Engine + clock', () => {
  it('Start del clock esterno riallinea i modulatori sincronizzati', () => {
    const e = new Engine(1, 1, modTargetTable());
    e.prepare(SR, N);
    const mod = e.tracks[0].mods.mods[0];
    mod.trigBeat = 50; // es. un retrigger avvenuto molto avanti
    e.clock.setSource(CLOCK_SOURCE.EXTERNAL);
    e.clock.start();
    const z = new Float32Array(N), oL = new Float32Array(N), oR = new Float32Array(N);
    e.process(z, z, oL, oR, N);
    expect(mod.trigBeat).toBe(0);
  });
});
