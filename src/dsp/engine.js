// Motore completo: N tracce sommate → volume master → limiter.
// Nessun riferimento a Web Audio: l'AudioWorkletProcessor è solo un involucro.

import { MODULE } from './ids.js';
import { Smoother } from './smoother.js';
import { Track, LEVEL_FLOOR_DB, SOURCE_INPUT } from './track.js';
import { Limiter } from './limiter.js';
import { emptyTargetTable } from './modMatrix.js';
import { Clock } from './clock.js';

export const ENGINE_PARAM = Object.freeze({
  BPM: 0,
  MASTER_LEVEL: 1, // dB
});

export class Engine {
  /** modTable: tabella dei parametri modulabili (dal registro), uguale per tutte le tracce. */
  constructor(numTracks, maxTapeSeconds = 60, modTable = emptyTargetTable()) {
    this.numTracks = numTracks;
    this.tracks = [];
    for (let t = 0; t < numTracks; t++) {
      const tr = new Track(maxTapeSeconds, modTable, t + 1);
      tr.grains.setSeed(0x9e3779b9 + t * 7919); // ogni traccia ha la sua sequenza casuale
      this.tracks.push(tr);
    }
    this.limiter = new Limiter();
    this.sMaster = new Smoother(1);
    this.bpm = 120;
    this.clock = new Clock(); // in quarti: base dei modulatori sincronizzati, interno o MIDI
    this.clockResets = 0;
    this.maxBlockSize = 0;
    this.mixL = null; this.mixR = null;
    this.tmpL = null; this.tmpR = null;
    this.masterPeakL = 0;
    this.masterPeakR = 0;
    // Uscita master del blocco precedente: sorgente per il ricampionamento interno.
    this.fbL = null; this.fbR = null;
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
    this.fbL = new Float32Array(maxBlockSize);
    this.fbR = new Float32Array(maxBlockSize);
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

  setTargetBase(track, t, value) {
    if (track >= 0 && track < this.numTracks) this.tracks[track].setTargetBase(t, value);
  }

  command(track, cmd) {
    if (track >= 0 && track < this.numTracks) this.tracks[track].command(cmd);
  }

  noteOn(track, note, vel) {
    if (track >= 0 && track < this.numTracks) this.tracks[track].noteOn(note, vel);
  }

  noteOff(track, note) {
    if (track >= 0 && track < this.numTracks) this.tracks[track].noteOff(note);
  }

  loadSample(track, L, R, length) {
    if (track >= 0 && track < this.numTracks) this.tracks[track].beginLoad(L, R, length);
  }

  get beatPos() {
    return this.clock.beatPos;
  }

  // n ≤ maxBlockSize. Ogni traccia legge l'ingresso dal vivo oppure il master del blocco
  // precedente (ricampionamento: un blocco di ritardo, nessun anello istantaneo).
  process(inL, inR, outL, outR, n) {
    const mixL = this.mixL, mixR = this.mixR, tmpL = this.tmpL, tmpR = this.tmpR;
    const clock = this.clock;
    if (clock.resetCount !== this.clockResets) {
      this.clockResets = clock.resetCount;
      for (let t = 0; t < this.numTracks; t++) this.tracks[t].mods.clockReset();
    }
    for (let i = 0; i < n; i++) { mixL[i] = 0; mixR[i] = 0; }
    let anySolo = false;
    for (let t = 0; t < this.numTracks; t++) if (this.tracks[t].solo) anySolo = true;
    for (let t = 0; t < this.numTracks; t++) {
      const tr = this.tracks[t];
      tr.setSoloSilenced(anySolo && !tr.solo);
      tr.beatPos = clock.beatPos;
      const fromMaster = tr.input === SOURCE_INPUT.MASTER;
      tr.process(fromMaster ? this.fbL : inL, fromMaster ? this.fbR : inR, tmpL, tmpR, n);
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
    clock.advance(n, this.sampleRate, this.bpm);
    this.masterPeakL = pL;
    this.masterPeakR = pR;
    const fbL = this.fbL, fbR = this.fbR;
    for (let i = 0; i < n; i++) { fbL[i] = outL[i]; fbR[i] = outR[i]; }
    for (let i = n; i < this.maxBlockSize; i++) { fbL[i] = 0; fbR[i] = 0; }
  }
}
