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
import { SampleBuffer, readHermite, PEAK_BIN_SHIFT } from './sampleBuffer.js';

export { PEAK_BIN_SHIFT };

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
  LOADING: 5,
});

export const TAPE_CMD = Object.freeze({
  REC: 0,
  PLAY: 1,
  STOP: 2,
  CLEAR: 3,
});

const RUN_FADE_MS = 5;
const HALF_PI = Math.PI * 0.5;
const LOAD_CHUNK = 32768; // campioni copiati per blocco durante il caricamento di un file

function dbToGain(db) {
  return Math.pow(10, db / 20);
}

export class TapeLooper {
  constructor(sampleBufferOrSeconds = 60) {
    this.sb = sampleBufferOrSeconds instanceof SampleBuffer
      ? sampleBufferOrSeconds
      : new SampleBuffer(sampleBufferOrSeconds);
    this.sampleRate = 0;

    this.state = TAPE_STATE.EMPTY;
    this.writePos = 0;
    this.phase = 0;
    this.playbackEnabled = true;

    // Caricamento esterno (file): sorgenti e cursore
    this.loadL = null;
    this.loadR = null;
    this.loadLen = 0;
    this.loadPos = 0;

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

  // Accesso comodo (e usato dai test) ai dati del buffer condiviso.
  get recLen() { return this.sb.length; }
  set recLen(v) { this.sb.length = v; }
  get bufL() { return this.sb.L; }
  get bufR() { return this.sb.R; }
  get capacity() { return this.sb.capacity; }
  get peaks() { return this.sb.peaks; }
  get peaksVersion() { return this.sb.version; }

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
    this.sampleRate = sampleRate;
    this.sb.prepare(sampleRate);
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

  /** In modalità Poly/Slice il nastro registra ma non riproduce. */
  setPlaybackEnabled(on) {
    this.playbackEnabled = on;
    if (!on && (this.state === TAPE_STATE.PLAYING || this.state === TAPE_STATE.OVERDUB)) {
      this.state = TAPE_STATE.STOPPED;
    }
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
    if (this.state === S.LOADING) return;
    const play = this.playbackEnabled;
    switch (cmd) {
      case TAPE_CMD.REC:
        if (this.state === S.EMPTY) {
          this.writePos = 0;
          this.sb.length = 0;
          this.sb.resetPeakCursor();
          this.state = S.RECORDING;
        } else if (this.state === S.RECORDING) {
          this._closeLoop(play ? S.PLAYING : S.STOPPED);
        } else if (this.state === S.PLAYING) {
          this.state = S.OVERDUB;
        } else if (this.state === S.OVERDUB) {
          this.state = S.PLAYING;
        } else if (this.state === S.STOPPED) {
          if (play) {
            this._rewind();
            this.state = S.OVERDUB;
          } else {
            // In Poly/Slice REC sostituisce il campione con una nuova registrazione.
            this.writePos = 0;
            this.sb.length = 0;
            this.sb.resetPeakCursor();
            this._updateRegion();
            this.state = S.RECORDING;
          }
        }
        break;
      case TAPE_CMD.PLAY:
        if (this.state === S.RECORDING) this._closeLoop(play ? S.PLAYING : S.STOPPED);
        else if (play && this.state === S.STOPPED) { this._rewind(); this.state = S.PLAYING; }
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
    if (this.sb.peaks && this.sb.length > 0) this.sb.clearPeaks(0, this.sb.length);
    this.state = TAPE_STATE.EMPTY;
    this.sb.length = 0;
    this.writePos = 0;
    this.phase = 0;
    this.loadL = null;
    this.loadR = null;
    this.sb.resetPeakCursor();
    this.sRun.reset(0);
    this._updateRegion();
    this.sb.version++;
    this.sb.contentId++;
  }

  /**
   * Avvia la copia di un campione esterno (già al sample rate del motore). La copia
   * avviene a pezzi dentro process() per non bloccare il thread audio. I riferimenti
   * vengono solo trattenuti: nessuna allocazione.
   */
  beginLoad(L, R, length) {
    const len = Math.min(length, this.sb.maxLength, L.length, R.length);
    if (this.sb.length > 0) this.sb.clearPeaks(0, this.sb.length);
    this.loadL = L;
    this.loadR = R;
    this.loadLen = len;
    this.loadPos = 0;
    this.sb.length = 0;
    this.sb.resetPeakCursor();
    this.sRun.reset(0);
    this._updateRegion();
    this.state = TAPE_STATE.LOADING;
    this.sb.contentId++;
  }

  get loadProgress() {
    return this.state === TAPE_STATE.LOADING && this.loadLen > 0 ? this.loadPos / this.loadLen : 0;
  }

  _stepLoad() {
    const sb = this.sb;
    const srcL = this.loadL, srcR = this.loadR;
    const end = Math.min(this.loadLen, this.loadPos + LOAD_CHUNK);
    for (let i = this.loadPos; i < end; i++) {
      const l = srcL[i];
      const r = srcR[i];
      sb.L[i] = l;
      sb.R[i] = r;
      sb.markPeak(i, l, r);
    }
    this.loadPos = end;
    sb.version++;
    if (end >= this.loadLen) {
      this.loadL = null;
      this.loadR = null;
      this.writePos = end;
      sb.length = end;
      if (end < 2) {
        this.clear();
        return;
      }
      this._updateRegion();
      this._rewind();
      this.state = TAPE_STATE.STOPPED;
      sb.contentId++;
    }
  }

  _rewind() {
    this.phase = this.reverse ? Math.max(0, this.period - 1) : 0;
  }

  _closeLoop(nextState) {
    const sb = this.sb;
    let len = this.writePos;
    if (this.quantize && len > 0) {
      const bar = (240 / this.bpm) * this.sampleRate; // 4 battiti
      let bars = Math.max(1, Math.round(len / bar));
      const maxLen = sb.maxLength;
      while (bars > 1 && Math.round(bars * bar) > maxLen) bars--;
      const q = Math.min(maxLen, Math.round(bars * bar));
      if (q > len) {
        sb.L.fill(0, len, q);
        sb.R.fill(0, len, q);
        sb.clearPeaks(len + (1 << PEAK_BIN_SHIFT), q);
      }
      len = q;
    }
    sb.length = len;
    if (len < 2) {
      this.clear();
      return;
    }
    this._updateRegion();
    this._rewind();
    this.state = nextState;
    sb.version++;
    sb.contentId++;
  }

  _updateRegion() {
    const recLen = this.sb.length;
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

  /** Posizione della testina di lettura (assoluta, in campioni) per la UI. */
  playhead() {
    if (this.state === TAPE_STATE.RECORDING) return this.writePos;
    if (this.period <= 0) return 0;
    const fadeStart = this.period - this.xfade;
    if (this.xfade > 0 && this.phase >= fadeStart + this.xfade * 0.5) {
      return this.loopStart + (this.phase - fadeStart);
    }
    return this.loopStart + this.xfade + this.phase;
  }

  process(inL, inR, outL, outR, n) {
    const S = TAPE_STATE;
    const sb = this.sb;
    if (this.state === S.LOADING) this._stepLoad();
    const bufL = sb.L, bufR = sb.R;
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
        sb.markPeak(w, xL, xR);
        this.writePos = w + 1;
        sb.length = this.writePos;
        wrote = true;
        if (this.writePos >= sb.maxLength) {
          this._closeLoop(this.playbackEnabled ? S.PLAYING : S.STOPPED);
        }
      } else if (run > 0 && this.period > 0) {
        const last = sb.length - 1;
        const period = this.period;
        const xf = this.xfade;
        const phase = this.phase;
        const r1 = this.loopStart + xf + phase;
        let sL = readHermite(bufL, r1, last);
        let sR = readHermite(bufR, r1, last);
        const fadeStart = period - xf;
        if (xf > 0 && phase >= fadeStart) {
          const t = (phase - fadeStart) / xf;
          const r2 = this.loopStart + (phase - fadeStart);
          const a = Math.cos(t * HALF_PI);
          const b = Math.sin(t * HALF_PI);
          sL = sL * a + readHermite(bufL, r2, last) * b;
          sR = sR * a + readHermite(bufR, r2, last) * b;
        }
        yL = sL * run;
        yR = sR * run;

        if (this.state === S.OVERDUB) {
          let w = Math.round(r1);
          if (w > last) w = last;
          bufL[w] = bufL[w] * fb + xL;
          bufR[w] = bufR[w] * fb + xR;
          sb.markPeak(w, bufL[w], bufR[w]);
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

    if (wrote) sb.version++;
  }
}
