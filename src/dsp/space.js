// SPAZIO: delay stereo / ping-pong → riverbero FDN a 8 linee, in serie.
//
// Delay: tempo libero (ms) o sincronizzato (divisioni del BPM); nel loop di feedback un
// pitch shifter (±12 st), un filtro di tono bipolare (scuro ← 0 → sottile) e un soft clip,
// quindi feedback al 100 % resta stabile.
// Riverbero: 8 linee con matrice di Hadamard, smorzamento per linea, modulazione lenta
// delle lunghezze e shimmer (+12 st reiniettato nell'ingresso).
// FREEZE: ingresso a zero per entrambi, feedback del delay a 1 e riverbero senza perdite.
// Con MIX a 0 (assestato) un effetto è saltato e le sue linee vengono svuotate a pezzi.

import { Smoother } from './smoother.js';
import { PitchShifter } from './pitchShifter.js';

export const SPACE_PARAM = Object.freeze({
  DLY_TIME: 0, // ms (libero)
  DLY_DIV: 1, // indice in DELAY_DIVISIONS (sincronizzato)
  DLY_SYNC: 2, // 0/1
  DLY_FEEDBACK: 3, // 0..1
  DLY_PITCH: 4, // semitoni −12..+12
  DLY_TONE: 5, // −1..+1
  DLY_PINGPONG: 6, // 0/1
  DLY_MIX: 7, // 0..1
  REV_SIZE: 8, // 0..1
  REV_DECAY: 9, // RT60 ms
  REV_DAMP: 10, // 0..1
  REV_MOD: 11, // 0..1
  REV_SHIMMER: 12, // 0..1
  REV_MIX: 13, // 0..1
  FREEZE: 14, // 0/1
});

/** Divisioni in quarti (beat). */
export const DELAY_DIVISIONS = Object.freeze([
  { name: '1/32', beats: 0.125 }, { name: '1/16T', beats: 1 / 6 }, { name: '1/32D', beats: 0.1875 },
  { name: '1/16', beats: 0.25 }, { name: '1/8T', beats: 1 / 3 }, { name: '1/16D', beats: 0.375 },
  { name: '1/8', beats: 0.5 }, { name: '1/4T', beats: 2 / 3 }, { name: '1/8D', beats: 0.75 },
  { name: '1/4', beats: 1 }, { name: '1/2T', beats: 4 / 3 }, { name: '1/4D', beats: 1.5 },
  { name: '1/2', beats: 2 }, { name: '1/1T', beats: 8 / 3 }, { name: '1/2D', beats: 3 },
  { name: '1/1', beats: 4 },
]);

export const DELAY_MAX_SECONDS = 6.1; // 1/1 a 40 BPM
const DELAY_TIME_SMOOTH_MS = 120; // il cambio di tempo "scivola" come un nastro
const DENORMAL = 1e-15;
const CLEAR_CHUNK = 8192;

// Lunghezze base delle linee del riverbero (ms), mutuamente prime in campioni a 48 kHz
const FDN_BASE_MS = [31.7, 37.3, 41.9, 47.3, 53.9, 61.1, 67.3, 76.1];
const FDN_N = 8;
const FDN_SIZE_MIN = 0.3, FDN_SIZE_MAX = 2.2;
const FDN_MOD_MS = 1.2; // profondità massima della modulazione
const FDN_MOD_HZ = [0.31, 0.37, 0.43, 0.53, 0.59, 0.67, 0.73, 0.83];
const AP_MS = [4.77, 3.59, 2.53, 1.73]; // diffusori d'ingresso (allpass in serie)
const AP_G = 0.6;
const SHIMMER_GAIN = 0.25;

// Approssimazione razionale di tanh (esatta a ±3, dove vale ±1): economica e portabile.
function softClip(x) {
  if (x > 3) return 1;
  if (x < -3) return -1;
  return x * (27 + x * x) / (27 + 9 * x * x);
}

