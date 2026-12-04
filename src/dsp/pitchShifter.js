// Pitch shifter a due testine (delay modulato con finestre sin²/cos² sfasate di mezzo
// periodo): economico, a bassa latenza, adatto dentro un loop di feedback.
// Mono: un'istanza per canale.

const WINDOW_MS = 60;
const WTAB = 1024;
// Finestra sin²(π·ph) tabulata (ph 0..1), con un punto di guardia per l'interpolazione.
const WINDOW = new Float32Array(WTAB + 1);
for (let i = 0; i <= WTAB; i++) {
  const s = Math.sin(Math.PI * i / WTAB);
  WINDOW[i] = s * s;
}

function win(ph) {
  const t = ph * WTAB;
  const i = t | 0;
  return WINDOW[i] + (WINDOW[i + 1] - WINDOW[i]) * (t - i);
}

export class PitchShifter {
  constructor() {
    this.size = 0;
    this.buf = null;
    this.w = 0;
    this.win = 1; // finestra in campioni
    this.phase = 0;
    this.ratio = 1;
    this.inc = 0;
  }

  prepare(sampleRate) {
    this.win = Math.round(WINDOW_MS * 0.001 * sampleRate);
    this.size = this.win * 2 + 4;
    this.buf = new Float32Array(this.size);
    this.reset();
  }

  reset() {
    if (this.buf) this.buf.fill(0);
    this.w = 0;
    this.phase = 0;
  }

  setRatio(r) {
    this.ratio = r;
    // La distanza delle testine dalla scrittura cambia di (1 − r) campioni per campione.
    this.inc = (1 - r) / this.win;
  }

  _read(d) {
    let p = this.w - d;
    const size = this.size;
    if (p < 0) p += size;
    const i0 = p | 0;
    const f = p - i0;
    const i1 = i0 + 1 < size ? i0 + 1 : 0;
    return this.buf[i0] + (this.buf[i1] - this.buf[i0]) * f;
  }

  next(x) {
    this.buf[this.w] = x;
    let ph = this.phase + this.inc;
    ph -= Math.floor(ph);
    this.phase = ph;
    let ph2 = ph + 0.5;
    if (ph2 >= 1) ph2 -= 1;
    // Distanza minima 1 campione: la testina non legge mai il campione appena scritto.
    const y = this._read(1 + ph * this.win) * win(ph) + this._read(1 + ph2 * this.win) * win(ph2);
    if (++this.w >= this.size) this.w = 0;
    return y;
  }
}
