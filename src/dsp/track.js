// Una traccia: SORGENTE (Nastro | Poly | Slice) → GRANI → FILTRO → COLORE → SPAZIO
// → livello, pan, mute/solo.

import { MODULE } from './ids.js';
import { Smoother } from './smoother.js';
import { SampleBuffer } from './sampleBuffer.js';
import { TapeLooper } from './tapeLooper.js';
import { Sampler } from './sampler.js';
import { SvfFilter } from './svf.js';
import { GrainCloud } from './grains.js';
import { ColorStage } from './color.js';
import { SpaceStage } from './space.js';

export const TRACK_PARAM = Object.freeze({
  LEVEL: 0, // dB, -60 = silenzio
  PAN: 1, // -1..+1 (bilanciamento)
  MUTE: 2, // 0/1
  SOLO: 3, // 0/1
  MODE: 4, // SOURCE_MODE
  INPUT: 5, // SOURCE_INPUT
});

export const SOURCE_MODE = Object.freeze({ TAPE: 0, POLY: 1, SLICE: 2 });
export const SOURCE_INPUT = Object.freeze({ LIVE: 0, MASTER: 1 });

export const LEVEL_FLOOR_DB = -60;
const MUTE_FADE_MS = 8;
const QUARTER_PI = Math.PI / 4;

export class Track {
  constructor(maxTapeSeconds = 60) {
    this.sample = new SampleBuffer(maxTapeSeconds);
    this.tape = new TapeLooper(this.sample);
    this.sampler = new Sampler(this.sample);
    this.grains = new GrainCloud();
    this.filter = new SvfFilter();
    this.color = new ColorStage();
    this.space = new SpaceStage();
    this.sLevel = new Smoother(1);
    this.sPan = new Smoother(0);
    this.sAudible = new Smoother(1); // mute/solo
    this.mode = SOURCE_MODE.TAPE;
    this.input = SOURCE_INPUT.LIVE;
    this.mute = 0;
    this.solo = 0;
    this.bufL = null;
    this.bufR = null;
    this.peakL = 0;
    this.peakR = 0;
  }

  setSmoothingMs(module, id, ms) {
    switch (module) {
      case MODULE.TRACK:
        if (id === TRACK_PARAM.LEVEL) this.sLevel.setTime(ms);
        else if (id === TRACK_PARAM.PAN) this.sPan.setTime(ms);
        break;
      case MODULE.TAPE: this.tape.setSmoothingMs(id, ms); break;
      case MODULE.SAMPLER: this.sampler.setSmoothingMs(id, ms); break;
      case MODULE.GRAINS: this.grains.setSmoothingMs(id, ms); break;
      case MODULE.FILTER: this.filter.setSmoothingMs(id, ms); break;
      case MODULE.COLOR: this.color.setSmoothingMs(id, ms); break;
      case MODULE.SPACE: this.space.setSmoothingMs(id, ms); break;
      default: break;
    }
  }

  prepare(sampleRate, maxBlockSize) {
    this.bufL = new Float32Array(maxBlockSize);
    this.bufR = new Float32Array(maxBlockSize);
    this.tape.prepare(sampleRate, maxBlockSize); // prepara anche il buffer condiviso
    this.sampler.prepare(sampleRate, maxBlockSize);
    this.grains.prepare(sampleRate, maxBlockSize);
    this.filter.prepare(sampleRate, maxBlockSize);
    this.color.prepare(sampleRate, maxBlockSize);
    this.space.prepare(sampleRate, maxBlockSize);
    this.sLevel.prepare(sampleRate);
    this.sPan.prepare(sampleRate);
    this.sAudible.prepare(sampleRate);
    this.sAudible.setTime(MUTE_FADE_MS);
  }

  setTempo(bpm) {
    this.tape.setTempo(bpm);
    this.space.setTempo(bpm);
  }

  setParam(module, id, value) {
    switch (module) {
      case MODULE.TRACK:
        switch (id) {
          case TRACK_PARAM.LEVEL:
            this.sLevel.setTarget(value <= LEVEL_FLOOR_DB ? 0 : Math.pow(10, value / 20));
            break;
          case TRACK_PARAM.PAN: this.sPan.setTarget(value); break;
          case TRACK_PARAM.MUTE: this.mute = value >= 0.5 ? 1 : 0; break;
          case TRACK_PARAM.SOLO: this.solo = value >= 0.5 ? 1 : 0; break;
          case TRACK_PARAM.MODE: this._setMode(Math.round(value)); break;
          case TRACK_PARAM.INPUT: this.input = value >= 0.5 ? SOURCE_INPUT.MASTER : SOURCE_INPUT.LIVE; break;
          default: break;
        }
        break;
      case MODULE.TAPE: this.tape.setParam(id, value); break;
      case MODULE.SAMPLER: this.sampler.setParam(id, value); break;
      case MODULE.GRAINS: this.grains.setParam(id, value); break;
      case MODULE.FILTER: this.filter.setParam(id, value); break;
      case MODULE.COLOR: this.color.setParam(id, value); break;
      case MODULE.SPACE: this.space.setParam(id, value); break;
      default: break;
    }
  }

  _setMode(m) {
    if (m < 0 || m > 2) m = 0;
    this.mode = m;
    this.tape.setPlaybackEnabled(m === SOURCE_MODE.TAPE);
    this.sampler.setMode(m); // SAMPLER_MODE coincide con SOURCE_MODE (0 = spento)
  }

  command(cmd) {
    this.tape.command(cmd);
  }

  noteOn(note, vel) {
    this.sampler.noteOn(note, vel);
  }

  noteOff(note) {
    this.sampler.noteOff(note);
  }

  beginLoad(L, R, length) {
    this.sampler.allNotesOff(true);
    this.tape.beginLoad(L, R, length);
  }

  /** Chiamato dal motore a ogni blocco: true se un'altra traccia è in solo e questa no. */
  setSoloSilenced(silenced) {
    this.sAudible.setTarget(this.mute || silenced ? 0 : 1);
  }

  process(inL, inR, outL, outR, n) {
    const bL = this.bufL, bR = this.bufR;
    this.tape.process(inL, inR, bL, bR, n);
    this.sampler.processAdd(bL, bR, n);
    this.grains.process(bL, bR, bL, bR, n);
    this.filter.process(bL, bR, bL, bR, n);
    this.color.process(bL, bR, bL, bR, n);
    this.space.process(bL, bR, bL, bR, n);
    let pL = 0, pR = 0;
    for (let i = 0; i < n; i++) {
      const g = this.sLevel.next() * this.sAudible.next();
      const pan = this.sPan.next();
      // Bilanciamento a potenza costante: al centro entrambi i canali a guadagno 1.
      const gL = pan > 0 ? Math.cos(pan * 2 * QUARTER_PI) : 1;
      const gR = pan < 0 ? Math.cos(-pan * 2 * QUARTER_PI) : 1;
      const l = bL[i] * g * gL;
      const r = bR[i] * g * gR;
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
