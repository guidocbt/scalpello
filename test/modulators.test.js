import { describe, it, expect } from 'vitest';
import {
  Modulator, MOD_PARAM as P, MOD_TYPE, LFO_SHAPE, MOD_DIVISIONS, MOD_SLOT_STRIDE,
} from '../src/dsp/modulators.js';
import { ModMatrix, MOD_SMOOTH_MS } from '../src/dsp/modMatrix.js';
import { Engine } from '../src/dsp/engine.js';
import { MODULE } from '../src/dsp/ids.js';
import {
  modTargetTable, MOD_TARGETS, TRACK_PARAM_COUNT, PARAMS, trackParamsForPage, pageBanks, pageButtons,
} from '../src/params.js';

const BLOCK = 128;

/** Esegue il modulatore per `seconds` e restituisce l'uscita a ogni blocco. */
function run(m, sr, seconds, { bpm = 120, inPeak = () => 0, onBlock } = {}) {
  const nb = Math.round(seconds * sr / BLOCK);
  const out = new Float64Array(nb);
  let beat = 0;
  for (let b = 0; b < nb; b++) {
    if (onBlock) onBlock(b, beat);
    out[b] = m.process(BLOCK, sr, bpm, beat, inPeak(b));
    beat += BLOCK * bpm / (60 * sr);
  }
  return out;
}

function make(params) {
  const m = new Modulator(7);
  for (const [k, v] of Object.entries(params)) m.setParam(P[k], v);
  return m;
}

function upCrossings(a) {
  let c = 0;
  for (let i = 1; i < a.length; i++) if (a[i - 1] <= 0 && a[i] > 0) c++;
  return c;
}

describe('Modulator / LFO', () => {
  for (const sr of [44100, 48000]) {
    it(`@ ${sr}: seno libero a 2 Hz → 2 cicli al secondo, uscita in ±1`, () => {
      const y = run(make({ RATE: 2 }), sr, 5);
      expect(upCrossings(y)).toBeGreaterThanOrEqual(9);
      expect(upCrossings(y)).toBeLessThanOrEqual(10);
      for (const v of y) { expect(v).toBeGreaterThanOrEqual(-1); expect(v).toBeLessThanOrEqual(1); }
    });
  }

  it('sincronizzato: 1/4 a 120 BPM ha periodo 0,5 s indipendentemente dal sample rate', () => {
    const q = MOD_DIVISIONS.findIndex((d) => d.name === '1/4');
    for (const sr of [44100, 48000]) {
      const y = run(make({ SYNC: 1, DIV: q, SHAPE: LFO_SHAPE.SAW }), sr, 4);
      // dente di sega: un salto verso il basso per ciclo
      let drops = 0;
      for (let i = 1; i < y.length; i++) if (y[i] < y[i - 1] - 1) drops++;
      expect(drops).toBe(7); // 8 cicli in 4 s, il primo inizia a 0
    }
  });

  it('tutte le forme restano in ±1; S&H cambia una volta per ciclo', () => {
    for (let shape = 0; shape <= 5; shape++) {
      const y = run(make({ SHAPE: shape, RATE: 5 }), 48000, 2);
      for (const v of y) expect(Math.abs(v)).toBeLessThanOrEqual(1);
    }
    const y = run(make({ SHAPE: LFO_SHAPE.SH, RATE: 4 }), 48000, 2);
    let changes = 0;
    for (let i = 1; i < y.length; i++) if (y[i] !== y[i - 1]) changes++;
    expect(changes).toBeGreaterThanOrEqual(7);
    expect(changes).toBeLessThanOrEqual(8);
  });

  it('la fase sposta il ciclo; il retrigger riparte da fase 0 alla nota', () => {
    const a = run(make({ RATE: 1 }), 48000, 1);
    const b = run(make({ RATE: 1, PHASE: 0.25 }), 48000, 1);
    expect(b[0]).toBeCloseTo(1, 5); // seno a 90°
    expect(a[0]).toBeCloseTo(0, 5);
    const m = make({ RATE: 1, RETRIG: 1 });
    const y = run(m, 48000, 1.3, { onBlock: (blk) => { if (blk === 300) m.noteOn(); } });
    expect(y[300]).toBeCloseTo(0, 5);
    expect(y[299]).not.toBeCloseTo(0, 1);
  });
});

