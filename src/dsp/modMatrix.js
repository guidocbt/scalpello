// Matrice di modulazione di una traccia: 4 slot, ognuno con fino a 4 destinazioni.
//
// Le destinazioni sono "target": i parametri della traccia che si possono modulare,
// descritti da una tabella di dati puri (modulo, id, min, max, curva, passo, smoothing)
// generata dal registro. La matrice conserva il valore base di ogni target (quello degli
// encoder) e a ogni blocco scrive nel modulo DSP base + Σ profondità · uscita, nello spazio
// normalizzato 0..1 del parametro. Un target non più modulato torna al valore base.
//
// Mentre è modulato, lo smoothing del parametro scende a MOD_SMOOTH_MS: basta a togliere i
// gradini da un blocco all'altro senza attenuare un LFO veloce.

import {
  Modulator, MOD_PARAM, NUM_MOD_SLOTS, MOD_DESTS, MOD_SLOT_STRIDE,
} from './modulators.js';

export const MOD_SMOOTH_MS = 3;

/** Tabella vuota: nessun target (motore senza registro, es. nei test dei moduli). */
export function emptyTargetTable() {
  return {
    count: 0,
    module: new Uint8Array(0), id: new Uint8Array(0),
    min: new Float32Array(0), max: new Float32Array(0),
    exp: new Uint8Array(0), step: new Float32Array(0), smoothMs: new Float32Array(0),
    def: new Float32Array(0),
  };
}

export class ModMatrix {
  constructor(table = emptyTargetTable(), seed = 1) {
    this.table = table;
    const T = table.count;
    this.mods = [];
    for (let s = 0; s < NUM_MOD_SLOTS; s++) this.mods.push(new Modulator(seed * 7919 + s * 104729 + 1));
    this.dst = new Int16Array(NUM_MOD_SLOTS * MOD_DESTS).fill(-1);
    this.amt = new Float32Array(NUM_MOD_SLOTS * MOD_DESTS);
    this.base = Float32Array.from(table.def);
    this.offset = new Float32Array(T);
    this.active = new Uint8Array(T);
    this.wasActive = new Uint8Array(T);
    this.anyDest = false;
    this._anyWasActive = false;
  }

  /** id = slot · 64 + parametro locale (MOD_PARAM). */
  setParam(id, v) {
    const s = (id / MOD_SLOT_STRIDE) | 0;
    const local = id - s * MOD_SLOT_STRIDE;
    if (s < 0 || s >= NUM_MOD_SLOTS) return;
    if (local >= MOD_PARAM.DST_0 && local < MOD_PARAM.DST_0 + MOD_DESTS) {
      const t = Math.round(v);
      this.dst[s * MOD_DESTS + local - MOD_PARAM.DST_0] = t >= 0 && t < this.table.count ? t : -1;
      this._updateAny();
    } else if (local >= MOD_PARAM.AMT_0 && local < MOD_PARAM.AMT_0 + MOD_DESTS) {
      this.amt[s * MOD_DESTS + local - MOD_PARAM.AMT_0] = v;
      this._updateAny();
    } else {
      this.mods[s].setParam(local, v);
    }
  }

  _updateAny() {
    let any = false;
    for (let k = 0; k < this.dst.length; k++) if (this.dst[k] >= 0 && this.amt[k] !== 0) any = true;
    this.anyDest = any;
  }

  /** Valore base di un target. Restituisce true se è modulato (lo applica process()). */
  setBase(t, v) {
    this.base[t] = v;
    return this.active[t] === 1;
  }

  noteOn() { for (let s = 0; s < NUM_MOD_SLOTS; s++) this.mods[s].noteOn(); }
  noteOff() { for (let s = 0; s < NUM_MOD_SLOTS; s++) this.mods[s].noteOff(); }
  allNotesOff() { for (let s = 0; s < NUM_MOD_SLOTS; s++) this.mods[s].allNotesOff(); }

  _toNorm(t, v) {
    const tb = this.table;
    const lo = tb.min[t], hi = tb.max[t];
    if (tb.exp[t]) return Math.log(v / lo) / Math.log(hi / lo);
    return (v - lo) / (hi - lo);
  }

  _fromNorm(t, n) {
    const tb = this.table;
    const lo = tb.min[t], hi = tb.max[t];
    if (n < 0) n = 0; else if (n > 1) n = 1;
    let v = tb.exp[t] ? lo * Math.pow(hi / lo, n) : lo + n * (hi - lo);
    const st = tb.step[t];
    if (st > 0) v = lo + Math.round((v - lo) / st) * st;
    return v > hi ? hi : v;
  }

  /**
   * Calcola i modulatori e scrive i target modulati nella traccia (track.setParam e
   * track.setSmoothingMs con modulo e id della tabella).
   */
  clockReset() {
    for (let s = 0; s < NUM_MOD_SLOTS; s++) this.mods[s].clockReset();
  }

  process(track, n, sampleRate, bpm, beatPos, inPeak) {
    // I modulatori girano sempre: il loro stato (fase, inviluppo, passo) resta coerente
    // anche quando nessuna destinazione è assegnata, e la UI ne mostra l'uscita.
    for (let s = 0; s < NUM_MOD_SLOTS; s++) this.mods[s].process(n, sampleRate, bpm, beatPos, inPeak);
    if (!this.anyDest && !this._anyWasActive) return;

    const T = this.table.count;
    const off = this.offset, act = this.active, was = this.wasActive;
    for (let t = 0; t < T; t++) { off[t] = 0; was[t] = act[t]; act[t] = 0; }
    for (let k = 0; k < this.dst.length; k++) {
      const t = this.dst[k];
      const a = this.amt[k];
      if (t < 0 || a === 0) continue;
      off[t] += a * this.mods[(k / MOD_DESTS) | 0].out;
      act[t] = 1;
    }
    const tb = this.table;
    let anyWas = false;
    for (let t = 0; t < T; t++) {
      if (act[t]) {
        anyWas = true;
        if (!was[t]) track.setSmoothingMs(tb.module[t], tb.id[t], Math.min(tb.smoothMs[t], MOD_SMOOTH_MS));
        track.setParam(tb.module[t], tb.id[t], this._fromNorm(t, this._toNorm(t, this.base[t]) + off[t]));
      } else if (was[t]) {
        // Fine della modulazione: smoothing originale e ritorno al valore base.
        track.setSmoothingMs(tb.module[t], tb.id[t], tb.smoothMs[t]);
        track.setParam(tb.module[t], tb.id[t], this.base[t]);
      }
    }
    this._anyWasActive = anyWas;
  }
}
