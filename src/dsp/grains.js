// GRANI: granulatore "live" a 64 grani. L'uscita della sorgente viene scritta di continuo in
// un buffer circolare di 8 s; i grani leggono da lì a una distanza (POSIZIONE + SPRAY) dalla
// testina di scrittura. FREEZE ferma la scrittura: i grani esplorano il momento congelato.
//
// Vincolo di sicurezza: un grano non deve mai superare la testina di scrittura (leggerebbe
// dati vecchi di 8 s → click) né uscire dal materiale valido. La distanza iniziale D e, se
// serve, la durata del grano vengono adattate:
//   avanti  (rapporto r): D ≥ (r − w)·len + margine     (w = 1 se si scrive, 0 se freeze)
//   indietro:             D + (r + w)·len ≤ materiale disponibile
//
// Stato dei grani in array paralleli (struttura facile da tradurre in C++), inviluppi da
// tabella, lettura con interpolazione lineare. Nessuna allocazione in process().

import { Smoother } from './smoother.js';

export const GRAIN_PARAM = Object.freeze({
  ON: 0, // 0/1
  POSITION: 1, // 0..1 della lunghezza del buffer (0 = adesso)
  SIZE: 2, // ms, 5..1000
  DENSITY: 3, // grani al secondo
  SPRAY: 4, // 0..1, distanza casuale aggiunta alla posizione
  PITCH: 5, // semitoni
  PITCH_RAND: 6, // semitoni, ampiezza della variazione casuale (±)
  SPREAD: 7, // 0..1, pan casuale per grano
  MIX: 8, // 0..1 dry/wet
  REVERSE: 9, // 0..1, probabilità che un grano sia al contrario
  SHAPE: 10, // GRAIN_SHAPE
  FREEZE: 11, // 0/1
});

export const GRAIN_SHAPE = Object.freeze({ HANN: 0, TRAPEZOID: 1, PERCUSSIVE: 2 });
export const MAX_GRAINS = 64;
export const GRAIN_BUFFER_SECONDS = 8;
export const GRAIN_PEAK_BINS = 128; // panoramica del buffer circolare per la UI

const TABLE = 1024;
const MARGIN = 4;
const MIN_GRAIN = 16; // campioni
const RELEASE_MS = 5; // chiusura rapida dei grani resi non sicuri da un cambio di FREEZE
const SQRT2 = Math.SQRT2;
const QUARTER_PI = Math.PI / 4;

function buildTables() {
  const t = new Float32Array(3 * (TABLE + 1));
  for (let i = 0; i <= TABLE; i++) {
    const x = i / TABLE;
    t[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * x); // Hann
    t[TABLE + 1 + i] = x < 0.1 ? x / 0.1 : x > 0.9 ? (1 - x) / 0.1 : 1; // trapezio
    t[2 * (TABLE + 1) + i] = x < 0.02 ? x / 0.02 : Math.pow(1 - (x - 0.02) / 0.98, 3); // percussivo
  }
  return t;
}

export class GrainCloud {
  constructor(bufferSeconds = GRAIN_BUFFER_SECONDS) {
    this.bufferSeconds = bufferSeconds;
    this.sampleRate = 0;
    this.bufLen = 0;
    this.bufL = null;
    this.bufR = null;
    this.writePos = 0;
    this.filled = 0;
    this.tables = buildTables();

    // Grani (array paralleli)
    this.gActive = new Uint8Array(MAX_GRAINS);
    this.gPos = new Float64Array(MAX_GRAINS);
    this.gStep = new Float64Array(MAX_GRAINS);
    this.gAge = new Int32Array(MAX_GRAINS);
    this.gLen = new Int32Array(MAX_GRAINS);
    this.gStart = new Int32Array(MAX_GRAINS); // offset nel blocco in cui nasce
    this.gShape = new Uint8Array(MAX_GRAINS);
    this.gGainL = new Float32Array(MAX_GRAINS);
    this.gGainR = new Float32Array(MAX_GRAINS);
    this.gPitch = new Float32Array(MAX_GRAINS); // semitoni, per la UI
    this.gRel = new Int32Array(MAX_GRAINS); // >0: dissolvenza rapida di chiusura in corso
    this.releaseLen = 1;
    this.expectedOverlap = 1;
    this._freezeChanged = 0;
    this._filledStart = 0;
    this.activeCount = 0;

    // Parametri
    this.on = 0;
    this.position = 0.1;
    this.sizeMs = 120;
    this.density = 20;
    this.spray = 0.05;
    this.pitch = 0;
    this.pitchRand = 0;
    this.spread = 0.5;
    this.reverseProb = 0;
    this.shape = GRAIN_SHAPE.HANN;
    this.freeze = 0;
    this.sMix = new Smoother(0.5);
    this.sOn = new Smoother(0);
    this.sNorm = new Smoother(1);

    this.spawnPhase = 1; // il primo grano nasce subito
    this.seed = 0x9e3779b9;
    this.wetL = null;
    this.wetR = null;
    this.peaks = new Float32Array(GRAIN_PEAK_BINS);
    this.peakBinSize = 1;
    this._lastPeakBin = -1;
  }

