// SORGENTE / Poly e Slice: 8 voci che leggono il buffer condiviso della traccia.
//   Poly  → riproduzione cromatica tra START ed END, ADSR, glide. Nota 60 = altezza originale.
//           Se END < START la regione viene letta al contrario.
//   Slice → il campione è diviso in 4–64 fette (uguali o da transienti); la nota 36 + k
//           suona la fetta k. One-shot (ignora il rilascio del tasto) oppure gate.
// Nessuna allocazione in process(): le voci sono create nel costruttore.

import { Smoother } from './smoother.js';
import { readHermite } from './sampleBuffer.js';
import { TransientAnalyzer } from './transients.js';

export const SAMPLER_PARAM = Object.freeze({
  POLY_START: 0, // 0..1
  POLY_END: 1, // 0..1
  POLY_ATTACK: 2, // ms
  POLY_DECAY: 3, // ms
  POLY_SUSTAIN: 4, // 0..1
  POLY_RELEASE: 5, // ms
  POLY_GLIDE: 6, // ms (≤ 1 = spento)
  POLY_TUNE: 7, // semitoni
  SLICE_COUNT: 8, // 4..64
  SLICE_DETECT: 9, // 0 = uguali, 1 = transienti
  SLICE_SENS: 10, // 0..1
  SLICE_TUNE: 11, // semitoni
  SLICE_ATTACK: 12, // ms
  SLICE_RELEASE: 13, // ms (in one-shot è la dissolvenza a fine fetta)
  SLICE_ONESHOT: 14, // 0/1
  SLICE_REVERSE: 15, // 0/1
});

export const SAMPLER_MODE = Object.freeze({ OFF: 0, POLY: 1, SLICE: 2 });
export const NUM_VOICES = 8;
export const ROOT_NOTE = 60;
export const SLICE_BASE_NOTE = 36;
export const MAX_SLICES = 64;

const STAGE_OFF = 0, STAGE_A = 1, STAGE_D = 2, STAGE_S = 3, STAGE_R = 4;
const EDGE_FADE_MS = 2; // dissolvenza minima alla fine della regione (evita click)
const STEAL_FADE_MS = 3;
const ANALYSIS_BUDGET = 65536; // campioni analizzati per blocco

class Voice {
  constructor() {
    this.stage = STAGE_OFF;
    this.note = -1;
    this.gate = false;
    this.oneShot = false;
    this.pos = 0;
    this.start = 0;
    this.end = 0;
    this.dir = 1;
    this.pitch = 0; // semitoni rispetto all'originale (prima del tune)
    this.targetPitch = 0;
    this.rate = 1; // 2^(pitch/12), aggiornato solo durante il glide
    this.env = 0;
    this.attackStep = 0;
    this.decayStep = 0;
    this.sustain = 1;
    this.releaseStep = 0;
    this.releaseAfterAttack = 0; // ms di rilascio da applicare quando l'attacco finisce (0 = nessuno)
    this.edgeFade = 1; // campioni di uscita per la dissolvenza a fine regione
    this.vel = 1;
    this.age = 0;
    this.slice = -1;
  }
}

function msToSamples(ms, sr) {
  return Math.max(1, ms * 0.001 * sr);
}

export class Sampler {
  constructor(sampleBuffer) {
    this.sb = sampleBuffer;
    this.sampleRate = 48000;
    this.mode = SAMPLER_MODE.OFF;
    this.voices = [];
    for (let i = 0; i < NUM_VOICES; i++) this.voices.push(new Voice());
    this.ageCounter = 0;
    this.lastPolyPitch = 0;
    this.havePolyPitch = false;

    // Poly
    this.polyStart = 0;
    this.polyEnd = 1;
    this.polyAttack = 5;
    this.polyDecay = 200;
    this.polySustain = 1;
    this.polyRelease = 200;
    this.polyGlide = 0;
    this.sPolyTune = new Smoother(0);

    // Slice
    this.sliceCount = 16;
    this.sliceDetect = 0;
    this.sliceSens = 0.5;
    this.sSliceTune = new Smoother(0);
    this.sliceAttack = 1;
    this.sliceRelease = 10;
    this.sliceOneShot = 1;
    this.sliceReverse = 0;

    this.analyzer = new TransientAnalyzer(MAX_SLICES);
    this.boundaries = new Int32Array(MAX_SLICES + 1);
    this.numSlices = 0;
    this.slicesVersion = 0;
    this._slicedContent = -1;
    this._slicedLength = -1;
    this._slicesDirty = true;
    this.lastSlice = -1;
  }

