// Clock del motore in quarti. Interno: avanza con il BPM. Esterno (clock MIDI, 24 ppqn):
// avanza con il BPM stimato ma si aggancia ai tick ricevuti e non li supera mai di oltre
// un tick, così si ferma quando il clock esterno si ferma.
// Nessuna allocazione: gli eventi (tick, start, …) arrivano come chiamate di metodo.

export const CLOCK_PPQN = 24;
const TICK = 1 / CLOCK_PPQN;
const PHASE_GAIN = 0.25; // frazione dell'errore di fase corretta a ogni tick
const SNAP_BEATS = 1; // errore oltre il quale si salta direttamente alla posizione del tick
const WRAP = 1e9;

export const CLOCK_SOURCE = Object.freeze({ INTERNAL: 0, EXTERNAL: 1 });

export class Clock {
  constructor() {
    this.source = CLOCK_SOURCE.INTERNAL;
    this.beatPos = 0;
    this.running = 1; // solo per il clock esterno: Stop lo ferma, Start/Continue lo riavviano
    this.ticks = 0; // tick ricevuti, in unità di 1/24 di quarto
    this.synced = 0; // 0 finché il primo tick non fissa il riferimento
    this.cap = 0; // il clock esterno non va oltre questa posizione
    this.resetCount = 0; // incrementato a ogni salto all'indietro (Start, Song Position)
  }

  setSource(src) {
    const s = src === CLOCK_SOURCE.EXTERNAL ? CLOCK_SOURCE.EXTERNAL : CLOCK_SOURCE.INTERNAL;
    if (s === this.source) return;
    this.source = s;
    this.running = 1;
    this.synced = 0; // il primo tick esterno si aggancia alla posizione attuale, senza salti
    this.cap = this.beatPos;
  }

  /** MIDI Start (0xFA): il prossimo tick è la posizione 0. */
  start() {
    this.beatPos = 0;
    this.ticks = -1;
    this.cap = 0;
    this.synced = 1;
    this.running = 1;
    this.resetCount++;
  }

  /** MIDI Stop (0xFC). */
  stop() {
    this.running = 0;
  }

  /** MIDI Continue (0xFB): riparte dal punto in cui si era fermato. */
  continue() {
    this.running = 1;
  }

  /** MIDI Song Position Pointer: posizione in sedicesimi; il prossimo tick è quella posizione. */
  songPosition(sixteenths) {
    const beat = sixteenths / 4;
    const back = beat < this.beatPos;
    this.beatPos = beat;
    this.ticks = Math.round(beat * CLOCK_PPQN) - 1;
    this.cap = beat;
    this.synced = 1;
    if (back) this.resetCount++;
  }

  /** MIDI Timing Clock (0xF8). */
  tick() {
    if (this.source !== CLOCK_SOURCE.EXTERNAL || !this.running) return;
    if (!this.synced) {
      this.ticks = Math.round(this.beatPos * CLOCK_PPQN);
      this.synced = 1;
    } else {
      this.ticks++;
    }
    const target = this.ticks * TICK;
    const err = target - this.beatPos;
    if (err > SNAP_BEATS || err < -SNAP_BEATS) {
      if (err < 0) this.resetCount++;
      this.beatPos = target;
    } else if (err > 0) {
      this.beatPos += err * PHASE_GAIN; // in ritardo: recupera
    } // in anticipo: non torna indietro, il limite (cap) lo trattiene finché i tick lo raggiungono
    this.cap = target + TICK;
    if (this.ticks > WRAP * CLOCK_PPQN) { this.ticks -= WRAP * CLOCK_PPQN; this.beatPos -= WRAP; this.cap -= WRAP; }
  }

  /** Avanza di n campioni. */
  advance(n, sampleRate, bpm) {
    const inc = n * bpm / (60 * sampleRate);
    if (this.source === CLOCK_SOURCE.INTERNAL) {
      this.beatPos += inc;
      if (this.beatPos > WRAP) this.beatPos -= WRAP;
      return;
    }
    if (!this.running || !this.synced) return;
    let p = this.beatPos + inc;
    if (p > this.cap) p = this.cap;
    if (p > this.beatPos) this.beatPos = p;
  }
}