export class SpaceStage {
  constructor() {
    this.sampleRate = 48000;
    this.bpm = 120;
    // Delay
    this.dSize = 0;
    this.dL = null; this.dR = null;
    this.dW = 0;
    this.timeMs = 375;
    this.div = 6;
    this.sync = 0;
    this.pingpong = 0;
    this.sTime = new Smoother(0); // campioni
    this.sFb = new Smoother(0.4);
    this.sDlyMix = new Smoother(0);
    this.sTone = new Smoother(0);
    this.dlyMix = 0;
    this.pitch = 0;
    this.psL = new PitchShifter();
    this.psR = new PitchShifter();
    this.sPitchAmt = new Smoother(0);
    this.lpL = 0; this.lpR = 0; this.hpL = 0; this.hpR = 0;
    this.dDirty = 0; // le linee contengono materiale da svuotare
    this.dClearPos = 0;

    // Riverbero
    this.lines = [];
    this.lineLen = new Int32Array(FDN_N); // capacità
    this.lineW = new Int32Array(FDN_N);
    this.lineBase = new Float64Array(FDN_N); // lunghezza a size 1, in campioni
    this.lineDamp = new Float64Array(FDN_N);
    this.lineOut = new Float64Array(FDN_N);
    this.lfoPh = new Float64Array(FDN_N);
    this.lfoInc = new Float64Array(FDN_N);
    this.aps = [];
    this.apLen = new Int32Array(AP_MS.length * 2);
    this.apW = new Int32Array(AP_MS.length * 2);
    this.sSize = new Smoother(0.5);
    this.decayMs = 2500;
    this.sDamp = new Smoother(0.4);
    this.sMod = new Smoother(0.3);
    this.sShimmer = new Smoother(0);
    this.sRevMix = new Smoother(0);
    this.revMix = 0;
    this.shL = new PitchShifter();
    this.shR = new PitchShifter();
    this.shimFbL = 0; this.shimFbR = 0;
    this.rDirty = 0;
    this.rClearPos = 0;
    this.gains = new Float64Array(FDN_N);

    this.freeze = 0;
    this.sFreeze = new Smoother(0);
    this.frz = null; // valori del freeze per il blocco, condivisi da delay e riverbero
  }

  setSmoothingMs(id, ms) {
    const P = SPACE_PARAM;
    switch (id) {
      case P.DLY_FEEDBACK: this.sFb.setTime(ms); break;
      case P.DLY_MIX: this.sDlyMix.setTime(ms); break;
      case P.DLY_TONE: this.sTone.setTime(ms); break;
      case P.REV_SIZE: this.sSize.setTime(ms); break;
      case P.REV_DAMP: this.sDamp.setTime(ms); break;
      case P.REV_MOD: this.sMod.setTime(ms); break;
      case P.REV_SHIMMER: this.sShimmer.setTime(ms); break;
      case P.REV_MIX: this.sRevMix.setTime(ms); break;
      default: break;
    }
  }

