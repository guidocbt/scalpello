// Oversampling 2x con FIR a mezza banda a fase lineare (Kaiser, 31 tappi).
// Nel filtro a mezza banda metà dei coefficienti sono nulli: l'upsampler e il downsampler
// usano solo i K+1 tappi pari più il tappo centrale (0,5).
// Latenza totale (su + giù) = HB_LATENCY campioni alla frequenza base, intera.
//
// Storia in buffer lineari "doppi" (ogni valore scritto in i e i+L): niente modulo nei cicli.

export const HB_K = 7; // N = 4K + 3 = 31 tappi, centro c = 2K + 1
export const HB_TAPS = 4 * HB_K + 3;
export const HB_LATENCY = 2 * HB_K + 1; // 15 campioni

function besselI0(x) {
  let sum = 1, term = 1;
  for (let k = 1; k < 30; k++) {
    term *= (x / (2 * k)) * (x / (2 * k));
    sum += term;
  }
  return sum;
}

/** Coefficienti pari h[2i], i = 0..2K+1, normalizzati in modo che la somma valga 0,5. */
export function halfbandEvenTaps(beta = 8) {
  const N = HB_TAPS, c = (N - 1) / 2;
  const even = new Float64Array(c + 1);
  let sum = 0;
  for (let i = 0; i <= c; i++) {
    const n = 2 * i;
    const t = (n - c) / 2; // semi-intero
    const sinc = Math.sin(Math.PI * t) / (Math.PI * t);
    const r = (n - c) / c;
    const w = besselI0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / besselI0(beta);
    even[i] = 0.5 * sinc * w;
    sum += even[i];
  }
  for (let i = 0; i <= c; i++) even[i] *= 0.5 / sum;
  return even;
}

const NE = HB_K * 2 + 2; // tappi pari non nulli

/** Un canale: upsample(x) → due campioni a 2x; downsample(a, b) → un campione. */
export class Halfband2x {
  constructor() {
    this.h = halfbandEvenTaps();
    // Storia dell'upsampler: ultimi NE campioni d'ingresso
    this.ux = new Float64Array(NE * 2);
    this.ui = 0;
    // Storia del downsampler: fase pari (NE) e fase dispari (K+2)
    this.de = new Float64Array(NE * 2);
    this.di = 0;
    this.doLen = HB_K + 2;
    this.dodd = new Float64Array(this.doLen * 2);
    this.doi = 0;
    this.up0 = 0;
    this.up1 = 0;
  }

  reset() {
    this.ux.fill(0); this.de.fill(0); this.dodd.fill(0);
    this.ui = 0; this.di = 0; this.doi = 0;
  }

  /** Scrive in this.up0 / this.up1 i due campioni sovracampionati. */
  upsample(x) {
    const h = this.h, buf = this.ux;
    let i = this.ui - 1;
    if (i < 0) i += NE;
    this.ui = i;
    buf[i] = x; buf[i + NE] = x;
    // y[2k] = 2 Σ h[2j] x[k−j]
    let acc = 0;
    for (let j = 0; j < NE; j++) acc += h[j] * buf[i + j];
    this.up0 = 2 * acc;
    // y[2k+1] = x[k−K] (tappo centrale 0,5 × guadagno 2)
    this.up1 = buf[i + HB_K];
  }

  /** a = campione pari, b = campione dispari della coppia a 2x. */
  downsample(a, b) {
    const h = this.h;
    const de = this.de;
    let i = this.di - 1;
    if (i < 0) i += NE;
    this.di = i;
    de[i] = a; de[i + NE] = a;
    let acc = 0;
    for (let j = 0; j < NE; j++) acc += h[j] * de[i + j];
    // contributo del tappo centrale: 0,5 × s[2k − c] = 0,5 × dispari[k − K − 1]
    const L = this.doLen, od = this.dodd;
    let o = this.doi - 1;
    if (o < 0) o += L;
    this.doi = o;
    od[o] = b; od[o + L] = b;
    return acc + 0.5 * od[o + HB_K + 1];
  }
}