  setSmoothingMs(id, ms) {
    if (id === SAMPLER_PARAM.POLY_TUNE) this.sPolyTune.setTime(ms);
    else if (id === SAMPLER_PARAM.SLICE_TUNE) this.sSliceTune.setTime(ms);
  }

  prepare(sampleRate, maxBlockSize) {
    this.sampleRate = sampleRate;
    this.tuneRatio = new Float32Array(maxBlockSize);
    this.sPolyTune.prepare(sampleRate);
    this.sSliceTune.prepare(sampleRate);
    this.analyzer.prepare(this.sb.capacity);
    this.allNotesOff(true);
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.allNotesOff(false);
  }

  setParam(id, v) {
    const P = SAMPLER_PARAM;
    switch (id) {
      case P.POLY_START: this.polyStart = v; break;
      case P.POLY_END: this.polyEnd = v; break;
      case P.POLY_ATTACK: this.polyAttack = v; break;
      case P.POLY_DECAY: this.polyDecay = v; break;
      case P.POLY_SUSTAIN: this.polySustain = v; break;
      case P.POLY_RELEASE: this.polyRelease = v; break;
      case P.POLY_GLIDE: this.polyGlide = v; break;
      case P.POLY_TUNE: this.sPolyTune.setTarget(v); break;
      case P.SLICE_COUNT: {
        const c = Math.max(1, Math.min(MAX_SLICES, Math.round(v)));
        if (c !== this.sliceCount) { this.sliceCount = c; this._slicesDirty = true; }
        break;
      }
      case P.SLICE_DETECT: {
        const d = v >= 0.5 ? 1 : 0;
        if (d !== this.sliceDetect) { this.sliceDetect = d; this._slicesDirty = true; }
        break;
      }
      case P.SLICE_SENS:
        if (v !== this.sliceSens) { this.sliceSens = v; if (this.sliceDetect) this._slicesDirty = true; }
        break;
      case P.SLICE_TUNE: this.sSliceTune.setTarget(v); break;
      case P.SLICE_ATTACK: this.sliceAttack = v; break;
      case P.SLICE_RELEASE: this.sliceRelease = v; break;
      case P.SLICE_ONESHOT: this.sliceOneShot = v >= 0.5 ? 1 : 0; break;
      case P.SLICE_REVERSE: this.sliceReverse = v >= 0.5 ? 1 : 0; break;
      default: break;
    }
  }

  allNotesOff(hard) {
    for (const v of this.voices) {
      if (hard) { v.stage = STAGE_OFF; v.env = 0; v.note = -1; }
      else if (v.stage !== STAGE_OFF) this._release(v, STEAL_FADE_MS);
    }
  }

  _release(v, ms) {
    v.gate = false;
    v.releaseAfterAttack = 0;
    v.stage = STAGE_R;
    v.releaseStep = v.env / msToSamples(ms, this.sampleRate);
    if (v.releaseStep <= 0) v.releaseStep = 1;
  }

  _allocVoice() {
    let best = null;
    // 1) voce libera, 2) la più vecchia in rilascio, 3) la più vecchia in assoluto
    for (const v of this.voices) if (v.stage === STAGE_OFF) return v;
    for (const v of this.voices) if (v.stage === STAGE_R && (!best || v.age < best.age)) best = v;
    if (best) return best;
    for (const v of this.voices) if (!best || v.age < best.age) best = v;
    return best;
  }

