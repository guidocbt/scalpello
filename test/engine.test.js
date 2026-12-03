import { describe, it, expect } from 'vitest';
import { Engine } from '../src/dsp/engine.js';
import { TAPE_CMD } from '../src/dsp/tapeLooper.js';
import { LIMITER_CEILING, Limiter } from '../src/dsp/limiter.js';
import { PARAMS, NUM_TRACKS, ROUTE_TRACK, ROUTE_MODULE, ROUTE_ID } from '../src/params.js';
import { noise, runBlocks, stats, expectClean } from './helpers.js';

function makeEngine(sr) {
  const e = new Engine(NUM_TRACKS, 2);
  for (const p of PARAMS) e.setSmoothingMs(p.track, p.module, p.mp, p.smoothMs);
  e.prepare(sr, 128);
  for (const p of PARAMS) e.setParam(ROUTE_TRACK[p.index], ROUTE_MODULE[p.index], ROUTE_ID[p.index], p.def);
  return e;
}

describe('Limiter', () => {
  it('non supera mai il ceiling, anche con +24 dB', () => {
    const l = new Limiter();
    l.prepare(48000, 128);
    const x = noise(48000, 2, 16);
    const [y, z] = runBlocks(l, x, x);
    expect(stats(y).peak).toBeLessThanOrEqual(LIMITER_CEILING);
    expect(stats(z).peak).toBeLessThanOrEqual(LIMITER_CEILING);
  });

  it('lascia passare intatto un segnale sotto soglia', () => {
    const l = new Limiter();
    l.prepare(48000, 128);
    const x = noise(4800, 3, 0.5);
    const [y] = runBlocks(l, x, x);
    for (let i = 0; i < x.length; i++) expect(y[i]).toBe(x[i]);
  });
});

describe('Engine', () => {
  for (const sr of [44100, 48000]) {
    it(`@ ${sr} Hz: parametri casuali dal registro → uscita pulita entro il ceiling`, () => {
      const e = makeEngine(sr);
      const x = noise(sr * 4, 13, 0.9);
      let seed = 7;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      e.command(0, TAPE_CMD.REC);
      const [y, z] = runBlocks(e, x, x, 128, (b) => {
        if (b === 200) e.command(0, TAPE_CMD.REC);
        if (b > 200 && b % 9 === 0) {
          const p = PARAMS[Math.floor(rnd() * PARAMS.length)];
          if (p.key === 'master.level' || p.key === 'track.level') return;
          e.setParam(p.track, p.module, p.mp, p.min + rnd() * (p.max - p.min));
        }
      });
      expectClean(expect, y, z);
      expect(stats(y).peak).toBeLessThanOrEqual(LIMITER_CEILING);
      expect(stats(y).peak).toBeGreaterThan(0.01);
    });
  }
});