  prepare(sampleRate, maxBlockSize) {
    const sr = sampleRate;
    if (!this.frz || this.frz.length < maxBlockSize) this.frz = new Float32Array(maxBlockSize);
    if (sr !== this.sampleRate || !this.dL) {
      this.sampleRate = sr;
      this.dSize = Math.ceil(DELAY_MAX_SECONDS * sr) + 4;
      this.dL = new Float32Array(this.dSize);
      this.dR = new Float32Array(this.dSize);
      this.lines = [];
      for (let k = 0; k < FDN_N; k++) {
        this.lineBase[k] = FDN_BASE_MS[k] * 0.001 * sr;
        const cap = Math.ceil(this.lineBase[k] * FDN_SIZE_MAX + FDN_MOD_MS * 0.001 * sr) + 4;
        this.lineLen[k] = cap;
        this.lines.push(new Float32Array(cap));
        this.lfoInc[k] = FDN_MOD_HZ[k] / sr;
        this.lfoPh[k] = k / FDN_N;
      }
      this.aps = [];
      for (let c = 0; c < 2; c++) {
        for (let j = 0; j < AP_MS.length; j++) {
          // Canale destro con lunghezze leggermente diverse: decorrelazione
          const len = Math.round(AP_MS[j] * (c ? 1.13 : 1) * 0.001 * sr);
          this.apLen[c * AP_MS.length + j] = len;
          this.aps.push(new Float32Array(len));
        }
      }
    }
    for (const s of [this.sTime, this.sFb, this.sDlyMix, this.sTone, this.sPitchAmt, this.sSize,
      this.sDamp, this.sMod, this.sShimmer, this.sRevMix, this.sFreeze]) s.prepare(sr);
    this.sTime.setTime(DELAY_TIME_SMOOTH_MS);
    this.sPitchAmt.setTime(20);
    this.sFreeze.setTime(20);
    this.psL.prepare(sr); this.psR.prepare(sr);
    this.shL.prepare(sr); this.shR.prepare(sr);
    this.shL.setRatio(2); this.shR.setRatio(2);
    this.sTime.reset(this._delaySamples());
    this.reset();
  }

  reset() {
    if (this.dL) { this.dL.fill(0); this.dR.fill(0); }
    for (const l of this.lines) l.fill(0);
    for (const a of this.aps) a.fill(0);
    this.lineW.fill(0); this.apW.fill(0); this.lineOut.fill(0);
    this.dW = 0;
    this.lpL = this.lpR = this.hpL = this.hpR = 0;
    this.shimFbL = this.shimFbR = 0;
    this.dDirty = 0; this.rDirty = 0;
    this.dClearPos = 0; this.rClearPos = 0;
    this.psL.reset(); this.psR.reset(); this.shL.reset(); this.shR.reset();
  }

  setTempo(bpm) {
    this.bpm = bpm;
    if (this.sync) this.sTime.setTarget(this._delaySamples());
  }

  _delaySamples() {
    const ms = this.sync ? DELAY_DIVISIONS[this.div].beats * 60000 / this.bpm : this.timeMs;
    let d = ms * 0.001 * this.sampleRate;
    if (d < 1) d = 1;
    if (d > this.dSize - 4) d = this.dSize - 4;
    return d;
  }

  setParam(id, v) {
    const P = SPACE_PARAM;
    switch (id) {
      case P.DLY_TIME: this.timeMs = v; this.sTime.setTarget(this._delaySamples()); break;
      case P.DLY_DIV: this.div = Math.max(0, Math.min(DELAY_DIVISIONS.length - 1, Math.round(v))); this.sTime.setTarget(this._delaySamples()); break;
      case P.DLY_SYNC: this.sync = v >= 0.5 ? 1 : 0; this.sTime.setTarget(this._delaySamples()); break;
      case P.DLY_FEEDBACK: this.sFb.setTarget(v); break;
      case P.DLY_PITCH:
        this.pitch = v;
        this.psL.setRatio(Math.pow(2, v / 12)); this.psR.setRatio(Math.pow(2, v / 12));
        this.sPitchAmt.setTarget(v !== 0 ? 1 : 0);
        break;
      case P.DLY_TONE: this.sTone.setTarget(v); break;
      case P.DLY_PINGPONG: this.pingpong = v >= 0.5 ? 1 : 0; break;
      case P.DLY_MIX: this.dlyMix = v; this.sDlyMix.setTarget(v); break;
      case P.REV_SIZE: this.sSize.setTarget(v); break;
      case P.REV_DECAY: this.decayMs = v; break;
      case P.REV_DAMP: this.sDamp.setTarget(v); break;
      case P.REV_MOD: this.sMod.setTarget(v); break;
      case P.REV_SHIMMER: this.sShimmer.setTarget(v); break;
      case P.REV_MIX: this.revMix = v; this.sRevMix.setTarget(v); break;
      case P.FREEZE: this.freeze = v >= 0.5 ? 1 : 0; this.sFreeze.setTarget(this.freeze); break;
      default: break;
    }
  }