  setSmoothingMs(id, ms) {
    if (id === GRAIN_PARAM.MIX) this.sMix.setTime(ms);
  }

  prepare(sampleRate, maxBlockSize) {
    if (sampleRate !== this.sampleRate) {
      this.sampleRate = sampleRate;
      this.bufLen = Math.ceil(this.bufferSeconds * sampleRate);
      this.bufL = new Float32Array(this.bufLen);
      this.bufR = new Float32Array(this.bufLen);
      this.peakBinSize = Math.ceil(this.bufLen / GRAIN_PEAK_BINS);
    }
    if (!this.wetL || this.wetL.length < maxBlockSize) {
      this.wetL = new Float32Array(maxBlockSize);
      this.wetR = new Float32Array(maxBlockSize);
    }
    this.sMix.prepare(sampleRate);
    this.sOn.prepare(sampleRate);
    this.sOn.setTime(10);
    this.sNorm.prepare(sampleRate);
    this.sNorm.setTime(50);
    this.releaseLen = Math.max(1, Math.round(RELEASE_MS * 0.001 * sampleRate));
    this.reset();
  }

  reset() {
    this.gActive.fill(0);
    this.gRel.fill(0);
    this.activeCount = 0;
    this.writePos = 0;
    this.filled = 0;
    if (this.bufL) { this.bufL.fill(0); this.bufR.fill(0); }
    this.peaks.fill(0);
    this._lastPeakBin = -1;
  }

  setSeed(seed) {
    this.seed = (seed >>> 0) || 1;
  }

  _rand() {
    // xorshift32: deterministico e identico in C++.
    let x = this.seed;
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    this.seed = x;
    return x / 4294967296;
  }

  setParam(id, v) {
    const P = GRAIN_PARAM;
    switch (id) {
      case P.ON: this.on = v >= 0.5 ? 1 : 0; this.sOn.setTarget(this.on); break;
      case P.POSITION: this.position = v; break;
      case P.SIZE: this.sizeMs = v; this._updateNorm(); break;
      case P.DENSITY: this.density = v; this._updateNorm(); break;
      case P.SPRAY: this.spray = v; break;
      case P.PITCH: this.pitch = v; break;
      case P.PITCH_RAND: this.pitchRand = v; break;
      case P.SPREAD: this.spread = v; break;
      case P.MIX: this.sMix.setTarget(v); break;
      case P.REVERSE: this.reverseProb = v; break;
      case P.SHAPE: this.shape = Math.max(0, Math.min(2, Math.round(v))); break;
      case P.FREEZE: {
        const f = v >= 0.5 ? 1 : 0;
        if (f !== this.freeze) { this.freeze = f; this._freezeChanged = 1; }
        break;
      }
      default: break;
    }
  }

  // Grani sovrapposti si sommano: compensa con 1/√(sovrapposizione). La sovrapposizione
  // attesa (densità × durata) vale a regime; il conteggio reale (in process) copre le
  // transizioni, es. grani lunghi ancora in corso dopo aver accorciato DIMENSIONE.
  _updateNorm() {
    this.expectedOverlap = this.density * this.sizeMs * 0.001;
  }

  // FREEZE cambia la velocità della testina: un grano pianificato con l'altra velocità
  // potrebbe raggiungerla o finire su materiale sovrascritto. Quelli a rischio chiudono
  // con una dissolvenza rapida invece di essere troncati.
  _onFreezeChanged() {
    const w = this.freeze ? 0 : 1;
    const bufLen = this.bufLen;
    for (let g = 0; g < MAX_GRAINS; g++) {
      if (!this.gActive[g] || this.gRel[g] > 0) continue;
      let d = this.writePos - this.gPos[g];
      if (d < 0) d += bufLen;
      const remaining = this.gLen[g] - this.gAge[g];
      const k = this.gStep[g] - w; // >0 si avvicina alla testina, <0 si allontana
      const dEnd = d - k * remaining;
      if (dEnd < MARGIN || dEnd > this.filled - MARGIN) this.gRel[g] = this.releaseLen;
    }
  }