  noteOn(note, velocity) {
    const len = this.sb.length;
    if (this.mode === SAMPLER_MODE.OFF || len < 2) return;
    const sr = this.sampleRate;
    const vel = Math.max(0, Math.min(1, velocity / 127));
    const v = this._allocVoice();
    v.note = note;
    v.gate = true;
    v.vel = vel;
    v.age = ++this.ageCounter;
    v.env = 0; // le voci rubate ripartono da zero: l'attacco minimo (1 ms) evita il click
    v.releaseAfterAttack = 0;

    if (this.mode === SAMPLER_MODE.POLY) {
      let a = Math.floor(this.polyStart * len);
      let b = Math.floor(this.polyEnd * len);
      v.dir = b >= a ? 1 : -1;
      if (b < a) { const t = a; a = b; b = t; }
      if (b - a < 64) b = Math.min(len, a + 64);
      v.start = a;
      v.end = b;
      v.pos = v.dir > 0 ? a : b - 1;
      v.oneShot = false;
      v.slice = -1;
      const target = note - ROOT_NOTE;
      v.targetPitch = target;
      v.pitch = this.polyGlide > 1 && this.havePolyPitch ? this.lastPolyPitch : target;
      v.rate = Math.pow(2, v.pitch / 12);
      this.lastPolyPitch = target;
      this.havePolyPitch = true;
      v.attackStep = 1 / msToSamples(Math.max(1, this.polyAttack), sr);
      v.sustain = this.polySustain;
      v.decayStep = (1 - v.sustain) / msToSamples(Math.max(1, this.polyDecay), sr);
      v.edgeFade = msToSamples(EDGE_FADE_MS, sr);
    } else {
      const k = note - SLICE_BASE_NOTE;
      if (k < 0 || k >= this.numSlices) { v.stage = STAGE_OFF; v.note = -1; return; }
      v.start = this.boundaries[k];
      v.end = Math.min(len, this.boundaries[k + 1]);
      if (v.end - v.start < 2) { v.stage = STAGE_OFF; v.note = -1; return; }
      v.dir = this.sliceReverse ? -1 : 1;
      v.pos = v.dir > 0 ? v.start : v.end - 1;
      v.oneShot = this.sliceOneShot === 1;
      v.slice = k;
      v.pitch = 0;
      v.targetPitch = 0;
      v.rate = 1;
      v.attackStep = 1 / msToSamples(Math.max(1, this.sliceAttack), sr);
      v.sustain = 1;
      v.decayStep = 0;
      v.edgeFade = msToSamples(Math.max(EDGE_FADE_MS, this.sliceRelease), sr);
      this.lastSlice = k;
      // Una fetta già in corso viene tagliata (comportamento da campionatore a pad).
      for (const o of this.voices) {
        if (o !== v && o.slice === k && o.stage !== STAGE_OFF && o.stage !== STAGE_R) this._release(o, STEAL_FADE_MS);
      }
    }
    v.stage = STAGE_A;
  }

  noteOff(note) {
    for (const v of this.voices) {
      if (v.note !== note || !v.gate || v.stage === STAGE_OFF) continue;
      if (v.oneShot) { v.gate = false; continue; }
      const ms = this.mode === SAMPLER_MODE.POLY ? this.polyRelease : this.sliceRelease;
      // Un tocco brevissimo (o note on/off nello stesso blocco) non deve essere muto:
      // l'attacco si completa e poi parte il rilascio.
      if (v.stage === STAGE_A) { v.gate = false; v.releaseAfterAttack = ms; continue; }
      this._release(v, ms);
    }
  }

  _updateSlices() {
    const sb = this.sb;
    const len = sb.length;
    const contentChanged = sb.contentId !== this._slicedContent || len !== this._slicedLength;
    if (this.analyzer.running) {
      if (contentChanged || this._slicesDirty) { this.analyzer.running = false; } else {
        if (this.analyzer.step(sb.L, sb.R, ANALYSIS_BUDGET)) this._adoptAnalysis();
        return;
      }
    }
    if (!contentChanged && !this._slicesDirty) return;
    // Durante registrazione o caricamento il contenuto cambia di continuo: aspetta.
    this._slicedContent = sb.contentId;
    this._slicedLength = len;
    this._slicesDirty = false;
    if (len < 2) {
      this.numSlices = 0;
      this.slicesVersion++;
      return;
    }
    if (this.sliceDetect) {
      this.analyzer.start(len, this.sliceCount, this.sliceSens);
      if (this.analyzer.step(sb.L, sb.R, ANALYSIS_BUDGET)) this._adoptAnalysis();
    } else {
      const n = this.sliceCount;
      for (let k = 0; k < n; k++) this.boundaries[k] = Math.floor((k * len) / n);
      this.boundaries[n] = len;
      this.numSlices = n;
      this.slicesVersion++;
    }
  }

