// Motore completo: N tracce sommate → volume master → limiter.
// Nessun riferimento a Web Audio: l'AudioWorkletProcessor è solo un involucro.

import { MODULE } from './ids.js';
import { Smoother } from './smoother.js';
import { Track, LEVEL_FLOOR_DB } from './track.js';
import { Limiter } from './limiter.js';

export const ENGINE_PARAM = Object.freeze({
  BPM: 0,
  MASTER_LEVEL: 1, // dB
});

export class Engine {
  constructor(numTracks, maxTapeSeconds = 60) {
    this.numTracks = numTracks;
    this.tracks = [];
    for (let t = 0; t < numTracks; t++) this.tracks.push(new Track(maxTapeSeconds));
    this.limiter = new Limiter();
    this.sMaster = new Smoother(1);
    this.bpm = 120;
    this.maxBlockSize = 0;
    this.mixL = null; this.mixR = null;
    this.tmpL = null; this.tmpR = null;
    this.masterPeakL = 0;
    this.masterPeakR = 0;
  }

  setSmoothingMs(track, module, id, ms) {
    if (module === MODULE.GLOBAL) {
      if (id === ENGINE_PARAM.MASTER_LEVEL) this.sMaster.setTime(ms);
      return;
    }
    if (track >= 0 && track < this.numTracks) this.tracks[track].setSmoothingMs(module, id, ms);
  }

  prepare(sampleRate, maxBlockSize) {
    this.sampleRate = sampleRate;
    this.maxBlockSize = maxBlockSize;
    this.mixL = new Float32Array(maxBlockSize);
    this.mixR = new Float32Array(maxBlockSize);
    this.tmpL = new Float32Array(maxBlockSize);
    this.tmpR = new Float32Array(maxBlockSize);
    for (const t of this.tracks) t.prepare(sampleRate, maxBlockSize);
    this.limiter.prepare(sampleRate, maxBlockSize);
    this.sMaster.prepare(sampleRate);
  }

  setParam(track, module, id, value) {
    if (module === MODULE.GLOBAL) {
      switch (id) {
        case ENGINE_PARAM.BPM:
          this.bpm = value;
          for (let t = 0; t < this.numTracks; t++) this.tracks[t].setTempo(value);
          break;
        case ENGINE_PARAM.MASTER_LEVEL:
          this.sMaster.setTarget(value <= LEVEL_FLOOR_DB ? 0 : Math.pow(10, value / 20));
          break;
        default:
          break;
      }
      return;
    }
    if (track >= 0 && track < this.numTracks) this.tracks[track].setParam(module, id, value);
  }

  command(track, cmd) {
    if (track >= 0 && track < this.numTracks) this.tracks[track].command(cmd);
  }

  // n ≤ maxBlockSize. Ogni traccia riceve lo stesso ingresso (routing per traccia in fase 2).
  process(inL, inR, outL, outR, n) {
    const mixL = this.mixL, mixR = this.mixR, tmpL = this.tmpL, tmpR = this.tmpR;
    for (let i = 0; i < n; i++) { mixL[i] = 0; mixR[i] = 0; }
    for (let t = 0; t < this.numTracks; t++) {
      this.tracks[t].process(inL, inR, tmpL, tmpR, n);
      for (let i = 0; i < n; i++) { mixL[i] += tmpL[i]; mixR[i] += tmpR[i]; }
    }
    for (let i = 0; i < n; i++) {
      const g = this.sMaster.next();
      mixL[i] *= g;
      mixR[i] *= g;
    }
    this.limiter.process(mixL, mixR, outL, outR, n);
    let pL = 0, pR = 0;
    for (let i = 0; i < n; i++) {
      const al = outL[i] < 0 ? -outL[i] : outL[i];
      const ar = outR[i] < 0 ? -outR[i] : outR[i];
      if (al > pL) pL = al;
      if (ar > pR) pR = ar;
    }
    this.masterPeakL = pL;
    this.masterPeakR = pR;
  }
}
