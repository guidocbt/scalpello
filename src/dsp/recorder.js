// Cattura dell'uscita master a blocchi di dimensione fissa. Nessuna allocazione in process():
// il blocco pieno viene consegnato a `emit`, che deve copiarlo prima di tornare
// (postMessage lo fa).

export const RECORDER_CHUNK = 8192;

export class MasterRecorder {
  constructor(emit) {
    this.emit = emit; // (L, R, n)
    this.L = new Float32Array(RECORDER_CHUNK);
    this.R = new Float32Array(RECORDER_CHUNK);
    this.pos = 0;
    this.active = false;
  }

  start() {
    this.pos = 0;
    this.active = true;
  }

  /** Consegna il blocco parziale e si ferma. */
  stop() {
    if (this.active && this.pos > 0) this.emit(this.L, this.R, this.pos);
    this.pos = 0;
    this.active = false;
  }

  process(inL, inR, n) {
    if (!this.active) return;
    for (let i = 0; i < n; i++) {
      this.L[this.pos] = inL[i];
      this.R[this.pos] = inR[i];
      if (++this.pos === RECORDER_CHUNK) {
        this.emit(this.L, this.R, this.pos);
        this.pos = 0;
      }
    }
  }
}