describe('Modulator / ENV', () => {
  it('ADSR da nota: sale in ATTACK, scende al sustain, rilascia a zero', () => {
    const sr = 48000;
    const m = make({ TYPE: MOD_TYPE.ENV, ATTACK: 100, DECAY: 200, SUSTAIN: 0.5, RELEASE: 300 });
    const bps = sr / BLOCK; // blocchi al secondo
    const y = run(m, sr, 2, {
      onBlock: (b) => {
        if (b === 0) m.noteOn();
        if (b === Math.round(bps)) m.noteOff();
      },
    });
    const at = (sec) => y[Math.round(sec * bps)];
    expect(at(0.05)).toBeGreaterThan(0.4);
    expect(at(0.05)).toBeLessThan(0.6);
    expect(Math.max(...y)).toBe(1);
    expect(at(0.9)).toBeCloseTo(0.5, 2);
    expect(at(1.0 + 0.3)).toBeLessThan(0.01);
    expect(y[y.length - 1]).toBe(0);
  });

  it('envelope follower: si apre sopra soglia e si chiude sotto con isteresi', () => {
    const sr = 48000;
    const m = make({ TYPE: MOD_TYPE.ENV, FOLLOW: 1, THRESH: -20, ATTACK: 5, DECAY: 50, SUSTAIN: 1, RELEASE: 50 });
    // 0,5 s di silenzio, 0,5 s a −6 dB, 1 s di silenzio
    const lvl = (b) => (b > 187 && b < 375 ? 0.5 : 0);
    const y = run(m, sr, 2, { inPeak: lvl });
    expect(y[150]).toBe(0);
    expect(y[350]).toBeGreaterThan(0.9);
    expect(y[740]).toBeLessThan(0.01);
    // una nota non apre l'inviluppo in modalità follower
    m.noteOn();
    expect(run(m, sr, 0.2)[10]).toBeLessThan(0.01);
  });
});

describe('Modulator / SEQ', () => {
  it('passi in ordine, uno per divisione, ripetuti dopo PASSI', () => {
    const sr = 48000;
    const q = MOD_DIVISIONS.findIndex((d) => d.name === '1/16');
    const m = make({ TYPE: MOD_TYPE.SEQ, SYNC: 1, DIV: q, STEPS: 4, STEP_0: 0.1 });
    m.setParam(P.STEP_0 + 1, 0.2); m.setParam(P.STEP_0 + 2, 0.3); m.setParam(P.STEP_0 + 3, 0.4);
    const y = run(m, sr, 1);
    // 1/16 a 120 BPM = 125 ms ≈ 46,9 blocchi
    const stepAt = (k) => y[Math.round((k + 0.5) * 0.125 * sr / BLOCK)];
    expect([0, 1, 2, 3, 4, 5].map((k) => Number(stepAt(k).toFixed(2)))).toEqual([0.1, 0.2, 0.3, 0.4, 0.1, 0.2]);
  });

  it('probabilità 0 tiene il valore precedente; il random walk resta in ±1', () => {
    const sr = 48000;
    const m = make({ TYPE: MOD_TYPE.SEQ, RATE: 20, STEPS: 2, STEP_0: 0.8 });
    m.setParam(P.STEP_0 + 1, -0.8);
    m.setParam(P.PROB_0 + 1, 0);
    const y = run(m, sr, 1);
    for (const v of y.slice(5)) expect(v).toBeCloseTo(0.8, 5);
    const w = make({ TYPE: MOD_TYPE.SEQ, RATE: 50, WALK: 1 });
    for (const v of run(w, sr, 20)) expect(Math.abs(v)).toBeLessThanOrEqual(1);
  });

  it('slew: il valore scivola invece di saltare', () => {
    const sr = 48000;
    const m = make({ TYPE: MOD_TYPE.SEQ, RATE: 2, STEPS: 2, STEP_0: -1, SLEW: 1 });
    m.setParam(P.STEP_0 + 1, 1);
    const y = run(m, sr, 2);
    let maxJump = 0;
    for (let i = 1; i < y.length; i++) maxJump = Math.max(maxJump, Math.abs(y[i] - y[i - 1]));
    expect(maxJump).toBeLessThan(0.1);
  });
});

