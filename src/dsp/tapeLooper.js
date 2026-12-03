// SORGENTE / Nastro: looper con registrazione, overdub con feedback, varispeed ±2 ottave
// (interpolazione Hermite a 4 punti), reverse, start/lunghezza del loop, crossfade al punto
// di loop e quantizzazione opzionale della lunghezza alla battuta.
//
// Geometria del loop (in campioni, assoluti nel buffer):
//   start .. start+len  regione del loop, xf = lunghezza del crossfade (≤ len/2)
//   periodo P = len - xf, fase φ ∈ [0, P)
//   lettura principale r1 = start + xf + φ          (va da start+xf a start+len)
//   negli ultimi xf campioni del periodo si dissolve r1 in r2 = start + (φ - (P - xf))
//   (va da start a start+xf); alla fine del periodo φ torna a 0 e r1 = start+xf riprende
//   esattamente dove era arrivato r2. Il risultato è continuo in entrambe le direzioni.

import { Smoother } from './smoother.js';

export const TAPE_PARAM = Object.freeze({
  SPEED: 0, // ottave, -2..+2
  REVERSE: 1, // 0/1
  START: 2, // frazione 0..1 della registrazione
  LENGTH: 3, // frazione 0..1 di ciò che resta dopo START
  XFADE: 4, // ms
  FEEDBACK: 5, // 0..1, quanto del nastro sopravvive a ogni passaggio in overdub
  INPUT_GAIN: 6, // dB
  MONITOR: 7, // 0..1, ascolto diretto dell'ingresso
  QUANTIZE: 8, // 0/1, lunghezza arrotondata alla battuta (4/4)
});

export const TAPE_STATE = Object.freeze({
  EMPTY: 0,
  RECORDING: 1,
  PLAYING: 2,
  OVERDUB: 3,
  STOPPED: 4,
});

export const TAPE_CMD = Object.freeze({
  REC: 0,
  PLAY: 1,
  STOP: 2,
  CLEAR: 3,
});

export const PEAK_BIN_SHIFT = 8; // 256 campioni per bin della panoramica
const GUARD = 4; // campioni di margine per l'interpolazione
const RUN_FADE_MS = 5;
const HALF_PI = Math.PI * 0.5;

function dbToGain(db) {
  return Math.pow(10, db / 20);
}

export class TapeLooper {
  constructor(maxSeconds = 60) {
    this.maxSeconds = maxSeconds;
    this.sampleRate = 0;
    this.capacity = 0;
    this.bufL = null;
    this.bufR = null;
    this.peaks = null; // massimo |x| per bin, per la UI
    this.peaksVersion = 0;
    this._lastPeakBin = -1;

    this.state = TAPE_STATE.EMPTY;
    this.recLen = 0;
    this.writePos = 0;
    this.phase = 0;

    // Parametri discreti / geometrici
    this.reverse = 0;
    this.startFrac = 0;
    this.lengthFrac = 1;
    this.xfadeMs = 10;
    this.quantize = 0;
    this.bpm = 120;

    // Geometria derivata
    this.loopStart = 0;
    this.loopLen = 0;
    this.xfade = 0;
    this.period = 0;

    // Parametri continui
    this.sSpeed = new Smoother(0); // ottave
    this.sFeedback = new Smoother(0.9);
    this.sInGain = new Smoother(1);
    this.sMonitor = new Smoother(0);
    this.sRun = new Smoother(0); // dissolvenza di play/stop
  }

  setSmoothingMs(id, ms) {
    switch (id) {
      case TAPE_PARAM.SPEED: this.sSpeed.setTime(ms); break;
      case TAPE_PARAM.FEEDBACK: this.sFeedback.setTime(ms); break;
      case TAPE_PARAM.INPUT_GAIN: this.sInGain.setTime(ms); break;
      case TAPE_PARAM.MONITOR: this.sMonitor.setTime(ms); break;
      default: break;
    }
  }

  prepare(sampleRate /* , maxBlockSize */) {
    if (sampleRate !== this.sampleRate) {
      this.sampleRate = sampleRate;
      this.capacity = Math.ceil(this.maxSeconds * sampleRate) + GUARD;
      this.bufL = new Float32Array(this.capacity);
      this.bufR = new Float32Array(this.capacity);
      this.peaks = new Float32Array((this.capacity >> PEAK_BIN_SHIFT) + 1);
    }
    this.sSpeed.prepare(sampleRate);
    this.sFeedback.prepare(sampleRate);
    this.sInGain.prepare(sampleRate);
    this.sMonitor.prepare(sampleRate);
    this.sRun.prepare(sampleRate);
    this.sRun.setTime(RUN_FADE_MS);
    this.clear();
  }

