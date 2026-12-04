// COLORE: saturazione (tanh asimmetrica, oversampling 2x) → bitcrush → compressore → EQ tilt.
// Ogni sotto-stadio a riposo (drive 0, 24 bit e nessun downsample, ratio 1 e makeup 0,
// tilt 0) è saltato. La saturazione introduce HB_LATENCY campioni di ritardo anche quando
// è spenta (ritardo fisso della traccia), così accenderla non sposta il segnale nel tempo.

import { Smoother } from './smoother.js';
import { Halfband2x, HB_LATENCY } from './oversampler.js';

export const COLOR_PARAM = Object.freeze({
  DRIVE: 0, // dB 0..36 (0 = saturazione spenta)
  ASYM: 1, // 0..1
  BITS: 2, // 1..24 (24 = spento)
  DOWNSAMPLE: 3, // fattore 1..64 (1 = spento)
  TILT: 4, // dB −12..+12
  THRESHOLD: 5, // dB −60..0
  RATIO: 6, // 1..20 (1 = compressore spento)
  MAKEUP: 7, // dB 0..24
  ATTACK: 8, // ms
  RELEASE: 9, // ms
});

const DENORMAL = 1e-15;
const TILT_PIVOT_HZ = 650;
const DC_HZ = 8;
const KNEE_DB = 6;
const SAT_FADE_MS = 15;

export class ColorStage {
  constructor() {
    this.sampleRate = 48000;
    this.osL = new Halfband2x();
    this.osR = new Halfband2x();
    // Ritardo del segnale dry pari alla latenza dell'oversampling
    this.dlyL = new Float32Array(HB_LATENCY * 2);
    this.dlyR = new Float32Array(HB_LATENCY * 2);
    this.dlyIdx = 0;
    this.satWasOff = 1;
    this.drive = 0;
    this.sDrive = new Smoother(1); // guadagno lineare
    this.sAsym = new Smoother(0);
    this.sSatAmt = new Smoother(0); // dissolvenza on/off della saturazione
    this.dcxL = 0; this.dcyL = 0; this.dcxR = 0; this.dcyR = 0;
    this.dcR = 0.999;

    this.bits = 24;
    this.down = 1;
    this.sBits = new Smoother(24);
    this.holdPhase = 1;
    this.holdL = 0; this.holdR = 0;

    this.sThr = new Smoother(0);
    this.sRatio = new Smoother(1);
    this.sMakeup = new Smoother(1);
    this.ratio = 1;
    this.makeupDb = 0;
    this.attackMs = 10;
    this.releaseMs = 150;
    this.atk = 1; this.rel = 1;
    this.env = 0;
    this.gainReductionDb = 0; // per il meter (massimo del blocco)

    this.tilt = 0;
    this.sTiltLo = new Smoother(1);
    this.sTiltHi = new Smoother(1);
    this.tiltCoef = 0;
    this.tlL = 0; this.tlR = 0;
  }

  setSmoothingMs(id, ms) {
    switch (id) {
      case COLOR_PARAM.DRIVE: this.sDrive.setTime(ms); break;
      case COLOR_PARAM.ASYM: this.sAsym.setTime(ms); break;
      case COLOR_PARAM.BITS: this.sBits.setTime(ms); break;
      case COLOR_PARAM.THRESHOLD: this.sThr.setTime(ms); break;
      case COLOR_PARAM.RATIO: this.sRatio.setTime(ms); break;
      case COLOR_PARAM.MAKEUP: this.sMakeup.setTime(ms); break;
      case COLOR_PARAM.TILT: this.sTiltLo.setTime(ms); this.sTiltHi.setTime(ms); break;
      default: break;
    }
  }

  prepare(sampleRate /* , maxBlockSize */) {
    this.sampleRate = sampleRate;
    for (const s of [this.sDrive, this.sAsym, this.sSatAmt, this.sBits, this.sThr, this.sRatio,
      this.sMakeup, this.sTiltLo, this.sTiltHi]) s.prepare(sampleRate);
    this.sSatAmt.setTime(SAT_FADE_MS);
    this.dcR = 1 - 2 * Math.PI * DC_HZ / sampleRate;
    this.tiltCoef = 1 - Math.exp(-2 * Math.PI * TILT_PIVOT_HZ / sampleRate);
    this._updateTimes();
    this.reset();
  }

