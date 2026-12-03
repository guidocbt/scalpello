// Smoother a un polo per i parametri continui (evita lo zipper noise).
// timeMs è la costante di tempo (63% del salto). Nessuna allocazione in next().

const SNAP = 1e-7;

export class Smoother {
  constructor(initial = 0) {
    this.current = initial;
    this.target = initial;
    this.timeMs = 0;
    this.sampleRate = 48000;
    this.coef = 1;
  }

  prepare(sampleRate) {
    this.sampleRate = sampleRate;
    this.setTime(this.timeMs);
  }

  setTime(ms) {
    this.timeMs = ms;
    this.coef = ms <= 0 ? 1 : 1 - Math.exp(-1 / (ms * 0.001 * this.sampleRate));
  }

  setTarget(v) {
    this.target = v;
  }

  reset(v) {
    this.current = v;
    this.target = v;
  }

  isSettled() {
    return this.current === this.target;
  }

  next() {
    const d = this.target - this.current;
    if (d === 0) return this.current;
    if (d < SNAP && d > -SNAP) {
      this.current = this.target;
    } else {
      this.current += d * this.coef;
    }
    return this.current;
  }
}
