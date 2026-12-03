// Rilevamento dei transienti per lo Slice. Lavora a pezzi (step) così può girare dentro il
// thread audio senza picchi di carico: prima calcola l'energia per frame, poi sceglie i
// transienti più forti.
//
// Algoritmo: energia per frame di 256 campioni; novità = rapporto in dB tra il frame e la
// media dei 4 frame che precedono il precedente (saltare il frame i−1 conta: un attacco
// che cade a metà frame lo ha già "sporcato" e dividerebbe il salto di energia in due
// gradini troppo piccoli); candidati oltre una soglia che dipende dalla sensibilità;
// soppressione dei candidati vicini (< 8 frame, si tiene il più forte); infine i
// (count − 1) più forti diventano gli inizi delle fette, più l'inizio del campione.

export const FRAME_SHIFT = 8; // 256 campioni
const FRAME = 1 << FRAME_SHIFT;
const HISTORY = 4;
const SKIP = 1;
const MIN_GAP_FRAMES = 8;
const PRE_ROLL = FRAME >> 2; // l'attacco inizia un po' prima del frame che lo rileva
const ENERGY_FLOOR = 1e-6 * FRAME; // ≈ -60 dBFS
const EPS = 1e-12;

export class TransientAnalyzer {
  constructor(maxSlices = 64) {
    this.maxSlices = maxSlices;
    this.energy = null;
    this.score = null;
    this.chosen = null;
    this.boundaries = new Int32Array(maxSlices + 1);
    this.numSlices = 0;
    this.running = false;
    this.length = 0;
    this.pos = 0;
    this.frames = 0;
    this.count = 0;
    this.sens = 0.5;
  }

  prepare(capacity) {
    const n = (capacity >> FRAME_SHIFT) + 2;
    if (!this.energy || this.energy.length < n) {
      this.energy = new Float32Array(n);
      this.score = new Float32Array(n);
      this.chosen = new Int32Array(this.maxSlices);
    }
    this.running = false;
  }

  start(length, count, sensitivity) {
    this.length = length;
    this.count = Math.max(1, Math.min(this.maxSlices, count | 0));
    this.sens = sensitivity;
    this.pos = 0;
    this.frames = 0;
    this.running = true;
  }

  /** Analizza al massimo `budget` campioni. Ritorna true quando il risultato è pronto. */
  step(L, R, budget) {
    if (!this.running) return true;
    const end = Math.min(this.length, this.pos + budget);
    let f = this.frames;
    while (this.pos < end) {
      const stop = Math.min(this.pos + FRAME, this.length);
      let e = 0;
      for (let i = this.pos; i < stop; i++) e += L[i] * L[i] + R[i] * R[i];
      this.energy[f++] = e;
      this.pos = stop;
    }
    this.frames = f;
    if (this.pos >= this.length) {
      this._pick();
      this.running = false;
      return true;
    }
    return false;
  }

  _pick() {
    const nF = this.frames;
    const energy = this.energy, score = this.score;
    const thrDb = 14 - 12 * this.sens; // sensibilità 0 → 14 dB, 1 → 2 dB
    let last = -1;
    for (let i = 0; i < nF; i++) {
      score[i] = 0;
      if (i < 1 + SKIP) continue;
      let sum = 0, k = 0;
      for (let j = i - 1 - SKIP; j >= 0 && j >= i - SKIP - HISTORY; j--) { sum += energy[j]; k++; }
      const avg = sum / k;
      if (energy[i] < ENERGY_FLOOR) continue;
      const d = 10 * Math.log10((energy[i] + EPS) / (avg + EPS));
      if (d <= thrDb) continue;
      score[i] = d;
      if (last >= 0 && i - last < MIN_GAP_FRAMES) {
        if (score[i] > score[last]) { score[last] = 0; last = i; } else score[i] = 0;
      } else {
        last = i;
      }
    }

    // I (count − 1) candidati più forti.
    const want = this.count - 1;
    let picked = 0;
    while (picked < want) {
      let best = -1, bestScore = 0;
      for (let i = 0; i < nF; i++) if (score[i] > bestScore) { bestScore = score[i]; best = i; }
      if (best < 0) break;
      score[best] = 0;
      const b = best * FRAME - PRE_ROLL;
      if (b > 0) this.chosen[picked++] = b;
    }

    // Ordinamento per inserzione (al massimo 63 elementi).
    const c = this.chosen;
    for (let i = 1; i < picked; i++) {
      const v = c[i];
      let j = i - 1;
      while (j >= 0 && c[j] > v) { c[j + 1] = c[j]; j--; }
      c[j + 1] = v;
    }

    this.boundaries[0] = 0;
    for (let i = 0; i < picked; i++) this.boundaries[i + 1] = c[i];
    this.numSlices = picked + 1;
    this.boundaries[this.numSlices] = this.length;
  }
}
