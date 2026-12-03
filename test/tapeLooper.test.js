import { describe, it, expect } from 'vitest';
import { TapeLooper, TAPE_PARAM, TAPE_STATE, TAPE_CMD } from '../src/dsp/tapeLooper.js';
import { sine, noise, runBlocks, stats, expectClean } from './helpers.js';

function makeTape(sr, maxSeconds = 4) {
  const t = new TapeLooper(maxSeconds);
  for (const id of Object.values(TAPE_PARAM)) t.setSmoothingMs(id, 0);
  t.prepare(sr, 128);
  t.setParam(TAPE_PARAM.FEEDBACK, 1);
  return t;
}

// Registra `x` (fino a fine buffer) e chiude il loop.
function record(tape, x) {
  tape.command(TAPE_CMD.REC);
  runBlocks(tape, x, x);
  tape.command(TAPE_CMD.REC);
}

function zeroCrossingsUp(buf, from, to) {
  let c = 0;
  for (let i = from + 1; i < to; i++) if (buf[i - 1] <= 0 && buf[i] > 0) c++;
  return c;
}

describe('TapeLooper', () => {
  for (const sr of [44100, 48000]) {
    describe(`@ ${sr} Hz`, () => {
      it('macchina a stati: vuoto → rec → play → overdub → play → stop → clear', () => {
        const t = makeTape(sr);
        expect(t.state).toBe(TAPE_STATE.EMPTY);
        t.command(TAPE_CMD.REC); expect(t.state).toBe(TAPE_STATE.RECORDING);
        runBlocks(t, sine(sr / 2, 220, sr), sine(sr / 2, 220, sr));
        t.command(TAPE_CMD.REC); expect(t.state).toBe(TAPE_STATE.PLAYING);
        expect(t.recLen).toBe(sr / 2);
        t.command(TAPE_CMD.REC); expect(t.state).toBe(TAPE_STATE.OVERDUB);
        t.command(TAPE_CMD.REC); expect(t.state).toBe(TAPE_STATE.PLAYING);
        t.command(TAPE_CMD.STOP); expect(t.state).toBe(TAPE_STATE.STOPPED);
        t.command(TAPE_CMD.PLAY); expect(t.state).toBe(TAPE_STATE.PLAYING);
        t.command(TAPE_CMD.CLEAR); expect(t.state).toBe(TAPE_STATE.EMPTY);
        expect(t.recLen).toBe(0);
      });

      it('riproduce a velocità 1 ciò che ha registrato', () => {
        const t = makeTape(sr);
        t.setParam(TAPE_PARAM.XFADE, 1);
        const x = sine(sr, 440, sr, 0.5);
        record(t, x);
        const silence = new Float32Array(sr / 4);
        const [y] = runBlocks(t, silence, silence);
        const xf = t.xfade;
        // Dopo la dissolvenza di avvio (5 ms) l'uscita coincide con il nastro a partire da start+xf.
        for (let i = 6000; i < 8000; i++) expect(y[i]).toBeCloseTo(x[xf + i], 4);
      });

      it('+1 ottava raddoppia la frequenza, -1 la dimezza', () => {
        for (const [oct, ratio] of [[1, 2], [-1, 0.5]]) {
          const t = makeTape(sr);
          record(t, sine(sr, 300, sr, 0.5));
          t.setParam(TAPE_PARAM.SPEED, oct);
          const silence = new Float32Array(sr / 2);
          const [y] = runBlocks(t, silence, silence);
          const zc = zeroCrossingsUp(y, sr / 10, sr / 10 + sr / 4);
          expect(zc).toBeGreaterThan(300 * ratio / 4 - 3);
          expect(zc).toBeLessThan(300 * ratio / 4 + 3);
        }
      });

      it('reverse: rampa letta al contrario', () => {
        const t = makeTape(sr);
        const ramp = new Float32Array(sr / 2);
        for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length;
        record(t, ramp);
        t.setParam(TAPE_PARAM.REVERSE, 1);
        const silence = new Float32Array(sr / 8);
        const [y] = runBlocks(t, silence, silence);
        let decreasing = 0;
        for (let i = 2000; i < 4000; i++) if (y[i] < y[i - 1]) decreasing++;
        expect(decreasing).toBeGreaterThan(1990);
      });

      it('start e lunghezza delimitano il loop', () => {
        const t = makeTape(sr);
        const ramp = new Float32Array(sr);
        for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length;
        record(t, ramp);
        t.setParam(TAPE_PARAM.START, 0.5);
        t.setParam(TAPE_PARAM.LENGTH, 0.5);
        expect(t.loopStart).toBe(sr / 2);
        expect(t.loopLen).toBe(sr / 4);
        const silence = new Float32Array(sr);
        const [y] = runBlocks(t, silence, silence);
        // Fuori dalla zona di crossfade i valori restano nella regione [0.5, 0.75).
        // (Nel crossfade a potenza costante materiale correlato può salire fino a +3 dB.)
        const fadeFraction = t.xfade / t.period;
        let outside = 0;
        for (let i = 1000; i < y.length; i++) if (y[i] < 0.499 || y[i] > 0.751) outside++;
        expect(outside / (y.length - 1000)).toBeLessThanOrEqual(fadeFraction + 0.001);
        expect(stats(y).peak).toBeLessThan(0.75 * Math.SQRT2);
      });

      it('crossfade: il punto di loop non crea salti', () => {
        const t = makeTape(sr);
        t.setParam(TAPE_PARAM.XFADE, 20);
        // Sinusoide con periodo non intero rispetto alla lunghezza → discontinuità senza crossfade.
        record(t, sine(Math.round(sr * 0.3), 333.3, sr, 0.8));
        const silence = new Float32Array(sr * 2);
        const [y] = runBlocks(t, silence, silence);
        let maxStep = 0;
        for (let i = 1000; i < y.length; i++) maxStep = Math.max(maxStep, Math.abs(y[i] - y[i - 1]));
        const sineStep = 0.8 * 2 * Math.PI * 333.3 / sr;
        expect(maxStep).toBeLessThan(sineStep * 1.5);
      });

      it('overdub con feedback 0.5 dimezza il nastro a ogni passaggio senza ingresso', () => {
        const t = makeTape(sr);
        t.setParam(TAPE_PARAM.XFADE, 1);
        record(t, new Float32Array(sr / 4).fill(0.8));
        t.setParam(TAPE_PARAM.FEEDBACK, 0.5);
        t.command(TAPE_CMD.REC); // overdub
        const silence = new Float32Array(t.period);
        runBlocks(t, silence, silence);
        t.command(TAPE_CMD.REC); // torna a play
        const mid = t.loopStart + Math.floor(t.loopLen / 2);
        expect(t.bufL[mid]).toBeCloseTo(0.4, 5);
      });

      it('quantizzazione: la lunghezza è arrotondata alla battuta e la coda è silenzio', () => {
        const t = makeTape(sr, 10);
        t.setParam(TAPE_PARAM.QUANTIZE, 1);
        t.setTempo(120); // battuta = 2 s
        t.command(TAPE_CMD.REC);
        const x = noise(Math.round(sr * 1.7), 5, 0.5);
        runBlocks(t, x, x);
        t.command(TAPE_CMD.REC);
        expect(t.recLen).toBe(2 * sr);
        expect(t.bufL[Math.round(sr * 1.9)]).toBe(0);
      });

      it('a buffer pieno chiude il loop da solo', () => {
        const t = makeTape(sr, 1);
        t.command(TAPE_CMD.REC);
        const x = noise(sr * 2, 9, 0.3);
        runBlocks(t, x, x);
        expect(t.state).toBe(TAPE_STATE.PLAYING);
        expect(t.recLen).toBeLessThanOrEqual(t.capacity);
      });

      it('stress: comandi e parametri casuali → niente NaN né denormali, livelli limitati', () => {
        const t = makeTape(sr, 2);
        for (const id of Object.values(TAPE_PARAM)) t.setSmoothingMs(id, 20);
        const x = noise(sr * 6, 11, 0.9);
        let seed = 42;
        const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
        const [y, z] = runBlocks(t, x, x, 128, (b) => {
          if (b % 37 === 0) t.command(Math.floor(rnd() * 4));
          if (b % 11 === 0) {
            t.setParam(TAPE_PARAM.SPEED, rnd() * 4 - 2);
            t.setParam(TAPE_PARAM.START, rnd());
            t.setParam(TAPE_PARAM.LENGTH, rnd());
            t.setParam(TAPE_PARAM.XFADE, 1 + rnd() * 249);
            t.setParam(TAPE_PARAM.REVERSE, rnd() > 0.5 ? 1 : 0);
            t.setParam(TAPE_PARAM.FEEDBACK, rnd());
            t.setParam(TAPE_PARAM.MONITOR, rnd());
          }
        });
        expectClean(expect, y, z);
        expect(stats(y).peak).toBeLessThan(10);
      });
    });
  }
});