  setTempo(bpm) {
    this.bpm = bpm;
  }

  setParam(id, value) {
    switch (id) {
      case TAPE_PARAM.SPEED: this.sSpeed.setTarget(value); break;
      case TAPE_PARAM.REVERSE: this.reverse = value >= 0.5 ? 1 : 0; break;
      case TAPE_PARAM.START: this.startFrac = value; this._updateRegion(); break;
      case TAPE_PARAM.LENGTH: this.lengthFrac = value; this._updateRegion(); break;
      case TAPE_PARAM.XFADE: this.xfadeMs = value; this._updateRegion(); break;
      case TAPE_PARAM.FEEDBACK: this.sFeedback.setTarget(value); break;
      case TAPE_PARAM.INPUT_GAIN: this.sInGain.setTarget(dbToGain(value)); break;
      case TAPE_PARAM.MONITOR: this.sMonitor.setTarget(value); break;
      case TAPE_PARAM.QUANTIZE: this.quantize = value >= 0.5 ? 1 : 0; break;
      default: break;
    }
  }

  command(cmd) {
    const S = TAPE_STATE;
    switch (cmd) {
      case TAPE_CMD.REC:
        if (this.state === S.EMPTY) {
          this.writePos = 0;
          this.recLen = 0;
          this._lastPeakBin = -1;
          this.state = S.RECORDING;
        } else if (this.state === S.RECORDING) {
          this._closeLoop(S.PLAYING);
        } else if (this.state === S.PLAYING) {
          this.state = S.OVERDUB;
        } else if (this.state === S.OVERDUB) {
          this.state = S.PLAYING;
        } else if (this.state === S.STOPPED) {
          this._rewind();
          this.state = S.OVERDUB;
        }
        break;
      case TAPE_CMD.PLAY:
        if (this.state === S.RECORDING) this._closeLoop(S.PLAYING);
        else if (this.state === S.STOPPED) { this._rewind(); this.state = S.PLAYING; }
        else if (this.state === S.OVERDUB) this.state = S.PLAYING;
        break;
      case TAPE_CMD.STOP:
        if (this.state === S.RECORDING) this._closeLoop(S.STOPPED);
        else if (this.state === S.PLAYING || this.state === S.OVERDUB) this.state = S.STOPPED;
        break;
      case TAPE_CMD.CLEAR:
        this.clear();
        break;
      default:
        break;
    }
  }

  // Non azzera il buffer (60 s sarebbero troppi per un blocco audio): la nuova
  // registrazione sovrascrive, e la coda aggiunta dalla quantizzazione viene azzerata.
  clear() {
    if (this.peaks && this.recLen > 0) {
      this.peaks.fill(0, 0, (this.recLen >> PEAK_BIN_SHIFT) + 1);
    }
    this.state = TAPE_STATE.EMPTY;
    this.recLen = 0;
    this.writePos = 0;
    this.phase = 0;
    this._lastPeakBin = -1;
    this.sRun.reset(0);
    this._updateRegion();
    this.peaksVersion++;
  }

  _rewind() {
    this.phase = this.reverse ? Math.max(0, this.period - 1) : 0;
  }

  _closeLoop(nextState) {
    let len = this.writePos;
    if (this.quantize && len > 0) {
      const bar = (240 / this.bpm) * this.sampleRate; // 4 battiti
      let bars = Math.max(1, Math.round(len / bar));
      const maxLen = this.capacity - GUARD;
      while (bars > 1 && Math.round(bars * bar) > maxLen) bars--;
      const q = Math.min(maxLen, Math.round(bars * bar));
      if (q > len) {
        this.bufL.fill(0, len, q);
        this.bufR.fill(0, len, q);
        this.peaks.fill(0, (len >> PEAK_BIN_SHIFT) + 1, (q >> PEAK_BIN_SHIFT) + 1);
      }
      len = q;
    }
    this.recLen = len;
    if (len < 2) {
      this.clear();
      return;
    }
    this._updateRegion();
    this._rewind();
    this.state = nextState;
    this.peaksVersion++;
  }

