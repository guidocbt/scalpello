// Una traccia: SORGENTE → (GRANI) → FILTRO → (COLORE) → (SPAZIO) → livello.
// Gli stadi tra parentesi arrivano nelle fasi successive.

import { MODULE } from './ids.js';
import { Smoother } from './smoother.js';
import { TapeLooper } from './tapeLooper.js';
import { SvfFilter } from './svf.js';

export const TRACK_PARAM = Object.freeze({
  LEVEL: 0, // dB, -60 = silenzio
});

export const LEVEL_FLOOR_DB = -60;

export class Track {
  constructor(maxTapeSeconds = 60) {
    this.tape = new TapeLooper(maxTapeSeconds);
    this.filter = new SvfFilter();
    this.sLevel = new Smoother(1);
    this.bufL = null;
    this.bufR = null;
    this.peakL = 0;
    this.peakR = 0;
  }

  setSmoothingMs(module, id, ms) {
    switch (module) {
      case MODULE.TRACK: if (id === TRACK_PARAM.LEVEL) this.sLevel.setTime(ms); break;
      case MODULE.TAPE: this.tape.setSmoothingMs(id, ms); break;
      case MODULE.FILTER: this.filter.setSmoothingMs(id, ms); break;
      default: break;
    }
  }

  prepare(sampleRate, maxBlockSize) {
    this.bufL = new Float32Array(maxBlockSize);
    this.bufR = new Float32Array(maxBlockSize);
    this.tape.prepare(sampleRate, maxBlockSize);
    this.filter.prepare(sampleRate, maxBlockSize);
    this.sLevel.prepare(sampleRate);
  }

  setTempo(bpm) {
    this.tape.setTempo(bpm);
  }

  setParam(module, id, value) {
    switch (module) {
      case MODULE.TRACK:
        if (id === TRACK_PARAM.LEVEL) {
          this.sLevel.setTarget(value <= LEVEL_FLOOR_DB ? 0 : Math.pow(10, value / 20));
        }
        break;
      case MODULE.TAPE: this.tape.setParam(id, value); break;
      case MODULE.FILTER: this.filter.setParam(id, value); break;
      default: break;
    }
  }

  command(cmd) {
    this.tape.command(cmd);
  }

  process(inL, inR, outL, outR, n) {
    const bL = this.bufL, bR = this.bufR;
    this.tape.process(inL, inR, bL, bR, n);
    this.filter.process(bL, bR, bL, bR, n);
    let pL = 0, pR = 0;
    for (let i = 0; i < n; i++) {
      const g = this.sLevel.next();
      const l = bL[i] * g;
      const r = bR[i] * g;
      outL[i] = l;
      outR[i] = r;
      const al = l < 0 ? -l : l;
      const ar = r < 0 ? -r : r;
      if (al > pL) pL = al;
      if (ar > pR) pR = ar;
    }
    this.peakL = pL;
    this.peakR = pR;
  }
}
