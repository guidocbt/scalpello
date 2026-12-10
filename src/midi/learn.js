// MIDI learn: associazione (canale, CC) → indice di parametro del registro.
// Un CC controlla un solo parametro e un parametro risponde a un solo CC.

import { PARAMS, paramIndex, fromNormalized, clampParam } from '../params.js';

export const ccKey = (ch, cc) => ((ch & 15) << 7) | (cc & 127);

export class MidiMap {
  constructor() {
    this.byCc = new Map(); // ccKey → indice parametro
  }

  learn(ch, cc, index) {
    const key = ccKey(ch, cc);
    for (const [k, i] of this.byCc) if (i === index) this.byCc.delete(k);
    this.byCc.set(key, index);
  }

  forget(index) {
    for (const [k, i] of this.byCc) if (i === index) this.byCc.delete(k);
  }

  clear() {
    this.byCc.clear();
  }

  lookup(ch, cc) {
    const i = this.byCc.get(ccKey(ch, cc));
    return i === undefined ? -1 : i;
  }

  /** { ch, cc } associato a un parametro, o null. */
  ccOf(index) {
    for (const [k, i] of this.byCc) if (i === index) return { ch: k >> 7, cc: k & 127 };
    return null;
  }

  get size() {
    return this.byCc.size;
  }

  entries() {
    return [...this.byCc].map(([k, i]) => ({ ch: k >> 7, cc: k & 127, index: i }))
      .sort((a, b) => a.index - b.index);
  }

  /** Per il salvataggio: le associazioni usano l'id del parametro (es. t1.filter.cutoff), stabile tra versioni. */
  toJSON() {
    return this.entries().map((e) => ({ ch: e.ch, cc: e.cc, id: PARAMS[e.index].id }));
  }

  /** Ignora le voci non valide o con parametri che non esistono più. */
  fromJSON(list) {
    this.clear();
    if (!Array.isArray(list)) return;
    for (const e of list) {
      if (!e || !(e.ch >= 0 && e.ch < 16 && e.cc >= 0 && e.cc < 128)) continue;
      let i;
      try { i = paramIndex(e.id); } catch { continue; }
      this.learn(e.ch | 0, e.cc | 0, i);
    }
  }
}

/** Valore del parametro per un CC 0..127: interruttori ≥ 64; gli altri seguono la curva dell'encoder. */
export function ccToValue(param, v) {
  if (param.unit === 'switch') return v >= 64 ? 1 : 0;
  return clampParam(param, fromNormalized(param, v / 127));
}
