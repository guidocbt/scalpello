// Sorgenti di modulazione, calcolate una volta per blocco (frequenza di controllo
// sr / blocco, ~375 Hz a 48 kHz con blocchi da 128). Nessuna allocazione in process().
//
//   LFO   sine / tri / saw / square / S&H / smooth random, libero o sincronizzato, fase,
//         retrigger da nota. Uscita −1..+1.
//   ENV   ADSR attivato da nota o dall'envelope follower dell'ingresso (soglia). 0..1.
//   SEQ   sequencer a 2–16 passi: valore e probabilità per passo, random walk, slew,
//         sincronizzato al tempo (o libero). Uscita −1..+1.

export const MOD_TYPE = Object.freeze({ LFO: 0, ENV: 1, SEQ: 2 });
export const LFO_SHAPE = Object.freeze({ SINE: 0, TRI: 1, SAW: 2, SQUARE: 3, SH: 4, SMOOTH: 5 });
export const NUM_MOD_SLOTS = 4;
export const MOD_DESTS = 4;
export const SEQ_MAX_STEPS = 16;
export const MOD_SLOT_STRIDE = 64; // id del parametro = slot · 64 + locale

export const MOD_PARAM = Object.freeze({
  TYPE: 0, SHAPE: 1, RATE: 2, SYNC: 3, DIV: 4, PHASE: 5, RETRIG: 6,
  ATTACK: 7, DECAY: 8, SUSTAIN: 9, RELEASE: 10, FOLLOW: 11, THRESH: 12,
  STEPS: 13, WALK: 14, SLEW: 15,
  STEP_0: 16, // 16 valori
  PROB_0: 32, // 16 probabilità
  DST_0: 48, // 4 destinazioni
  AMT_0: 52, // 4 profondità
});

/** Divisioni per LFO sincronizzati e passi del sequencer, in quarti. */
export const MOD_DIVISIONS = Object.freeze([
  { name: '1/32', beats: 0.125 }, { name: '1/16T', beats: 1 / 6 }, { name: '1/16', beats: 0.25 },
  { name: '1/8T', beats: 1 / 3 }, { name: '1/8', beats: 0.5 }, { name: '1/4T', beats: 2 / 3 },
  { name: '1/4', beats: 1 }, { name: '1/2', beats: 2 }, { name: '1/1', beats: 4 },
  { name: '2/1', beats: 8 }, { name: '4/1', beats: 16 }, { name: '8/1', beats: 32 },
]);

const FOLLOW_RELEASE_MS = 80;
const FOLLOW_HYST_DB = 6;
const ENV_FLOOR = 1e-4;

export class Modulator {
  constructor(seed = 1) {
    this.type = MOD_TYPE.LFO;
    this.shape = LFO_SHAPE.SINE;
    this.rate = 1; // Hz
    this.sync = 0;
    this.div = 6;
    this.phaseOff = 0;
    this.retrig = 0;
    this.attack = 10; this.decay = 300; this.sustain = 0.6; this.release = 400; // ms
    this.follow = 0;
    this.threshDb = -30;
    this.steps = 8;
    this.walk = 0;
    this.slew = 0;
    this.stepVal = new Float32Array(SEQ_MAX_STEPS);
    this.stepProb = new Float32Array(SEQ_MAX_STEPS).fill(1);

    this.seed = (seed >>> 0) || 1;
    this.out = 0;
    // stato del tempo
    this.freePos = 0; // cicli (o passi) trascorsi in modalità libera
    this.trigBeat = 0;
    this.lastCycle = -1;
    this.shPrev = 0; this.shNext = 0;
    // inviluppo
    this.envStage = 0; // 0 fermo, 1 attacco, 2 decadimento/sostegno, 3 rilascio
    this.env = 0;
    this.gates = 0; // note tenute
    this.follower = 0;
    this.followGate = 0;
    // sequencer
    this.currentStep = 0;
    this.seqTarget = 0;
    this.walkOff = 0;
    this.pendingRetrig = 0;
  }

