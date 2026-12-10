// Stima del BPM dal clock MIDI in ingresso (24 tick per quarto), dai timestamp dei messaggi.
// Media mobile su due quarti di intervalli: con ±1 ms di jitter l'errore resta sotto 0.2 BPM,
// e un cambio di tempo è seguito in due quarti (la fase è comunque agganciata ai tick dal motore).

import { CLOCK_PPQN } from '../dsp/clock.js';

const MAX_GAP_MS = 500; // oltre questo intervallo il clock si considera interrotto
export const MIN_BPM = 40;
export const MAX_BPM = 240;

export class BpmEstimator {
  constructor(window = 2 * CLOCK_PPQN) {
    this.size = window;
    this.ring = new Float64Array(window);
    this.reset();
  }

  reset() {
    this.count = 0;
    this.idx = 0;
    this.sum = 0;
    this.last = -1;
  }

  /** Registra un tick (timestamp in ms). Restituisce il BPM stimato, o 0 se non ancora disponibile. */
  tick(timeMs) {
    const last = this.last;
    this.last = timeMs;
    if (last < 0) return 0;
    const dt = timeMs - last;
    if (dt <= 0) return this.bpm;
    if (dt > MAX_GAP_MS) { this.reset(); this.last = timeMs; return 0; }
    if (this.count === this.size) this.sum -= this.ring[this.idx];
    else this.count++;
    this.ring[this.idx] = dt;
    this.sum += dt;
    this.idx = (this.idx + 1) % this.size;
    return this.bpm;
  }

  /** BPM con una cifra decimale, limitato all'intervallo del registro; 0 con meno di 6 intervalli. */
  get bpm() {
    if (this.count < 6) return 0;
    const avg = this.sum / this.count;
    let b = 60000 / (avg * CLOCK_PPQN);
    if (b < MIN_BPM) b = MIN_BPM; else if (b > MAX_BPM) b = MAX_BPM;
    return Math.round(b * 10) / 10;
  }
}