  _updateRegion() {
    const recLen = this.recLen;
    if (recLen < 2) {
      this.loopStart = 0; this.loopLen = 0; this.xfade = 0; this.period = 0;
      return;
    }
    const start = Math.min(recLen - 2, Math.floor(this.startFrac * recLen));
    const avail = recLen - start;
    const minLen = Math.min(avail, Math.max(2, Math.round(0.005 * this.sampleRate)));
    let len = Math.floor(this.lengthFrac * avail);
    if (len < minLen) len = minLen;
    if (len > avail) len = avail;
    let xf = Math.round(this.xfadeMs * 0.001 * this.sampleRate);
    if (xf > (len >> 1)) xf = len >> 1;
    if (xf < 0) xf = 0;
    this.loopStart = start;
    this.loopLen = len;
    this.xfade = xf;
    this.period = len - xf;
    if (this.phase >= this.period || this.phase < 0) {
      this.phase = ((this.phase % this.period) + this.period) % this.period;
    }
  }

  _read(buf, pos) {
    const last = this.recLen - 1;
    const i = Math.floor(pos);
    const f = pos - i;
    const im1 = i - 1 < 0 ? 0 : i - 1;
    const i1 = i + 1 > last ? last : i + 1;
    const i2 = i + 2 > last ? last : i + 2;
    const xm1 = buf[im1], x0 = buf[i > last ? last : i], x1 = buf[i1], x2 = buf[i2];
    const c1 = 0.5 * (x1 - xm1);
    const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
    const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
    return ((c3 * f + c2) * f + c1) * f + x0;
  }

  _markPeak(pos, l, r) {
    const bin = pos >> PEAK_BIN_SHIFT;
    const peaks = this.peaks;
    if (bin !== this._lastPeakBin) {
      peaks[bin] = 0;
      this._lastPeakBin = bin;
    }
    const a = l < 0 ? -l : l;
    const b = r < 0 ? -r : r;
    const m = a > b ? a : b;
    if (m > peaks[bin]) peaks[bin] = m;
  }

  /** Posizione della testina di lettura (assoluta, in campioni) per la UI. */
  playhead() {
    if (this.period <= 0) return 0;
    const fadeStart = this.period - this.xfade;
    if (this.xfade > 0 && this.phase >= fadeStart + this.xfade * 0.5) {
      return this.loopStart + (this.phase - fadeStart);
    }
    return this.loopStart + this.xfade + this.phase;
  }

  process(inL, inR, outL, outR, n) {
    const S = TAPE_STATE;
    const bufL = this.bufL, bufR = this.bufR;
    const playing = this.state === S.PLAYING || this.state === S.OVERDUB;
    this.sRun.setTarget(playing ? 1 : 0);
    const dir = this.reverse ? -1 : 1;
    let wrote = false;

    for (let i = 0; i < n; i++) {
      const g = this.sInGain.next();
      const xL = inL[i] * g;
      const xR = inR[i] * g;
      const mon = this.sMonitor.next();
      const speed = this.sSpeed.next();
      const fb = this.sFeedback.next();
      const run = this.sRun.next();
      let yL = 0, yR = 0;

      if (this.state === S.RECORDING) {
        const w = this.writePos;
        bufL[w] = xL;
        bufR[w] = xR;
        this._markPeak(w, xL, xR);
        this.writePos = w + 1;
        this.recLen = this.writePos;
        wrote = true;
        if (this.writePos >= this.capacity - GUARD) {
          this._closeLoop(S.PLAYING);
        }
      } else if (run > 0 && this.period > 0) {
        const period = this.period;
        const xf = this.xfade;
        const phase = this.phase;
        const r1 = this.loopStart + xf + phase;
        let sL = this._read(bufL, r1);
        let sR = this._read(bufR, r1);
        const fadeStart = period - xf;
        if (xf > 0 && phase >= fadeStart) {
          const t = (phase - fadeStart) / xf;
          const r2 = this.loopStart + (phase - fadeStart);
          const a = Math.cos(t * HALF_PI);
          const b = Math.sin(t * HALF_PI);
          sL = sL * a + this._read(bufL, r2) * b;
          sR = sR * a + this._read(bufR, r2) * b;
        }
        yL = sL * run;
        yR = sR * run;

        if (this.state === S.OVERDUB) {
          let w = Math.round(r1);
          if (w >= this.recLen) w = this.recLen - 1;
          bufL[w] = bufL[w] * fb + xL;
          bufR[w] = bufR[w] * fb + xR;
          this._markPeak(w, bufL[w], bufR[w]);
          wrote = true;
        }

        let next = phase + dir * Math.pow(2, speed);
        while (next >= period) next -= period;
        while (next < 0) next += period;
        this.phase = next;
      }

      outL[i] = yL + xL * mon;
      outR[i] = yR + xR * mon;
    }

    if (wrote) this.peaksVersion++;
  }
}