  reset() {
    this.osL.reset(); this.osR.reset();
    this.dlyL.fill(0); this.dlyR.fill(0);
    this.dcxL = this.dcyL = this.dcxR = this.dcyR = 0;
    this.holdPhase = 1; this.holdL = this.holdR = 0;
    this.env = 0;
    this.tlL = this.tlR = 0;
  }

  _updateTimes() {
    const sr = this.sampleRate;
    this.atk = 1 - Math.exp(-1 / (Math.max(0.05, this.attackMs) * 0.001 * sr));
    this.rel = 1 - Math.exp(-1 / (Math.max(1, this.releaseMs) * 0.001 * sr));
  }

  setParam(id, v) {
    const P = COLOR_PARAM;
    switch (id) {
      case P.DRIVE:
        this.drive = v;
        this.sDrive.setTarget(Math.pow(10, v / 20));
        this.sSatAmt.setTarget(v > 0 ? 1 : 0);
        break;
      case P.ASYM: this.sAsym.setTarget(v); break;
      case P.BITS: this.bits = v; this.sBits.setTarget(v); break;
      case P.DOWNSAMPLE: this.down = v < 1 ? 1 : v; break;
      case P.TILT:
        this.tilt = v;
        this.sTiltLo.setTarget(Math.pow(10, -v / 40));
        this.sTiltHi.setTarget(Math.pow(10, v / 40));
        break;
      case P.THRESHOLD: this.sThr.setTarget(v); break;
      case P.RATIO: this.ratio = v; this.sRatio.setTarget(v); break;
      case P.MAKEUP: this.makeupDb = v; this.sMakeup.setTarget(Math.pow(10, v / 20)); break;
      case P.ATTACK: this.attackMs = v; this._updateTimes(); break;
      case P.RELEASE: this.releaseMs = v; this._updateTimes(); break;
      default: break;
    }
  }