  _spawn(offset) {
    let g = -1;
    for (let k = 0; k < MAX_GRAINS; k++) if (!this.gActive[k]) { g = k; break; }
    if (g < 0) return;
    // Materiale valido all'istante del campione `offset` (non a fine blocco): così la
    // geometria non dipende dalla dimensione del blocco.
    let filledNow = this.filled;
    if (!this.freeze) {
      filledNow = this._filledStart + offset + 1;
      if (filledNow > this.bufLen) filledNow = this.bufLen;
    }
    const avail = filledNow - MARGIN;
    if (avail < 2 * MIN_GRAIN) return;

    let len = Math.round(this.sizeMs * 0.001 * this.sampleRate);
    if (len < MIN_GRAIN) len = MIN_GRAIN;
    const semis = this.pitch + (this._rand() * 2 - 1) * this.pitchRand;
    const r = Math.pow(2, semis / 12);
    const rev = this._rand() < this.reverseProb;
    const w = this.freeze ? 0 : 1;
    // POSIZIONE/SPRAY sono frazioni dell'intero buffer (8 s), non del materiale già
    // scritto: la manopola indica sempre lo stesso tempo. Nei primi secondi si limita ad avail.
    let D = (this.position + this._rand() * this.spray) * (this.bufLen - MARGIN);

    if (!rev) {
      const k = r - w; // velocità con cui il grano si avvicina alla testina
      if (k > 0) {
        if (k * len + MARGIN > avail) len = Math.floor((avail - MARGIN) / k);
        const minD = k * len + MARGIN;
        if (D < minD) D = minD;
        if (D > avail) D = avail;
      } else {
        // Pitch sotto la velocità di scrittura: il grano scivola verso il materiale più
        // vecchio, che la testina sta per sovrascrivere. Stesso vincolo del reverse.
        const kk = -k;
        if (MARGIN + kk * len > avail) len = Math.floor((avail - MARGIN) / kk);
        const maxD = avail - kk * len;
        if (D > maxD) D = maxD;
      }
      if (D < MARGIN) D = MARGIN;
    } else {
      const k = r + w; // velocità con cui il grano si allontana verso il materiale più vecchio
      if (MARGIN + k * len > avail) len = Math.floor((avail - MARGIN) / k);
      const maxD = avail - k * len;
      if (D > maxD) D = maxD;
      if (D < MARGIN) D = MARGIN;
    }
    if (len < MIN_GRAIN) return;

    const bufLen = this.bufLen;
    const head = this.freeze ? this.writePos : this._blockStart + offset;
    let pos = head - D;
    pos -= Math.floor(pos / bufLen) * bufLen;

    const pan = (this._rand() * 2 - 1) * this.spread;
    const a = (pan + 1) * QUARTER_PI;
    this.gActive[g] = 1;
    this.gPos[g] = pos;
    this.gStep[g] = rev ? -r : r;
    this.gAge[g] = 0;
    this.gLen[g] = len;
    this.gStart[g] = offset;
    this.gShape[g] = this.shape;
    this.gGainL[g] = Math.cos(a) * SQRT2;
    this.gGainR[g] = Math.sin(a) * SQRT2;
    this.gPitch[g] = semis;
    this.gRel[g] = 0;
    this.activeCount++;
  }

  _markPeak(w, l, r) {
    const bin = (w / this.peakBinSize) | 0;
    if (bin !== this._lastPeakBin) { this.peaks[bin] = 0; this._lastPeakBin = bin; }
    const a = l < 0 ? -l : l, b = r < 0 ? -r : r;
    const m = a > b ? a : b;
    if (m > this.peaks[bin]) this.peaks[bin] = m;
  }