  _rand() {
    let x = this.seed;
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    this.seed = x;
    return x / 4294967296;
  }

  setParam(local, v) {
    const P = MOD_PARAM;
    if (local >= P.STEP_0 && local < P.STEP_0 + SEQ_MAX_STEPS) { this.stepVal[local - P.STEP_0] = v; return; }
    if (local >= P.PROB_0 && local < P.PROB_0 + SEQ_MAX_STEPS) { this.stepProb[local - P.PROB_0] = v; return; }
    switch (local) {
      case P.TYPE: {
        const t = Math.round(v);
        if (t !== this.type) { this.type = t; this.lastCycle = -1; this.envStage = 0; this.env = 0; }
        break;
      }
      case P.SHAPE: this.shape = Math.round(v); break;
      case P.RATE: this.rate = v; break;
      case P.SYNC: this.sync = v >= 0.5 ? 1 : 0; break;
      case P.DIV: this.div = Math.max(0, Math.min(MOD_DIVISIONS.length - 1, Math.round(v))); break;
      case P.PHASE: this.phaseOff = v; break;
      case P.RETRIG: this.retrig = v >= 0.5 ? 1 : 0; break;
      case P.ATTACK: this.attack = v; break;
      case P.DECAY: this.decay = v; break;
      case P.SUSTAIN: this.sustain = v; break;
      case P.RELEASE: this.release = v; break;
      case P.FOLLOW: this.follow = v >= 0.5 ? 1 : 0; break;
      case P.THRESH: this.threshDb = v; break;
      case P.STEPS: this.steps = Math.max(2, Math.min(SEQ_MAX_STEPS, Math.round(v))); break;
      case P.WALK: this.walk = v; if (v === 0) this.walkOff = 0; break;
      case P.SLEW: this.slew = v; break;
      default: break;
    }
  }

  noteOn() {
    this.gates++;
    if (this.type === MOD_TYPE.ENV && !this.follow) this.envStage = 1; // riparte dal valore attuale
    if (this.retrig) this.pendingRetrig = 1;
  }

  noteOff() {
    if (this.gates > 0) this.gates--;
    if (this.type === MOD_TYPE.ENV && !this.follow && this.gates === 0 && this.envStage !== 0) this.envStage = 3;
  }

  /** Il clock del motore è tornato indietro (Start, Song Position): riparte dalla posizione 0. */
  clockReset() {
    this.trigBeat = 0;
    this.lastCycle = -1;
  }

  allNotesOff() {
    this.gates = 0;
    if (this.type === MOD_TYPE.ENV && !this.follow && this.envStage !== 0) this.envStage = 3;
  }

  /**
   * Calcola l'uscita per un blocco di n campioni.
   * beatPos: posizione del clock del motore in quarti; inPeak: picco dell'ingresso della traccia.
   */
  process(n, sampleRate, bpm, beatPos, inPeak) {
    if (this.pendingRetrig) {
      this.pendingRetrig = 0;
      this.trigBeat = beatPos;
      this.freePos = 0;
      this.lastCycle = -1;
    }
    switch (this.type) {
      case MOD_TYPE.ENV: this._env(n, sampleRate, inPeak); break;
      case MOD_TYPE.SEQ: this._seq(n, sampleRate, bpm, beatPos); break;
      default: this._lfo(n, sampleRate, beatPos); break;
    }
    return this.out;
  }

  // Posizione in cicli (LFO) o passi (SEQ) all'inizio del blocco; poi avanza il contatore libero.
  _position(n, sampleRate, beatPos) {
    let pos;
    if (this.sync) {
      pos = (beatPos - this.trigBeat) / MOD_DIVISIONS[this.div].beats;
      if (pos < 0) pos = 0;
    } else {
      pos = this.freePos;
      this.freePos += this.rate * n / sampleRate;
      if (this.freePos > 1e9) this.freePos -= 1e9; // nessuna perdita di precisione nel tempo
    }
    return pos;
  }

