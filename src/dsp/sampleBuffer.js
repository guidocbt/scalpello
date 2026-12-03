// Buffer del campione di una traccia, condiviso da Nastro, Poly e Slice.
// Tiene anche la panoramica dei picchi (per la UI) e due contatori:
//   version    → cambia quando cambiano i dati (panoramica da ridisegnare)
//   contentId  → cambia quando c'è un campione "nuovo" (loop chiuso, file caricato, cancellato)

export const PEAK_BIN_SHIFT = 8; // 256 campioni per bin della panoramica
export const GUARD = 4; // margine per l'interpolazione

export class SampleBuffer {
  constructor(maxSeconds = 60) {
    this.maxSeconds = maxSeconds;
    this.sampleRate = 0;
    this.capacity = 0;
    this.L = null;
    this.R = null;
    this.peaks = null;
    this.length = 0;
    this.version = 0;
    this.contentId = 0;
    this._lastPeakBin = -1;
  }

  prepare(sampleRate) {
    if (sampleRate !== this.sampleRate) {
      this.sampleRate = sampleRate;
      this.capacity = Math.ceil(this.maxSeconds * sampleRate) + GUARD;
      this.L = new Float32Array(this.capacity);
      this.R = new Float32Array(this.capacity);
      this.peaks = new Float32Array((this.capacity >> PEAK_BIN_SHIFT) + 1);
    }
  }

  /** Massimo numero di campioni utilizzabili. */
  get maxLength() {
    return this.capacity - GUARD;
  }

  resetPeakCursor() {
    this._lastPeakBin = -1;
  }

  clearPeaks(fromSample, toSample) {
    this.peaks.fill(0, fromSample >> PEAK_BIN_SHIFT, (toSample >> PEAK_BIN_SHIFT) + 1);
  }

  // Al primo campione scritto in un bin il bin riparte da zero: così l'overdub, che
  // riscrive i dati, aggiorna la panoramica invece di accumulare solo massimi.
  markPeak(pos, l, r) {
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
}

/** Interpolazione Hermite a 4 punti (Catmull-Rom). `last` = ultimo indice valido. */
export function readHermite(buf, pos, last) {
  const i = Math.floor(pos);
  const f = pos - i;
  const i0 = i < 0 ? 0 : i > last ? last : i;
  const im1 = i - 1 < 0 ? 0 : i - 1 > last ? last : i - 1;
  const i1 = i + 1 > last ? last : i + 1 < 0 ? 0 : i + 1;
  const i2 = i + 2 > last ? last : i + 2 < 0 ? 0 : i + 2;
  const xm1 = buf[im1], x0 = buf[i0], x1 = buf[i1], x2 = buf[i2];
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * f + c2) * f + c1) * f + x0;
}