  /** Supporta l'elaborazione in-place (outL === inL). */
  process(inL, inR, outL, outR, n) {
    const bufL = this.bufL, bufR = this.bufR, bufLen = this.bufLen;

    // 1) Scrittura dell'ingresso (anche a GRANI spenti: riaccendendoli c'è già materiale).
    if (this._freezeChanged) { this._freezeChanged = 0; this._onFreezeChanged(); }
    this._blockStart = this.writePos;
    this._filledStart = this.filled;
    if (!this.freeze) {
      let w = this.writePos;
      for (let i = 0; i < n; i++) {
        const l = inL[i], r = inR[i];
        bufL[w] = l; bufR[w] = r;
        this._markPeak(w, l, r);
        if (++w >= bufLen) w = 0;
      }
      this.writePos = w;
      this.filled = Math.min(bufLen, this.filled + n);
    }

    // 2) Bypass totale: spento, dissolvenza finita e nessun grano attivo.
    if (this.sOn.current === 0 && this.sOn.target === 0 && this.activeCount === 0) {
      if (outL !== inL) for (let i = 0; i < n; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }

    // 3) Nascita dei grani nel blocco
    if (this.on) {
      const inc = this.density / this.sampleRate;
      let ph = this.spawnPhase;
      for (let i = 0; i < n; i++) {
        ph += inc;
        if (ph >= 1) { ph -= 1; this._spawn(i); }
      }
      this.spawnPhase = ph;
    }

    // 4) Rendering dei grani
    const wetL = this.wetL, wetR = this.wetR;
    for (let i = 0; i < n; i++) { wetL[i] = 0; wetR[i] = 0; }
    const tables = this.tables;
    for (let g = 0; g < MAX_GRAINS; g++) {
      if (!this.gActive[g]) continue;
      let pos = this.gPos[g];
      const step = this.gStep[g];
      let age = this.gAge[g];
      const len = this.gLen[g];
      const tInc = TABLE / len;
      const tBase = this.gShape[g] * (TABLE + 1);
      const gl = this.gGainL[g], gr = this.gGainR[g];
      let rel = this.gRel[g];
      const relInv = 1 / this.releaseLen;
      let done = false;
      for (let i = this.gStart[g]; i < n; i++) {
        const tp = age * tInc;
        const ti = tp | 0;
        const e0 = tables[tBase + ti];
        let env = e0 + (tables[tBase + ti + 1] - e0) * (tp - ti);
        if (rel > 0) {
          env *= rel * relInv;
          if (--rel === 0) age = len - 1; // chiude a questo campione
        }
        const p0 = pos | 0;
        const f = pos - p0;
        const p1 = p0 + 1 < bufLen ? p0 + 1 : 0;
        const l0 = bufL[p0], r0 = bufR[p0];
        wetL[i] += (l0 + (bufL[p1] - l0) * f) * env * gl;
        wetR[i] += (r0 + (bufR[p1] - r0) * f) * env * gr;
        pos += step;
        if (pos >= bufLen) pos -= bufLen;
        else if (pos < 0) pos += bufLen;
        if (++age >= len) { done = true; break; }
      }
      this.gStart[g] = 0;
      if (done) { this.gActive[g] = 0; this.gRel[g] = 0; this.activeCount--; }
      else { this.gPos[g] = pos; this.gAge[g] = age; this.gRel[g] = rel; }
    }

    // 5) Miscelazione dry/wet
    let ov = this.expectedOverlap;
    if (this.activeCount > ov) ov = this.activeCount;
    this.sNorm.setTarget(1 / Math.sqrt(ov > 1 ? ov : 1));
    for (let i = 0; i < n; i++) {
      const m = this.sMix.next() * this.sOn.next();
      const norm = this.sNorm.next();
      const dl = inL[i], dr = inR[i];
      outL[i] = dl + (wetL[i] * norm - dl) * m;
      outR[i] = dr + (wetR[i] * norm - dr) * m;
    }
  }

  /** Distanza dalla testina (0..1 del buffer) del grano g, per la UI; −1 se spento. */
  grainDelay(g) {
    if (!this.gActive[g]) return -1;
    let d = this.writePos - this.gPos[g];
    if (d < 0) d += this.bufLen;
    return d / this.bufLen;
  }

  grainPhase(g) {
    return this.gActive[g] ? this.gAge[g] / this.gLen[g] : 0;
  }

  /** Distanza dalla testina (0..1) del centro del bin b della panoramica. */
  binDelay(b) {
    let d = this.writePos - (b + 0.5) * this.peakBinSize;
    if (d < 0) d += this.bufLen;
    return d / this.bufLen;
  }
}