  _adoptAnalysis() {
    const a = this.analyzer;
    this.numSlices = a.numSlices;
    for (let k = 0; k <= a.numSlices; k++) this.boundaries[k] = a.boundaries[k];
    this.slicesVersion++;
  }

  /** Somma l'uscita delle voci in outL/outR (non li azzera). */
  processAdd(outL, outR, n) {
    if (this.mode === SAMPLER_MODE.SLICE) this._updateSlices();
    const sb = this.sb;
    const len = sb.length;
    const L = sb.L, R = sb.R;
    const last = len - 1;
    const poly = this.mode === SAMPLER_MODE.POLY;
    const tuneS = poly ? this.sPolyTune : this.sSliceTune;
    let glideCoef = 1;
    if (poly && this.polyGlide > 1) glideCoef = 1 - Math.exp(-1 / (this.polyGlide * 0.001 * this.sampleRate));

    // Il tune è uguale per tutte le voci: rapporto calcolato una volta per campione.
    const tuneRatio = this.tuneRatio;
    for (let i = 0; i < n; i++) {
      const t = tuneS.next();
      tuneRatio[i] = t === 0 ? 1 : Math.pow(2, t / 12);
    }

    for (let vi = 0; vi < NUM_VOICES; vi++) {
      const v = this.voices[vi];
      if (v.stage === STAGE_OFF) continue;
      if (len < 2) { v.stage = STAGE_OFF; v.note = -1; continue; }
      const end = v.end > len ? len : v.end;
      for (let i = 0; i < n; i++) {
        // Inviluppo
        switch (v.stage) {
          case STAGE_A:
            v.env += v.attackStep;
            if (v.env >= 1) {
              v.env = 1;
              if (v.releaseAfterAttack > 0) this._release(v, v.releaseAfterAttack);
              else v.stage = v.decayStep > 0 ? STAGE_D : STAGE_S;
            }
            break;
          case STAGE_D:
            v.env -= v.decayStep;
            if (v.env <= v.sustain) { v.env = v.sustain; v.stage = STAGE_S; }
            break;
          case STAGE_R:
            v.env -= v.releaseStep;
            if (v.env <= 0) { v.env = 0; v.stage = STAGE_OFF; v.note = -1; }
            break;
          default:
            break;
        }
        if (v.stage === STAGE_OFF) break;

        // Altezza (glide in semitoni)
        if (v.pitch !== v.targetPitch) {
          const d = v.targetPitch - v.pitch;
          v.pitch = d < 1e-4 && d > -1e-4 ? v.targetPitch : v.pitch + d * glideCoef;
          v.rate = Math.pow(2, v.pitch / 12);
        }
        const step = v.rate * tuneRatio[i];

        // Dissolvenza in prossimità della fine della regione
        const remaining = v.dir > 0 ? end - 1 - v.pos : v.pos - v.start;
        let edge = remaining / (step * v.edgeFade);
        if (edge > 1) edge = 1;
        else if (edge < 0) edge = 0;

        const g = v.env * v.vel * edge;
        outL[i] += readHermite(L, v.pos, last) * g;
        outR[i] += readHermite(R, v.pos, last) * g;

        v.pos += step * v.dir;
        if (v.dir > 0 ? v.pos >= end - 1 : v.pos <= v.start) {
          v.stage = STAGE_OFF;
          v.note = -1;
          v.env = 0;
          break;
        }
      }
    }
  }

  /** Posizione della voce i per la UI (−1 se spenta). */
  voicePosition(i) {
    const v = this.voices[i];
    return v.stage === STAGE_OFF ? -1 : v.pos;
  }
}
