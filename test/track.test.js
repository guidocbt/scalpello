import { describe, it, expect } from 'vitest';
import { Engine } from '../src/dsp/engine.js';
import { MODULE } from '../src/dsp/ids.js';
import { TRACK_PARAM, SOURCE_MODE, SOURCE_INPUT } from '../src/dsp/track.js';
import { TAPE_CMD, TAPE_STATE } from '../src/dsp/tapeLooper.js';
import { ROOT_NOTE } from '../src/dsp/sampler.js';
import { sine, rms, expectClean } from './helpers.js';

const SR = 48000;

function engine() {
  const e = new Engine(4, 2);
  e.prepare(SR, 128);
  return e;
}

function run(e, inL, inR, n) {
  const oL = new Float32Array(n), oR = new Float32Array(n);
  for (let off = 0; off < n; off += 128) {
    const m = Math.min(128, n - off);
    e.process(inL.subarray(off, off + m), inR.subarray(off, off + m), oL.subarray(off, off + m), oR.subarray(off, off + m), m);
  }
  return [oL, oR];
}

function loadTone(e, t, len = SR) {
  const x = sine(len, 300, SR, 0.3);
  e.loadSample(t, x, x, len);
  const z = new Float32Array(len);
  run(e, z, z, len); // la copia avviene a pezzi
}

describe('Caricamento di un campione', () => {
  it('copia a pezzi, poi la traccia è ferma e pronta', () => {
    const e = engine();
    const tr = e.tracks[0];
    const x = sine(SR, 300, SR, 0.3);
    e.loadSample(0, x, x, SR);
    expect(tr.tape.state).toBe(TAPE_STATE.LOADING);
    const z = new Float32Array(128);
    run(e, z, z, 128);
    expect(tr.tape.loadProgress).toBeGreaterThan(0);
    expect(tr.tape.loadProgress).toBeLessThan(1);
    run(e, new Float32Array(SR), new Float32Array(SR), SR);
    expect(tr.tape.state).toBe(TAPE_STATE.STOPPED);
    expect(tr.sample.length).toBe(SR);
    expect(tr.sample.L[1234]).toBe(x[1234]);
    e.command(0, TAPE_CMD.PLAY);
    const [y] = run(e, new Float32Array(SR / 4), new Float32Array(SR / 4), SR / 4);
    expect(rms(y, SR / 8)).toBeGreaterThan(0.15);
  });

  it('un file più lungo del buffer viene troncato', () => {
    const e = engine();
    const x = new Float32Array(SR * 3).fill(0.1);
    e.loadSample(1, x, x, x.length);
    run(e, new Float32Array(SR * 3), new Float32Array(SR * 3), SR * 3);
    expect(e.tracks[1].sample.length).toBe(e.tracks[1].sample.maxLength);
  });
});

describe('Mixer', () => {
  it('mute e solo', () => {
    const e = engine();
    loadTone(e, 0); loadTone(e, 1);
    e.command(0, TAPE_CMD.PLAY); e.command(1, TAPE_CMD.PLAY);
    const z = new Float32Array(SR / 2);
    let [y] = run(e, z, z, SR / 2);
    const both = rms(y, SR / 4);
    e.setParam(1, MODULE.TRACK, TRACK_PARAM.MUTE, 1);
    [y] = run(e, z, z, SR / 2);
    const one = rms(y, SR / 4);
    expect(one).toBeLessThan(both * 0.7);
    expect(one).toBeGreaterThan(0.1);
    e.setParam(1, MODULE.TRACK, TRACK_PARAM.MUTE, 0);
    e.setParam(2, MODULE.TRACK, TRACK_PARAM.SOLO, 1); // traccia 3 vuota in solo → silenzio
    [y] = run(e, z, z, SR / 2);
    expect(rms(y, SR / 4)).toBeLessThan(1e-4);
  });

  it('pan tutto a sinistra spegne il destro, il centro lascia entrambi a guadagno pieno', () => {
    const e = engine();
    loadTone(e, 0);
    e.command(0, TAPE_CMD.PLAY);
    const z = new Float32Array(SR / 2);
    let [l, r] = run(e, z, z, SR / 2);
    expect(rms(l, SR / 4)).toBeCloseTo(rms(r, SR / 4), 4);
    const center = rms(l, SR / 4);
    e.setParam(0, MODULE.TRACK, TRACK_PARAM.PAN, -1);
    [l, r] = run(e, z, z, SR / 2);
    expect(rms(r, SR / 4)).toBeLessThan(1e-4);
    expect(Math.abs(rms(l, SR / 4) - center) / center).toBeLessThan(0.03);
  });
});

describe('Modalità sorgente e ricampionamento', () => {
  it('in modalità Poly il nastro non suona, le note sì', () => {
    const e = engine();
    loadTone(e, 0);
    e.setParam(0, MODULE.TRACK, TRACK_PARAM.MODE, SOURCE_MODE.POLY);
    e.command(0, TAPE_CMD.PLAY);
    const z = new Float32Array(SR / 4);
    let [y] = run(e, z, z, SR / 4);
    expect(rms(y)).toBeLessThan(1e-6);
    e.noteOn(0, ROOT_NOTE, 127);
    [y] = run(e, z, z, SR / 4);
    expect(rms(y, SR / 8)).toBeGreaterThan(0.1);
  });

  it('la traccia 2 registra il master (traccia 1) invece dell\'ingresso', () => {
    const e = engine();
    loadTone(e, 0);
    e.command(0, TAPE_CMD.PLAY);
    e.setParam(1, MODULE.TRACK, TRACK_PARAM.INPUT, SOURCE_INPUT.MASTER);
    e.setParam(1, MODULE.TRACK, TRACK_PARAM.MUTE, 1);
    const z = new Float32Array(SR / 2);
    run(e, z, z, SR / 4);
    e.command(1, TAPE_CMD.REC);
    run(e, z, z, SR / 2);
    e.command(1, TAPE_CMD.REC);
    const sb = e.tracks[1].sample;
    expect(sb.length).toBe(SR / 2);
    expect(rms(sb.L.subarray(0, sb.length))).toBeGreaterThan(0.15);
  });

  it('stress a 4 tracce: tutto pulito', () => {
    const e = engine();
    for (let t = 0; t < 4; t++) loadTone(e, t, SR / 2);
    e.setParam(1, MODULE.TRACK, TRACK_PARAM.MODE, SOURCE_MODE.POLY);
    e.setParam(2, MODULE.TRACK, TRACK_PARAM.MODE, SOURCE_MODE.SLICE);
    e.setParam(3, MODULE.TRACK, TRACK_PARAM.INPUT, SOURCE_INPUT.MASTER);
    e.command(0, TAPE_CMD.PLAY);
    e.command(3, TAPE_CMD.CLEAR);
    e.command(3, TAPE_CMD.REC);
    for (let k = 0; k < 8; k++) { e.noteOn(1, 48 + k * 3, 100); e.noteOn(2, 36 + k, 100); }
    const x = sine(SR * 2, 100, SR, 0.5);
    const [y, z] = run(e, x, x, SR * 2);
    expectClean(expect, y, z);
  });
});
