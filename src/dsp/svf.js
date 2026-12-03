// Filtro state-variable TPT (Zavalishin, "The Art of VA Filter Design").
// Morph continuo LP → BP → HP → NOTCH, drive pre-filtro, risonanza fino all'auto-oscillazione
// controllata: lo smorzamento k scende leggermente sotto zero e lo stato del passa-banda è
// limitato da un soft clip, quindi l'oscillazione si stabilizza invece di divergere.

import { Smoother } from './smoother.js';

export const SVF_PARAM = Object.freeze({
  CUTOFF: 0, // Hz
  RESONANCE: 1, // 0..1
  MORPH: 2, // 0..3 (LP, BP, HP, NOTCH)
  DRIVE: 3, // 0..1
});

const K_MAX = 2.0; // risonanza 0 → Q = 0.5
const K_MIN = -0.04; // risonanza 1 → leggera instabilità, limitata dal soft clip
const DENORMAL = 1e-15;

// Soft clip lineare fino a ±1, poi tende asintoticamente a ±2. Continua con derivata continua.
function softClip(x) {
  if (x > 1) return 2 - 1 / x;
  if (x < -1) return -2 - 1 / x;
  return x;
}

export class SvfFilter {
  constructor() {
    this.sampleRate = 48000;
    this.sCutoff = new Smoother(Math.log2(20000)); // dominio log2(Hz)
    this.sRes = new Smoother(0);
    this.sMorph = new Smoother(0);
    this.sDrive = new Smoother(0);
    this.ic1L = 0; this.ic2L = 0;
    this.ic1R = 0; this.ic2R = 0;
  }

  setSmoothingMs(id, ms) {
    const s = this._smoother(id);
    if (s) s.setTime(ms);
  }

  _smoother(id) {
    switch (id) {
      case SVF_PARAM.CUTOFF: return this.sCutoff;
      case SVF_PARAM.RESONANCE: return this.sRes;
      case SVF_PARAM.MORPH: return this.sMorph;
      case SVF_PARAM.DRIVE: return this.sDrive;
      default: return null;
    }
  }

  prepare(sampleRate /* , maxBlockSize */) {
    this.sampleRate = sampleRate;
    this.sCutoff.prepare(sampleRate);
    this.sRes.prepare(sampleRate);
    this.sMorph.prepare(sampleRate);
    this.sDrive.prepare(sampleRate);
    this.reset();
  }

  reset() {
    this.ic1L = 0; this.ic2L = 0;
    this.ic1R = 0; this.ic2R = 0;
  }

  setParam(id, value) {
    switch (id) {
      case SVF_PARAM.CUTOFF: {
        const f = value < 20 ? 20 : value > 20000 ? 20000 : value;
        this.sCutoff.setTarget(Math.log2(f));
        break;
      }
      case SVF_PARAM.RESONANCE:
        this.sRes.setTarget(value < 0 ? 0 : value > 1 ? 1 : value);
        break;
      case SVF_PARAM.MORPH:
        this.sMorph.setTarget(value < 0 ? 0 : value > 3 ? 3 : value);
        break;
      case SVF_PARAM.DRIVE:
        this.sDrive.setTarget(value < 0 ? 0 : value > 1 ? 1 : value);
        break;
      default:
        break;
    }
  }

  // Supporta l'elaborazione in-place (outL === inL).
  process(inL, inR, outL, outR, n) {
    const fMax = 0.45 * this.sampleRate;
    const piOverSr = Math.PI / this.sampleRate;
    let ic1L = this.ic1L, ic2L = this.ic2L, ic1R = this.ic1R, ic2R = this.ic2R;

    for (let i = 0; i < n; i++) {
      let fc = Math.pow(2, this.sCutoff.next());
      if (fc > fMax) fc = fMax;
      const g = Math.tan(fc * piOverSr);
      const res = this.sRes.next();
      const k = K_MAX + (K_MIN - K_MAX) * res;
      const a1 = 1 / (1 + g * (g + k));
      const a2 = g * a1;
      const a3 = g * a2;
      const m = this.sMorph.next();
      const drive = this.sDrive.next();
      // Passa-banda a picco unitario per k ≥ 1, poi lascia emergere la risonanza.
      const bpGain = k > 1 ? k : 1;

      let xL = inL[i];
      let xR = inR[i];
      if (drive > 0) {
        const dg = 1 + 15 * drive;
        xL += drive * (Math.tanh(dg * xL) - xL);
        xR += drive * (Math.tanh(dg * xR) - xR);
      }

      // Canale sinistro
      let v3 = xL - ic2L;
      let v1 = a1 * ic1L + a2 * v3;
      let v2 = ic2L + a2 * ic1L + a3 * v3;
      ic1L = softClip(2 * v1 - ic1L);
      ic2L = 2 * v2 - ic2L;
      let lp = v2, bp = v1 * bpGain, hp = xL - k * v1 - v2;
      outL[i] = m < 1 ? lp + (bp - lp) * m
        : m < 2 ? bp + (hp - bp) * (m - 1)
        : hp + lp * (m - 2); // notch = lp + hp

      // Canale destro
      v3 = xR - ic2R;
      v1 = a1 * ic1R + a2 * v3;
      v2 = ic2R + a2 * ic1R + a3 * v3;
      ic1R = softClip(2 * v1 - ic1R);
      ic2R = 2 * v2 - ic2R;
      lp = v2; bp = v1 * bpGain; hp = xR - k * v1 - v2;
      outR[i] = m < 1 ? lp + (bp - lp) * m
        : m < 2 ? bp + (hp - bp) * (m - 1)
        : hp + lp * (m - 2);
    }

    // Flush dei denormali una volta per blocco.
    if (ic1L < DENORMAL && ic1L > -DENORMAL) ic1L = 0;
    if (ic2L < DENORMAL && ic2L > -DENORMAL) ic2L = 0;
    if (ic1R < DENORMAL && ic1R > -DENORMAL) ic1R = 0;
    if (ic2R < DENORMAL && ic2R > -DENORMAL) ic2R = 0;
    this.ic1L = ic1L; this.ic2L = ic2L; this.ic1R = ic1R; this.ic2R = ic2R;
  }
}
