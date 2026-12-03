import { describe, it, expect } from 'vitest';
import { SampleBuffer } from '../src/dsp/sampleBuffer.js';
import { Sampler, SAMPLER_PARAM, SAMPLER_MODE, NUM_VOICES, ROOT_NOTE, SLICE_BASE_NOTE } from '../src/dsp/sampler.js';
import { sine, noise, stats, expectClean, rms } from './helpers.js';

function makeSampler(sr, content, mode = SAMPLER_MODE.POLY) {
  const sb = new SampleBuffer(4);
  sb.prepare(sr);
  sb.L.set(content);
  sb.R.set(content);
  sb.length = content.length;
  sb.contentId++;
  const s = new Sampler(sb);
  s.prepare(sr, 128);
  s.setMode(mode);
  return s;
}

function render(s, n, onBlock) {
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let off = 0, b = 0; off < n; off += 128, b++) {
    const m = Math.min(128, n - off);
    if (onBlock) onBlock(b, off);
    s.processAdd(L.subarray(off, off + m), R.subarray(off, off + m), m);
  }
  return [L, R];
}

function upCrossings(buf, from, to) {
  let c = 0;
  for (let i = from + 1; i < to; i++) if (buf[i - 1] <= 0 && buf[i] > 0) c++;
  return c;
}

describe('Sampler / Poly', () => {
  for (const sr of [44100, 48000]) {
    it(`@ ${sr}: nota +12 suona un'ottava sopra, −12 un'ottava sotto`, () => {
      for (const [note, ratio] of [[ROOT_NOTE + 12, 2], [ROOT_NOTE - 12, 0.5], [ROOT_NOTE, 1]]) {
        const s = makeSampler(sr, sine(sr * 2, 200, sr, 0.5));
        s.noteOn(note, 127);
        const [y] = render(s, sr / 2);
        const zc = upCrossings(y, sr / 10, sr / 10 + sr / 4);
        expect(Math.abs(zc - 200 * ratio / 4)).toBeLessThanOrEqual(2);
      }
    });

    it(`@ ${sr}: ADSR — attacco, sostegno e rilascio fino al silenzio`, () => {
      const s = makeSampler(sr, new Float32Array(sr * 3).fill(0.5));
      s.setParam(SAMPLER_PARAM.POLY_ATTACK, 100);
      s.setParam(SAMPLER_PARAM.POLY_DECAY, 100);
      s.setParam(SAMPLER_PARAM.POLY_SUSTAIN, 0.5);
      s.setParam(SAMPLER_PARAM.POLY_RELEASE, 100);
      s.noteOn(ROOT_NOTE, 127);
      const [y] = render(s, sr, (b, off) => { if (off >= sr / 2 && off < sr / 2 + 128) s.noteOff(ROOT_NOTE); });
      expect(y[Math.round(sr * 0.05)]).toBeCloseTo(0.25, 1); // metà attacco
      expect(y[Math.round(sr * 0.4)]).toBeCloseTo(0.25, 2); // sostegno 0.5 × 0.5
      expect(y[sr - 1]).toBe(0); // rilasciata e spenta
      expect(s.voices.every((v) => v.stage === 0)).toBe(true);
    });

    it(`@ ${sr}: note on e off nello stesso blocco suonano comunque (attacco + rilascio)`, () => {
      const s = makeSampler(sr, new Float32Array(sr).fill(0.5));
      s.setParam(SAMPLER_PARAM.POLY_ATTACK, 5);
      s.setParam(SAMPLER_PARAM.POLY_RELEASE, 100);
      s.noteOn(ROOT_NOTE, 127);
      s.noteOff(ROOT_NOTE);
      const [y] = render(s, sr / 2);
      expect(rms(y, 0, Math.round(sr * 0.05))).toBeGreaterThan(0.1);
      expect(y[sr / 2 - 1]).toBe(0);
    });

    it(`@ ${sr}: 8 voci, la nona ruba la più vecchia`, () => {
      const s = makeSampler(sr, noise(sr * 2, 3, 0.3));
      for (let k = 0; k < NUM_VOICES + 1; k++) s.noteOn(48 + k, 100);
      const active = s.voices.filter((v) => v.stage !== 0);
      expect(active.length).toBe(NUM_VOICES);
      expect(active.some((v) => v.note === 48)).toBe(false);
      const [y, z] = render(s, sr);
      expectClean(expect, y, z);
    });

    it(`@ ${sr}: glide porta l'altezza gradualmente sulla nuova nota`, () => {
      const s = makeSampler(sr, sine(sr * 3, 200, sr, 0.5));
      s.setParam(SAMPLER_PARAM.POLY_GLIDE, 200);
      s.noteOn(ROOT_NOTE, 127);
      s.noteOff(ROOT_NOTE);
      s.noteOn(ROOT_NOTE + 12, 127);
      const v = s.voices.find((x) => x.note === ROOT_NOTE + 12);
      expect(v.pitch).toBe(0);
      render(s, Math.round(sr * 0.2));
      expect(v.pitch).toBeGreaterThan(6);
      expect(v.pitch).toBeLessThan(12);
      render(s, sr);
      expect(v.pitch).toBeCloseTo(12, 1); // costante di tempo: dopo 6τ manca lo 0,25%
    });

    it(`@ ${sr}: END prima di START legge al contrario`, () => {
      const ramp = new Float32Array(sr);
      for (let i = 0; i < sr; i++) ramp[i] = i / sr;
      const s = makeSampler(sr, ramp);
      s.setParam(SAMPLER_PARAM.POLY_START, 0.8);
      s.setParam(SAMPLER_PARAM.POLY_END, 0.2);
      s.setParam(SAMPLER_PARAM.POLY_ATTACK, 1);
      s.noteOn(ROOT_NOTE, 127);
      const [y] = render(s, sr / 4);
      expect(y[1000]).toBeGreaterThan(y[5000]);
      expect(y[1000]).toBeLessThanOrEqual(0.8);
    });

    it(`@ ${sr}: fine della regione senza click (dissolvenza)`, () => {
      const s = makeSampler(sr, new Float32Array(sr / 10).fill(0.8));
      s.noteOn(ROOT_NOTE, 127);
      const [y] = render(s, sr / 5);
      let maxStep = 0;
      for (let i = 200; i < y.length; i++) maxStep = Math.max(maxStep, Math.abs(y[i] - y[i - 1]));
      expect(maxStep).toBeLessThan(0.02);
    });
  }
});