/** Traccia finta: registra le chiamate della matrice. */
function fakeTrack() {
  return {
    calls: [], smooth: [],
    setParam(module, id, v) { this.calls.push([module, id, v]); },
    setSmoothingMs(module, id, ms) { this.smooth.push([module, id, ms]); },
  };
}

const local = (key) => PARAMS.findIndex((p) => p.track === 0 && p.key === key) - PARAMS.findIndex((p) => p.track === 0);
const target = (key) => MOD_TARGETS.indexOf(local(key));

describe('ModMatrix', () => {
  it('base + profondità · uscita nello spazio normalizzato, poi ritorno alla base', () => {
    const table = modTargetTable();
    const mx = new ModMatrix(table);
    const t = target('filter.cutoff'); // esponenziale 20..20000
    expect(t).toBeGreaterThanOrEqual(0);
    mx.setBase(t, 632.456); // a metà della scala logaritmica
    mx.setParam(0 * MOD_SLOT_STRIDE + P.SHAPE, LFO_SHAPE.SQUARE);
    mx.setParam(0 * MOD_SLOT_STRIDE + P.DST_0, t);
    mx.setParam(0 * MOD_SLOT_STRIDE + P.AMT_0, 0.25);
    const tr = fakeTrack();
    mx.process(tr, BLOCK, 48000, 120, 0, 0); // quadra: +1 all'inizio
    const [m, id, v] = tr.calls.at(-1);
    expect(m).toBe(MODULE.FILTER);
    expect(v).toBeCloseTo(20 * Math.pow(1000, 0.75), 0); // 0,5 + 0,25
    expect(tr.smooth.at(-1)[2]).toBeLessThanOrEqual(MOD_SMOOTH_MS);
    expect(mx.setBase(t, 1000)).toBe(true); // modulato: la base non va scritta direttamente
    mx.setParam(P.AMT_0, 0);
    mx.process(tr, BLOCK, 48000, 120, 0, 0);
    expect(tr.calls.at(-1)).toEqual([MODULE.FILTER, id, 1000]);
    expect(tr.smooth.at(-1)[2]).toBe(table.smoothMs[t]);
    const n = tr.calls.length;
    mx.process(tr, BLOCK, 48000, 120, 0, 0);
    expect(tr.calls.length).toBe(n); // niente più scritture
    expect(mx.setBase(t, 500)).toBe(false);
  });

  it('più destinazioni sullo stesso parametro si sommano e il risultato resta nel range', () => {
    const mx = new ModMatrix(modTargetTable());
    const t = target('track.pan');
    mx.setBase(t, 0.5);
    for (let s = 0; s < 2; s++) {
      mx.setParam(s * MOD_SLOT_STRIDE + P.SHAPE, LFO_SHAPE.SQUARE);
      mx.setParam(s * MOD_SLOT_STRIDE + P.DST_0, t);
      mx.setParam(s * MOD_SLOT_STRIDE + P.AMT_0, 1);
    }
    const tr = fakeTrack();
    mx.process(tr, BLOCK, 48000, 120, 0, 0);
    expect(tr.calls.at(-1)[2]).toBe(1);
  });

  it('parametri a passi (interruttori) restano su valori validi', () => {
    const mx = new ModMatrix(modTargetTable());
    const t = target('tape.reverse');
    mx.setBase(t, 0);
    mx.setParam(P.DST_0, t);
    mx.setParam(P.AMT_0, 0.7);
    mx.setParam(P.RATE, 3);
    const tr = fakeTrack();
    for (let b = 0; b < 400; b++) mx.process(tr, BLOCK, 48000, 120, 0, 0);
    for (const c of tr.calls) expect([0, 1]).toContain(c[2]);
  });
});

