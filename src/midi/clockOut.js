// Pianificazione del clock MIDI in uscita. Il motore pubblica (telemetria) la posizione in quarti
// a un dato frame; da lì si ricava l'istante di ogni tick e lo si invia in anticipo con timestamp.

import { CLOCK_PPQN } from '../dsp/clock.js';
import { BEAT_WRAP, FRAME_WRAP } from '../telemetry.js';

/** Riporta un valore modulo `wrap` al rappresentante più vicino a `near`. */
export function unwrapNear(mod, wrap, near) {
  return mod + Math.round((near - mod) / wrap) * wrap;
}

const SLEW = 0.05; // frazione dell'errore di tempo corretta a ogni tick (aggancio morbido)
const RELOCK_MS = 15; // oltre questo errore il tempo del tick salta alla nuova stima

export class ClockOutScheduler {
  constructor() {
    this.lastTime = NaN; // istante (ms) dell'ultimo tick inviato
    this.beatAbs = 0; // posizione assoluta (senza modulo) dell'ultima istantanea
    this.lastBeatMod = -1;
    this.nextTick = 0; // indice del prossimo tick da inviare (tick = quarti · 24)
    this.active = false;
    this.startPending = false;
  }

  /** Aggiorna la posizione assoluta da un'istantanea (beat modulo BEAT_WRAP). Restituisce true se il clock è saltato. */
  observe(beatMod) {
    if (this.lastBeatMod < 0) {
      this.beatAbs = beatMod;
      this.lastBeatMod = beatMod;
      return true;
    }
    let d = beatMod - this.lastBeatMod;
    if (d > BEAT_WRAP / 2) d -= BEAT_WRAP; else if (d < -BEAT_WRAP / 2) d += BEAT_WRAP;
    this.lastBeatMod = beatMod;
    this.beatAbs += d;
    return d < -1 / CLOCK_PPQN; // all'indietro: Start o Song Position del clock esterno
  }

  /** Avvia: il primo tick (con Start) cade sulla prossima battuta di 4/4. */
  begin(beatNow) {
    this.active = true;
    this.startPending = true;
    this.nextTick = Math.ceil(beatNow / 4 - 1e-9) * 4 * CLOCK_PPQN;
    this.lastTime = NaN;
  }

  /** Riallinea dopo un salto della posizione, senza mandare tick in eccesso. */
  resync(beatNow) {
    this.nextTick = Math.ceil(beatNow * CLOCK_PPQN - 1e-9);
    this.lastTime = NaN;
  }

  /**
   * Calcola i tick da inviare. beatRef/timeRef: posizione (quarti) a un istante (ms);
   * fino a `untilMs`. Chiama emit(kind, timeMs) con kind 'start' o 'tick'.
   * Un tick già nel passato viene comunque inviato (con il timestamp in ritardo, cioè subito).
   */
  schedule(beatRef, timeRef, bpm, nowMs, untilMs, emit) {
    if (!this.active || bpm <= 0) return 0;
    const msPerTick = 60000 / (bpm * CLOCK_PPQN);
    // Dopo una lunga pausa (scheda sospesa) non si recupera un treno di tick: si riallinea.
    const behind = (beatRef * CLOCK_PPQN + (nowMs - timeRef) / msPerTick) - this.nextTick;
    if (behind > CLOCK_PPQN && !this.startPending) {
      this.nextTick = Math.ceil(beatRef * CLOCK_PPQN + (nowMs - timeRef) / msPerTick);
      this.lastTime = NaN;
    }
    let sent = 0;
    for (let guard = 0; guard < 4 * CLOCK_PPQN; guard++) {
      // La stima del riferimento (istantanea del motore ↔ orologio di performance) oscilla di
      // qualche ms tra una chiamata e l'altra: ogni tick segue il precedente di un intervallo
      // esatto e si sposta solo di una frazione verso la stima nuova.
      const est = timeRef + (this.nextTick - beatRef * CLOCK_PPQN) * msPerTick;
      let t = est;
      if (this.lastTime === this.lastTime) {
        const pred = this.lastTime + msPerTick;
        const err = est - pred;
        t = err > RELOCK_MS || err < -RELOCK_MS ? est : pred + err * SLEW;
      }
      if (t >= untilMs) break;
      this.lastTime = t;
      if (this.startPending) { emit('start', t); this.startPending = false; }
      emit('tick', t);
      this.nextTick++;
      sent++;
    }
    return sent;
  }
}

export { FRAME_WRAP };
