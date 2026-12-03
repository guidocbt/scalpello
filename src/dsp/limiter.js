// Limiter di sicurezza sul master: attacco istantaneo, rilascio esponenziale, nessun lookahead.
// Garantisce che l'uscita non superi mai il ceiling (clamp finale). Non è un limiter "musicale":
// il suo compito è proteggere orecchie e altoparlanti (es. filtro in auto-oscillazione).

export const LIMITER_CEILING = Math.pow(10, -0.3 / 20); // -0.3 dBFS

export class Limiter {
  constructor(releaseMs = 120) {
    this.releaseMs = releaseMs;
    this.ceiling = LIMITER_CEILING;
    this.gain = 1;
    this.releaseCoef = 0;
    this.minGain = 1; // riduzione massima nell'ultimo blocco (per il meter)
  }

  prepare(sampleRate /* , maxBlockSize */) {
    this.releaseCoef = 1 - Math.exp(-1 / (this.releaseMs * 0.001 * sampleRate));
    this.gain = 1;
  }

  process(inL, inR, outL, outR, n) {
    const c = this.ceiling;
    let g = this.gain;
    let minG = 1;
    for (let i = 0; i < n; i++) {
      let l = inL[i];
      let r = inR[i];
      const al = l < 0 ? -l : l;
      const ar = r < 0 ? -r : r;
      const peak = al > ar ? al : ar;
      const target = peak > c ? c / peak : 1;
      if (target < g) g = target;
      else g += (target - g) * this.releaseCoef;
      if (g < minG) minG = g;
      l *= g;
      r *= g;
      outL[i] = l > c ? c : l < -c ? -c : l;
      outR[i] = r > c ? c : r < -c ? -c : r;
    }
    if (g > 0.9999999) g = 1;
    this.gain = g;
    this.minGain = minG;
  }
}