describe('Registro e pagina MOD', () => {
  it('ogni parametro della traccia ha un id di modulo < 256 e le destinazioni escludono i comandi', () => {
    expect(Math.max(...PARAMS.map((p) => p.mp))).toBeLessThan(256);
    expect(TRACK_PARAM_COUNT).toBeGreaterThan(200);
    const keys = MOD_TARGETS.map((i) => PARAMS[PARAMS.findIndex((p) => p.track === 0) + i].key);
    expect(keys).toContain('filter.cutoff');
    expect(keys).not.toContain('source.mode');
    expect(keys.some((k) => k.startsWith('mod'))).toBe(false);
  });

  it('gli encoder cambiano con tipo, sync e slot', () => {
    const vals = { 'mod2.type': MOD_TYPE.LFO, 'mod2.sync': 0, 'mod2.follow': 0 };
    const get = (k) => (k in vals ? vals[k] : PARAMS.find((p) => p.track === 0 && p.key === k).def);
    const keys = (bank) => trackParamsForPage(0, 'mod', 0, bank, get, 1).map((p) => p && p.key);
    expect(keys(0).slice(0, 3)).toEqual(['mod2.shape', 'mod2.rate', 'mod2.phase']);
    expect(keys(1)).toEqual(['mod2.dst1', 'mod2.dst2', 'mod2.dst3', 'mod2.dst4', 'mod2.amt1', 'mod2.amt2', 'mod2.amt3', 'mod2.amt4']);
    vals['mod2.sync'] = 1;
    expect(keys(0)[1]).toBe('mod2.div');
    vals['mod2.type'] = MOD_TYPE.SEQ;
    expect(pageBanks('mod', 0, get, 1)).toBe(6);
    expect(keys(1)[0]).toBe('mod2.step1');
    expect(keys(3)[0]).toBe('mod2.prob1');
    expect(keys(5)[0]).toBe('mod2.dst1');
    vals['mod2.type'] = MOD_TYPE.ENV;
    expect(keys(0).slice(0, 5)).toEqual(['mod2.attack', 'mod2.decay', 'mod2.sustain', 'mod2.release', null]);
    vals['mod2.follow'] = 1;
    expect(keys(0)[4]).toBe('mod2.thresh');
    expect(pageButtons(0, 'mod', get, 1).map((p) => p.key)).toEqual(['mod2.follow']);
  });
});

describe('Motore con modulazione', () => {
  it('un LFO sul volume della traccia modula davvero l\'audio, senza NaN', () => {
    const sr = 48000;
    const e = new Engine(1, 2, modTargetTable());
    e.prepare(sr, BLOCK);
    const t = target('tape.monitor');
    e.setTargetBase(0, t, 1); // monitor al 100 %: l'ingresso arriva all'uscita
    e.setParam(0, MODULE.MOD, P.SHAPE, LFO_SHAPE.SQUARE);
    e.setParam(0, MODULE.MOD, P.RATE, 4);
    e.setParam(0, MODULE.MOD, P.DST_0, t);
    e.setParam(0, MODULE.MOD, P.AMT_0, -1);
    const inL = new Float32Array(BLOCK).fill(0.25), outL = new Float32Array(BLOCK), outR = new Float32Array(BLOCK);
    const lv = [];
    for (let b = 0; b < sr / BLOCK; b++) {
      e.process(inL, inL, outL, outR, BLOCK);
      for (const v of outL) expect(Number.isFinite(v)).toBe(true);
      lv.push(outL[BLOCK - 1]);
    }
    expect(Math.max(...lv.slice(20))).toBeGreaterThan(0.2);
    expect(Math.min(...lv.slice(20))).toBeLessThan(0.01);
  });
});