  /** In-place supportato. */
  process(inL, inR, outL, outR, n) {
    if (outL !== inL) for (let i = 0; i < n; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
    this._saturate(outL, outR, n);
    if (!(this.bits >= 24 && this.down <= 1 && this.sBits.isSettled())) this._crush(outL, outR, n);
    else this.holdPhase = 1;
    if (!(this.ratio <= 1 && this.makeupDb === 0 && this.sRatio.isSettled() && this.sMakeup.isSettled())) {
      this._compress(outL, outR, n);
    } else {
      this.env = 0;
      this.gainReductionDb = 0;
    }
    if (!(this.tilt === 0 && this.sTiltLo.isSettled() && this.sTiltHi.isSettled())) this._tilt(outL, outR, n);
    else { this.tlL = outL[n - 1]; this.tlR = outR[n - 1]; } // stato pronto per la riaccensione
  }

  _saturate(L, R, n) {
    const dL = this.dlyL, dR = this.dlyR, D = HB_LATENCY;
    const active = !(this.sSatAmt.current === 0 && this.sSatAmt.target === 0);
    if (!active) {
      // Solo il ritardo fisso. Alla riaccensione l'oversampler riparte da zero: il suo
      // transitorio iniziale (15 campioni) è coperto dalla dissolvenza di SAT_FADE_MS.
      this.satWasOff = 1;
      let k = this.dlyIdx;
      for (let i = 0; i < n; i++) {
        const l = L[i], r = R[i];
        L[i] = dL[k]; R[i] = dR[k];
        dL[k] = l; dR[k] = r;
        if (++k >= D) k = 0;
      }
      this.dlyIdx = k;
      return;
    }
    if (this.satWasOff) {
      this.satWasOff = 0;
      this.osL.reset(); this.osR.reset();
      this.dcxL = this.dcyL = this.dcxR = this.dcyR = 0;
    }
    const osL = this.osL, osR = this.osR;
    const R0 = this.dcR;
    let k = this.dlyIdx;
    for (let i = 0; i < n; i++) {
      const g = this.sDrive.next();
      const b = this.sAsym.next() * 0.8;
      const amt = this.sSatAmt.next();
      const tb = Math.tanh(b);
      // Normalizzazione al picco: un ingresso a fondo scala resta vicino a 1.
      const norm = 1 / (Math.tanh(g + b) - tb);
      const l = L[i], r = R[i];
      osL.upsample(l); osR.upsample(r);
      const wl = osL.downsample(
        (Math.tanh(g * osL.up0 + b) - tb) * norm, (Math.tanh(g * osL.up1 + b) - tb) * norm);
      const wr = osR.downsample(
        (Math.tanh(g * osR.up0 + b) - tb) * norm, (Math.tanh(g * osR.up1 + b) - tb) * norm);
      // Blocco della continua generata dall'asimmetria
      const yl = wl - this.dcxL + R0 * this.dcyL; this.dcxL = wl; this.dcyL = yl;
      const yr = wr - this.dcxR + R0 * this.dcyR; this.dcxR = wr; this.dcyR = yr;
      const dryL = dL[k], dryR = dR[k];
      dL[k] = l; dR[k] = r;
      if (++k >= D) k = 0;
      L[i] = dryL + (yl - dryL) * amt;
      R[i] = dryR + (yr - dryR) * amt;
    }
    this.dlyIdx = k;
    if (this.dcyL < DENORMAL && this.dcyL > -DENORMAL) this.dcyL = 0;
    if (this.dcyR < DENORMAL && this.dcyR > -DENORMAL) this.dcyR = 0;
  }

  _crush(L, R, n) {
    const inc = 1 / this.down;
    let ph = this.holdPhase;
    for (let i = 0; i < n; i++) {
      const bits = this.sBits.next();
      ph += inc;
      if (ph >= 1) {
        ph -= Math.floor(ph);
        this.holdL = L[i];
        this.holdR = R[i];
      }
      let l = this.holdL, r = this.holdR;
      if (bits < 24) {
        const q = Math.pow(2, bits - 1);
        l = Math.floor(l * q + 0.5) / q;
        r = Math.floor(r * q + 0.5) / q;
      }
      L[i] = l; R[i] = r;
    }
    this.holdPhase = ph;
  }

  _compress(L, R, n) {
    const atk = this.atk, rel = this.rel;
    let env = this.env;
    let maxGr = 0;
    for (let i = 0; i < n; i++) {
      const thr = this.sThr.next();
      const ratio = this.sRatio.next();
      const makeup = this.sMakeup.next();
      const l = L[i], r = R[i];
      const al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
      const x = al > ar ? al : ar;
      env += (x - env) * (x > env ? atk : rel);
      let gr = 0;
      if (env > 1e-6) {
        const over = 20 * Math.log10(env) - thr;
        const slope = 1 - 1 / ratio;
        if (over >= KNEE_DB / 2) gr = slope * over;
        else if (over > -KNEE_DB / 2) {
          const t = over + KNEE_DB / 2;
          gr = slope * t * t / (2 * KNEE_DB);
        }
      }
      if (gr > maxGr) maxGr = gr;
      const g = (gr > 0 ? Math.pow(10, -gr / 20) : 1) * makeup;
      L[i] = l * g;
      R[i] = r * g;
    }
    if (env < DENORMAL) env = 0;
    this.env = env;
    this.gainReductionDb = maxGr;
  }

  // Tilt: un passa-basso a un polo divide basse e alte attorno a 650 Hz; le due parti
  // vengono pesate in modo opposto (±tilt/2 dB ciascuna).
  _tilt(L, R, n) {
    const c = this.tiltCoef;
    let sl = this.tlL, sr = this.tlR;
    for (let i = 0; i < n; i++) {
      const lo = this.sTiltLo.next(), hi = this.sTiltHi.next();
      const l = L[i], r = R[i];
      sl += (l - sl) * c;
      sr += (r - sr) * c;
      L[i] = sl * lo + (l - sl) * hi;
      R[i] = sr * lo + (r - sr) * hi;
    }
    if (sl < DENORMAL && sl > -DENORMAL) sl = 0;
    if (sr < DENORMAL && sr > -DENORMAL) sr = 0;
    this.tlL = sl; this.tlR = sr;
  }
}