describe('Sampler / Slice', () => {
  it('fette uguali: 16 confini equidistanti, la nota 36+k suona la fetta k', () => {
    const sr = 48000;
    const content = new Float32Array(sr);
    for (let i = 0; i < sr; i++) content[i] = Math.floor(i / (sr / 16)) / 16 + 0.01; // gradini
    const s = makeSampler(sr, content, SAMPLER_MODE.SLICE);
    s.setParam(SAMPLER_PARAM.SLICE_COUNT, 16);
    render(s, 128);
    expect(s.numSlices).toBe(16);
    expect(s.boundaries[4]).toBe(sr / 4);
    s.noteOn(SLICE_BASE_NOTE + 5, 127);
    const [y] = render(s, 1000);
    expect(y[500]).toBeCloseTo(5 / 16 + 0.01, 3);
  });

  it('nota oltre l\'ultima fetta viene ignorata', () => {
    const s = makeSampler(48000, noise(48000, 1, 0.3), SAMPLER_MODE.SLICE);
    s.setParam(SAMPLER_PARAM.SLICE_COUNT, 4);
    render(s, 128);
    s.noteOn(SLICE_BASE_NOTE + 10, 127);
    expect(s.voices.every((v) => v.stage === 0)).toBe(true);
  });

  it('transienti: trova i colpi in un segnale a impulsi', () => {
    const sr = 48000;
    const content = new Float32Array(sr * 2);
    const hits = [0.25, 0.6, 1.1, 1.5];
    for (const h of hits) {
      const p = Math.round(h * sr);
      for (let i = 0; i < 4000; i++) content[p + i] = 0.8 * Math.exp(-i / 800) * Math.sin(i * 0.3);
    }
    const s = makeSampler(sr, content, SAMPLER_MODE.SLICE);
    s.setParam(SAMPLER_PARAM.SLICE_DETECT, 1);
    s.setParam(SAMPLER_PARAM.SLICE_COUNT, 8);
    render(s, 128 * 10); // l'analisi procede a pezzi
    expect(s.numSlices).toBe(hits.length + 1);
    for (let k = 0; k < hits.length; k++) {
      expect(Math.abs(s.boundaries[k + 1] - hits[k] * sr)).toBeLessThan(1024);
    }
  });

  it('transienti: colpi a metà frame sopra un tono di fondo (regressione)', () => {
    const sr = 44100;
    const content = new Float32Array(sr * 2);
    const hits = [0.2, 0.7, 1.1, 1.6]; // 1.1 e 1.6 cadono a metà di un frame
    for (let i = 0; i < content.length; i++) {
      let x = 0.2 * Math.sin(2 * Math.PI * 220 * i / sr);
      for (const h of hits) {
        const k = i - Math.floor(h * sr);
        if (k >= 0 && k < 6000) x += 0.7 * Math.exp(-k / 900) * Math.sin(k * 0.35);
      }
      content[i] = x;
    }
    const s = makeSampler(sr, content, SAMPLER_MODE.SLICE);
    s.setParam(SAMPLER_PARAM.SLICE_DETECT, 1);
    s.setParam(SAMPLER_PARAM.SLICE_COUNT, 16);
    render(s, 128 * 10);
    expect(s.numSlices).toBe(hits.length + 1);
    for (let k = 0; k < hits.length; k++) {
      expect(Math.abs(s.boundaries[k + 1] - hits[k] * sr)).toBeLessThan(512);
    }
  });

  it('one-shot ignora il rilascio del pad, gate lo rispetta', () => {
    const sr = 48000;
    for (const [oneShot, expectSound] of [[1, true], [0, false]]) {
      const s = makeSampler(sr, new Float32Array(sr).fill(0.5), SAMPLER_MODE.SLICE);
      s.setParam(SAMPLER_PARAM.SLICE_COUNT, 4);
      s.setParam(SAMPLER_PARAM.SLICE_ONESHOT, oneShot);
      s.setParam(SAMPLER_PARAM.SLICE_RELEASE, 5);
      render(s, 128);
      s.noteOn(SLICE_BASE_NOTE, 127);
      s.noteOff(SLICE_BASE_NOTE);
      const [y] = render(s, sr / 8);
      expect(rms(y, sr / 16, sr / 8) > 0.1).toBe(expectSound);
    }
  });

  it('stress: note e parametri casuali → niente NaN né denormali', () => {
    const sr = 44100;
    const s = makeSampler(sr, noise(sr * 2, 4, 0.9), SAMPLER_MODE.SLICE);
    let seed = 3;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const [y, z] = render(s, sr * 4, (b) => {
      if (b % 50 === 0) s.setMode(rnd() > 0.5 ? SAMPLER_MODE.POLY : SAMPLER_MODE.SLICE);
      if (b % 7 === 0) s.noteOn(30 + Math.floor(rnd() * 60), Math.floor(rnd() * 127));
      if (b % 5 === 0) s.noteOff(30 + Math.floor(rnd() * 60));
      if (b % 13 === 0) {
        for (const id of Object.values(SAMPLER_PARAM)) {
          if (id === SAMPLER_PARAM.SLICE_COUNT) s.setParam(id, 4 + Math.floor(rnd() * 60));
          else if (id === SAMPLER_PARAM.POLY_TUNE || id === SAMPLER_PARAM.SLICE_TUNE) s.setParam(id, rnd() * 48 - 24);
          else if (id <= SAMPLER_PARAM.POLY_END || id === SAMPLER_PARAM.POLY_SUSTAIN || id === SAMPLER_PARAM.SLICE_SENS) s.setParam(id, rnd());
          else s.setParam(id, 1 + rnd() * 500);
        }
      }
    });
    expectClean(expect, y, z);
    expect(stats(y).peak).toBeLessThan(NUM_VOICES);
  });
});