  /** In-place supportato. */
  process(inL, inR, outL, outR, n) {
    if (outL !== inL) for (let i = 0; i < n; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
    const frz = this.frz;
    for (let i = 0; i < n; i++) frz[i] = this.sFreeze.next();
    if (!(this.dlyMix === 0 && this.sDlyMix.current === 0)) {
      if (this.dDirty && this.dClearPos > 0) this._clearDelay(this.dSize); // finisce lo svuotamento
      this.dDirty = 1;
      this._delay(outL, outR, n);
    } else if (this.dDirty) {
      this._clearDelay(CLEAR_CHUNK);
    }
    if (!(this.revMix === 0 && this.sRevMix.current === 0)) {
      if (this.rDirty && this.rClearPos > 0) this._clearReverb(1000);
      this.rDirty = 1;
      this._reverb(outL, outR, n);
    } else if (this.rDirty) {
      this._clearReverb(1); // una linea per blocco
    }
  }

  // Svuotamento a pezzi mentre l'effetto è saltato, così riaprendo il MIX non riappare
  // una coda vecchia e non c'è un picco di CPU.
  _clearDelay(chunk) {
    const end = Math.min(this.dSize, this.dClearPos + chunk);
    this.dL.fill(0, this.dClearPos, end);
    this.dR.fill(0, this.dClearPos, end);
    this.dClearPos = end;
    if (end >= this.dSize) {
      this.lpL = this.lpR = this.hpL = this.hpR = 0;
      this.psL.reset(); this.psR.reset();
      this.dClearPos = 0;
      this.dDirty = 0;
    }
  }

  _clearReverb(count) {
    const total = FDN_N + this.aps.length;
    for (let c = 0; c < count && this.rClearPos < total; c++, this.rClearPos++) {
      const k = this.rClearPos;
      if (k < FDN_N) this.lines[k].fill(0); else this.aps[k - FDN_N].fill(0);
    }
    if (this.rClearPos >= total) {
      this.lineOut.fill(0);
      this.lineDamp.fill(0);
      this.shimFbL = this.shimFbR = 0;
      this.shL.reset(); this.shR.reset();
      this.rClearPos = 0;
      this.rDirty = 0;
    }
  }

  _delay(L, R, n) {
    const bufL = this.dL, bufR = this.dR, size = this.dSize;
    const sr = this.sampleRate;
    let w = this.dW;
    let lpL = this.lpL, lpR = this.lpR, hpL = this.hpL, hpR = this.hpR;
    const pp = this.pingpong;
    for (let i = 0; i < n; i++) {
      const d = this.sTime.next();
      const frz = this.frz[i];
      const fb = this.sFb.next() * (1 - frz) + frz;
      const mix = this.sDlyMix.next();
      const tone = this.sTone.next();
      const pAmt = this.sPitchAmt.next();
      // Lettura Hermite a distanza d
      let p = w - d;
      if (p < 0) p += size;
      const i1 = p | 0;
      const f = p - i1;
      const i0 = i1 > 0 ? i1 - 1 : size - 1;
      const i2 = i1 + 1 < size ? i1 + 1 : 0;
      const i3 = i2 + 1 < size ? i2 + 1 : 0;
      const yl = hermite(bufL[i0], bufL[i1], bufL[i2], bufL[i3], f);
      const yr = hermite(bufR[i0], bufR[i1], bufR[i2], bufR[i3], f);

      // Loop: pitch → tono → soft clip
      let fl = yl, fr = yr;
      if (pAmt > 0) {
        const sl = this.psL.next(fl), sR = this.psR.next(fr);
        fl += (sl - fl) * pAmt;
        fr += (sR - fr) * pAmt;
      }
      if (tone < 0) {
        // Passa-basso: da 20 kHz (0) a ~400 Hz (−1)
        const fc = 20000 * Math.pow(0.02, -tone);
        const c = 1 - Math.exp(-2 * Math.PI * Math.min(fc, sr * 0.45) / sr);
        lpL += (fl - lpL) * c; lpR += (fr - lpR) * c;
        fl = lpL; fr = lpR;
      } else if (tone > 0) {
        // Passa-alto: da 20 Hz (0) a ~2 kHz (+1)
        const fc = 20 * Math.pow(100, tone);
        const c = 1 - Math.exp(-2 * Math.PI * fc / sr);
        hpL += (fl - hpL) * c; hpR += (fr - hpR) * c;
        fl -= hpL; fr -= hpR;
      }
      fl = softClip(fl * fb);
      fr = softClip(fr * fb);

      const gin = 1 - frz;
      const xl = L[i], xr = R[i];
      if (pp) {
        // Ingresso mono nel canale sinistro, i canali si scambiano a ogni ripetizione
        bufL[w] = (xl + xr) * 0.5 * gin + fr;
        bufR[w] = fl;
      } else {
        bufL[w] = xl * gin + fl;
        bufR[w] = xr * gin + fr;
      }
      if (++w >= size) w = 0;
      L[i] = xl + (yl - xl) * mix;
      R[i] = xr + (yr - xr) * mix;
    }
    this.dW = w;
    if (lpL < DENORMAL && lpL > -DENORMAL) lpL = 0;
    if (lpR < DENORMAL && lpR > -DENORMAL) lpR = 0;
    if (hpL < DENORMAL && hpL > -DENORMAL) hpL = 0;
    if (hpR < DENORMAL && hpR > -DENORMAL) hpR = 0;
    this.lpL = lpL; this.lpR = lpR; this.hpL = hpL; this.hpR = hpR;
  }

  _allpass(idx, x) {
    const buf = this.aps[idx];
    const len = this.apLen[idx];
    let w = this.apW[idx];
    const z = buf[w];
    const v = x + AP_G * z;
    buf[w] = v;
    if (++w >= len) w = 0;
    this.apW[idx] = w;
    return z - AP_G * v;
  }

  _reverb(L, R, n) {
    const sr = this.sampleRate;
    const lines = this.lines, cap = this.lineLen, lw = this.lineW, base = this.lineBase;
    const damp = this.lineDamp, out = this.lineOut;
    const nAp = AP_MS.length;
    const modSamples = FDN_MOD_MS * 0.001 * sr;
    // RT60 → guadagno per campione: g = 10^(−3 / (RT60 · sr)); per linea g^len (calcolato
    // per blocco con la lunghezza corrente).
    const perSample = -3 / (Math.max(50, this.decayMs) * 0.001 * sr);
    const size0 = FDN_SIZE_MIN + (FDN_SIZE_MAX - FDN_SIZE_MIN) * this.sSize.current;
    const gains = this.gains;
    let g2 = 0;
    for (let k = 0; k < FDN_N; k++) {
      gains[k] = Math.pow(10, perSample * base[k] * size0);
      g2 += gains[k] * gains[k];
    }
    // Il riverbero accumula energia ~1/(1 − g²): lo shimmer reiniettato viene scalato di
    // (1 − g²) così il guadagno del suo loop resta < 1 qualunque sia il DECAY e la coda
    // shimmer si spegne sempre (verificato empiricamente da 0,2 a 30 s, vedi DECISIONS.md).
    const shimNorm = SHIMMER_GAIN * (1 - g2 / FDN_N);
    for (let i = 0; i < n; i++) {
      const sz = FDN_SIZE_MIN + (FDN_SIZE_MAX - FDN_SIZE_MIN) * this.sSize.next();
      const dmp = this.sDamp.next();
      const mod = this.sMod.next() * modSamples;
      const shim = this.sShimmer.next();
      const mix = this.sRevMix.next();
      const frz = this.frz[i];
      // Smorzamento: passa-basso a un polo per linea, coefficiente 1 (aperto) … 0,1
      const dc = 1 - (0.9 * dmp) * (1 - frz);
      const xl = L[i], xr = R[i];
      const gin = 1 - frz;
      // Ingresso: diffusori + shimmer reiniettato
      let il = (xl + this.shimFbL * shim * shimNorm) * gin;
      let ir = (xr + this.shimFbR * shim * shimNorm) * gin;
      for (let j = 0; j < nAp; j++) { il = this._allpass(j, il); ir = this._allpass(nAp + j, ir); }

      // Lettura delle linee
      for (let k = 0; k < FDN_N; k++) {
        let ph = this.lfoPh[k] + this.lfoInc[k];
        if (ph >= 1) ph -= 1;
        this.lfoPh[k] = ph;
        const lfo = ph < 0.5 ? 4 * ph - 1 : 3 - 4 * ph; // triangolare −1..1
        const d = base[k] * sz + mod * (0.5 + 0.5 * lfo) + 1;
        let p = lw[k] - d;
        const c = cap[k];
        if (p < 0) p += c;
        const i0 = p | 0;
        const f = p - i0;
        const i1 = i0 + 1 < c ? i0 + 1 : 0;
        const buf = lines[k];
        const y = buf[i0] + (buf[i1] - buf[i0]) * f;
        // smorzamento + decadimento (a freeze: guadagno 1)
        damp[k] += (y - damp[k]) * dc;
        const g = gains[k] + (1 - gains[k]) * frz;
        out[k] = damp[k] * g;
      }
      // Hadamard 8×8 veloce, normalizzata 1/√8
      const a0 = out[0] + out[1], a1 = out[0] - out[1], a2 = out[2] + out[3], a3 = out[2] - out[3];
      const a4 = out[4] + out[5], a5 = out[4] - out[5], a6 = out[6] + out[7], a7 = out[6] - out[7];
      const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
      const b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;
      const s = 0.35355339059327373;
      const m0 = (b0 + b4) * s, m1 = (b1 + b5) * s, m2 = (b2 + b6) * s, m3 = (b3 + b7) * s;
      const m4 = (b0 - b4) * s, m5 = (b1 - b5) * s, m6 = (b2 - b6) * s, m7 = (b3 - b7) * s;
      // Scrittura: ingresso sinistro sulle linee pari, destro sulle dispari
      writeLine(lines[0], lw, cap, 0, m0 + il);
      writeLine(lines[1], lw, cap, 1, m1 + ir);
      writeLine(lines[2], lw, cap, 2, m2 + il);
      writeLine(lines[3], lw, cap, 3, m3 + ir);
      writeLine(lines[4], lw, cap, 4, m4 + il);
      writeLine(lines[5], lw, cap, 5, m5 + ir);
      writeLine(lines[6], lw, cap, 6, m6 + il);
      writeLine(lines[7], lw, cap, 7, m7 + ir);

      const wl = (out[0] + out[2] + out[4] + out[6]) * 0.5;
      const wr = (out[1] + out[3] + out[5] + out[7]) * 0.5;
      if (shim > 0) {
        this.shimFbL = softClip(this.shL.next(wl));
        this.shimFbR = softClip(this.shR.next(wr));
      }
      L[i] = xl + (wl - xl) * mix;
      R[i] = xr + (wr - xr) * mix;
    }
    for (let k = 0; k < FDN_N; k++) if (damp[k] < DENORMAL && damp[k] > -DENORMAL) damp[k] = 0;
  }
}

function writeLine(buf, lw, cap, k, v) {
  let w = lw[k];
  buf[w] = v;
  if (++w >= cap[k]) w = 0;
  lw[k] = w;
}

function hermite(xm1, x0, x1, x2, t) {
  const c = (x1 - xm1) * 0.5;
  const v = x0 - x1;
  const w = c + v;
  const a = w + v + (x2 - x0) * 0.5;
  const b = w + a;
  return ((a * t - b) * t + c) * t + x0;
}