  _lfo(n, sampleRate, beatPos) {
    const p = this._position(n, sampleRate, beatPos) + this.phaseOff;
    const cycle = Math.floor(p);
    const ph = p - cycle;
    if (cycle !== this.lastCycle) {
      this.lastCycle = cycle;
      this.shPrev = this.shNext;
      this.shNext = this._rand() * 2 - 1;
    }
    let y;
    switch (this.shape) {
      case LFO_SHAPE.TRI: y = ph < 0.5 ? 4 * ph - 1 : 3 - 4 * ph; break;
      case LFO_SHAPE.SAW: y = 2 * ph - 1; break;
      case LFO_SHAPE.SQUARE: y = ph < 0.5 ? 1 : -1; break;
      case LFO_SHAPE.SH: y = this.shNext; break;
      case LFO_SHAPE.SMOOTH: y = this.shPrev + (this.shNext - this.shPrev) * (0.5 - 0.5 * Math.cos(Math.PI * ph)); break;
      default: y = Math.sin(2 * Math.PI * ph); break;
    }
    this.out = y;
  }

  _env(n, sampleRate, inPeak) {
    const dtMs = n * 1000 / sampleRate;
    if (this.follow) {
      // Envelope follower: picco con rilascio, soglia con isteresi.
      const rel = Math.exp(-dtMs / FOLLOW_RELEASE_MS);
      this.follower = inPeak > this.follower ? inPeak : this.follower * rel;
      const db = this.follower > 1e-6 ? 20 * Math.log10(this.follower) : -120;
      if (!this.followGate && db >= this.threshDb) {
        this.followGate = 1;
        this.envStage = 1;
      } else if (this.followGate && db < this.threshDb - FOLLOW_HYST_DB) {
        this.followGate = 0;
        if (this.envStage !== 0) this.envStage = 3;
      }
    }
    let e = this.env;
    switch (this.envStage) {
      case 1:
        e += dtMs / (this.attack > 0.1 ? this.attack : 0.1);
        if (e >= 1) { e = 1; this.envStage = 2; }
        break;
      case 2: {
        // decadimento esponenziale verso il sostegno: −40 dB del salto in DECAY ms
        const k = Math.exp(-4.6 * dtMs / (this.decay > 1 ? this.decay : 1));
        e = this.sustain + (e - this.sustain) * k;
        break;
      }
      case 3: {
        const k = Math.exp(-4.6 * dtMs / (this.release > 1 ? this.release : 1));
        e *= k;
        if (e < ENV_FLOOR) { e = 0; this.envStage = 0; }
        break;
      }
      default: break;
    }
    this.env = e;
    this.out = e;
  }

  _seq(n, sampleRate, bpm, beatPos) {
    const pos = this._position(n, sampleRate, beatPos);
    const abs = Math.floor(pos);
    if (abs !== this.lastCycle) {
      this.lastCycle = abs;
      const k = abs % this.steps;
      this.currentStep = k;
      if (this._rand() < this.stepProb[k]) this.seqTarget = this.stepVal[k];
      if (this.walk > 0) {
        let w = this.walkOff + (this._rand() * 2 - 1) * this.walk * 0.5;
        if (w > 1) w = 2 - w; else if (w < -1) w = -2 - w; // riflessione ai bordi
        this.walkOff = w;
      }
    }
    let target = this.seqTarget + this.walkOff;
    if (target > 1) target = 1; else if (target < -1) target = -1;
    if (this.slew > 0) {
      // slew: frazione della durata di un passo
      const stepSec = this.sync ? MOD_DIVISIONS[this.div].beats * 60 / bpm : 1 / (this.rate > 0.001 ? this.rate : 0.001);
      const tau = this.slew * stepSec * 0.5;
      const c = 1 - Math.exp(-(n / sampleRate) / tau);
      this.out += (target - this.out) * c;
    } else {
      this.out = target;
    }
  }
}
