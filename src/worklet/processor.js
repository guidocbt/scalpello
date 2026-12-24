// Unico AudioWorkletProcessor: ospita l'intero motore e fa da ponte con la UI.
// Parametri: da SharedArrayBuffer (polling a ogni blocco) oppure da messaggi raggruppati.
import { Engine } from '../dsp/engine.js';
import {
  NUM_TRACKS, PARAMS, PARAM_COUNT, ROUTE_TRACK, ROUTE_MODULE, ROUTE_ID,
  GLOBAL_COUNT, TRACK_PARAM_COUNT, TARGET_OF_LOCAL, modTargetTable,
} from '../params.js';
import { NUM_MOD_SLOTS } from '../dsp/modulators.js';
import { TELE, TELE_SIZE, trackTele, BEAT_WRAP, FRAME_WRAP } from '../telemetry.js';
import { CLOCK_SOURCE } from '../dsp/clock.js';
import { MasterRecorder } from '../dsp/recorder.js';
import { TAPE_STATE } from '../dsp/tapeLooper.js';
import { PEAK_BIN_SHIFT } from '../dsp/sampleBuffer.js';
import { NUM_VOICES } from '../dsp/sampler.js';
import { MAX_GRAINS, GRAIN_PEAK_BINS } from '../dsp/grains.js';

const MAX_BLOCK = 128;
const METER_DECAY_PER_SEC = 0.05; // il picco scende al 5% in un secondo
const CPU_WINDOW_SEC = 1; // finestra lunga: con Date.now() (1 ms) la media diventa affidabile

// performance.now() non è garantito nell'AudioWorkletGlobalScope. Date.now() ha risoluzione
// di 1 ms ma, mediato su molti blocchi, dà una stima non distorta del tempo di calcolo.
const now = (typeof performance !== 'undefined' && typeof performance.now === 'function')
  ? () => performance.now()
  : () => Date.now();

class ScalpelloProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.engine = new Engine(NUM_TRACKS, 60, modTargetTable());
    for (const p of PARAMS) this.engine.setSmoothingMs(p.track, p.module, p.mp, p.smoothMs);
    this.engine.prepare(sampleRate, MAX_BLOCK);

    this.values = opts.paramSab ? new Float32Array(opts.paramSab) : null;
    this.lastValues = new Float64Array(PARAM_COUNT).fill(NaN);
    this.tele = opts.teleSab ? new Float32Array(opts.teleSab) : new Float32Array(TELE_SIZE);
    this.sharedTele = !!opts.teleSab;
    this.tele[TELE.SAMPLE_RATE] = sampleRate;

    // Valori iniziali: i default del registro (sovrascritti subito dalla UI).
    for (const p of PARAMS) this.applyParam(p.index, p.def);

    this.silence = new Float32Array(MAX_BLOCK);
    this.scratch = new Float32Array(MAX_BLOCK);
    this.meterDecay = Math.pow(METER_DECAY_PER_SEC, MAX_BLOCK / sampleRate);
    this.busyMs = 0;
    this.cpuBlocks = 0;
    this.cpuWindowBlocks = Math.max(1, Math.round((CPU_WINDOW_SEC * sampleRate) / MAX_BLOCK));
    this.teleEvery = Math.max(1, Math.round(sampleRate / MAX_BLOCK / 30)); // ~30 Hz
    this.teleCounter = 0;
    this.grainTeleCounter = 0;

    // Registrazione del master: il messaggio è preallocato, postMessage ne fa una copia.
    const recMsg = { type: 'mrec', L: null, R: null, n: 0 };
    this.recorder = new MasterRecorder((L, R, n) => {
      recMsg.L = L;
      recMsg.R = R;
      recMsg.n = n;
      this.port.postMessage(recMsg);
    });

    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  applyParam(index, value) {
    if (index < 0 || index >= PARAM_COUNT) return;
    this.lastValues[index] = value;
    const track = ROUTE_TRACK[index];
    if (track >= 0) {
      // I parametri modulabili passano dalla matrice: il valore dell'encoder è la base.
      const t = TARGET_OF_LOCAL[index - GLOBAL_COUNT - track * TRACK_PARAM_COUNT];
      if (t >= 0) { this.engine.setTargetBase(track, t, value); return; }
    }
    this.engine.setParam(track, ROUTE_MODULE[index], ROUTE_ID[index], value);
  }

  onMessage(msg) {
    switch (msg.type) {
      case 'params': {
        // Float32Array piatto: [indice, valore, indice, valore, ...]
        const d = msg.data;
        for (let i = 0; i + 1 < d.length; i += 2) this.applyParam(d[i] | 0, d[i + 1]);
        break;
      }
      case 'cmd':
        this.engine.command(msg.track, msg.cmd);
        break;
      case 'note':
        if (msg.on) this.engine.noteOn(msg.track, msg.note, msg.vel);
        else this.engine.noteOff(msg.track, msg.note);
        break;
      case 'clock': {
        const c = this.engine.clock;
        switch (msg.op) {
          case 'source': c.setSource(msg.value ? CLOCK_SOURCE.EXTERNAL : CLOCK_SOURCE.INTERNAL); break;
          case 'tick': for (let i = 0; i < (msg.count || 1); i++) c.tick(); break;
          case 'start': c.start(); break;
          case 'stop': c.stop(); break;
          case 'continue': c.continue(); break;
          case 'spp': c.songPosition(msg.value); break;
          default: break;
        }
        break;
      }
      case 'load':
        // I Float32Array arrivano trasferiti: il motore li copia a pezzi nel proprio buffer.
        this.engine.loadSample(msg.track, msg.L, msg.R, msg.length);
        break;
      case 'getSample': {
        // Copia a pezzi, su richiesta, per il salvataggio: un campione intero in un colpo
        // solo fermerebbe l'audio troppo a lungo.
        const tr = this.engine.tracks[msg.track];
        if (!tr) break;
        const sb = tr.sample;
        const state = tr.tape.state;
        const busy = state === TAPE_STATE.RECORDING || state === TAPE_STATE.OVERDUB || state === TAPE_STATE.LOADING;
        const length = state === TAPE_STATE.EMPTY ? 0 : sb.length;
        const end = Math.min(length, msg.offset + msg.count);
        const L = sb.L.slice(Math.min(msg.offset, end), end);
        const R = sb.R.slice(Math.min(msg.offset, end), end);
        this.port.postMessage({ type: 'sample', id: msg.id, busy, length, L, R }, [L.buffer, R.buffer]);
        break;
      }
      case 'masterRec':
        if (msg.on) this.recorder.start();
        else {
          this.recorder.stop();
          this.port.postMessage({ type: 'mrecEnd' });
        }
        break;
      case 'getPeaks': {
        const tr = this.engine.tracks[msg.track];
        if (!tr) break;
        const sb = tr.sample;
        const sm = tr.sampler;
        const bins = (sb.length >> PEAK_BIN_SHIFT) + 1;
        this.port.postMessage({
          type: 'peaks', track: msg.track, recLen: sb.length,
          peaks: sb.peaks.slice(0, bins),
          slices: sm.boundaries.slice(0, sm.numSlices + 1),
        });
        break;
      }
      default:
        break;
    }
  }

  pollSharedParams() {
    const v = this.values;
    const last = this.lastValues;
    for (let i = 0; i < PARAM_COUNT; i++) {
      const x = v[i];
      if (x !== last[i]) this.applyParam(i, x);
    }
  }

  decay(idx, v) {
    const old = this.tele[idx] * this.meterDecay;
    this.tele[idx] = v > old ? v : old;
  }

  writeTelemetry(n) {
    const e = this.engine;
    const c = e.clock;
    // I dati dei grani (≈ 450 valori per traccia) bastano a ~60 Hz: uno ogni 6 blocchi.
    this.grainTeleCounter = (this.grainTeleCounter + 1) % 6;
    const tele = this.tele;
    this.decay(TELE.MASTER_L, e.masterPeakL);
    this.decay(TELE.MASTER_R, e.masterPeakR);
    tele[TELE.LIMITER_GAIN] = e.limiter.minGain;
    tele[TELE.BEAT] = c.beatPos % BEAT_WRAP;
    tele[TELE.CLOCK_FRAME] = (currentFrame + n) % FRAME_WRAP;
    tele[TELE.CLOCK_RUN] = c.source === CLOCK_SOURCE.INTERNAL || (c.running && c.synced) ? 1 : 0;
    for (let t = 0; t < e.numTracks; t++) {
      const tr = e.tracks[t];
      const tape = tr.tape;
      this.decay(trackTele(t, TELE.T_PEAK_L), tr.peakL);
      this.decay(trackTele(t, TELE.T_PEAK_R), tr.peakR);
      tele[trackTele(t, TELE.T_STATE)] = tape.state;
      tele[trackTele(t, TELE.T_REC_LEN)] = tape.recLen;
      tele[trackTele(t, TELE.T_PLAYHEAD)] = tape.playhead();
      tele[trackTele(t, TELE.T_LOOP_START)] = tape.loopStart;
      tele[trackTele(t, TELE.T_LOOP_LEN)] = tape.loopLen;
      tele[trackTele(t, TELE.T_XFADE)] = tape.xfade;
      const sm = tr.sampler;
      tele[trackTele(t, TELE.T_PEAKS_VERSION)] = (tr.sample.version + sm.slicesVersion * 7919) % 1048576;
      tele[trackTele(t, TELE.T_MODE)] = tr.mode;
      tele[trackTele(t, TELE.T_LOAD_PROGRESS)] = tape.loadProgress;
      tele[trackTele(t, TELE.T_NUM_SLICES)] = sm.numSlices;
      tele[trackTele(t, TELE.T_LAST_SLICE)] = sm.lastSlice;
      if (tr.mode === 1) { // Poly: la regione mostrata è start..end
        const len = tr.sample.length;
        const a = Math.floor(Math.min(sm.polyStart, sm.polyEnd) * len);
        const b = Math.floor(Math.max(sm.polyStart, sm.polyEnd) * len);
        tele[trackTele(t, TELE.T_LOOP_START)] = a;
        tele[trackTele(t, TELE.T_LOOP_LEN)] = b - a;
        tele[trackTele(t, TELE.T_XFADE)] = 0;
      }
      for (let v = 0; v < NUM_VOICES; v++) tele[trackTele(t, TELE.T_VOICE_0 + v)] = sm.voicePosition(v);
      // Grani: solo quando servono (attivi o con grani in corso) per non sprecare tempo.
      const gc = tr.grains;
      tele[trackTele(t, TELE.T_GRAIN_COUNT)] = gc.activeCount;
      tele[trackTele(t, TELE.T_GRAIN_FROZEN)] = gc.freeze;
      const mods = tr.mods.mods;
      for (let s = 0; s < NUM_MOD_SLOTS; s++) {
        tele[trackTele(t, TELE.T_MOD_OUT_0 + s)] = mods[s].out;
        tele[trackTele(t, TELE.T_MOD_STEP_0 + s)] = mods[s].currentStep;
      }
      this.decay(trackTele(t, TELE.T_COMP_GR), tr.color.gainReductionDb);
      if (this.grainTeleCounter === 0) {
        const base = trackTele(t, 0);
        for (let g = 0; g < MAX_GRAINS; g++) {
          tele[base + TELE.T_GRAIN_DELAY_0 + g] = gc.grainDelay(g);
          tele[base + TELE.T_GRAIN_PITCH_0 + g] = gc.gPitch[g];
          tele[base + TELE.T_GRAIN_PHASE_0 + g] = gc.grainPhase(g);
        }
        for (let b = 0; b < GRAIN_PEAK_BINS; b++) {
          tele[base + TELE.T_GRAIN_BIN_DELAY_0 + b] = gc.binDelay(b);
          tele[base + TELE.T_GRAIN_PEAK_0 + b] = gc.peaks[b];
        }
      }
    }
  }

  process(inputs, outputs) {
    const t0 = now();
    if (this.values) this.pollSharedParams();

    const out = outputs[0];
    const outL = out[0];
    const outR = out[1] || this.scratch;
    const inp = inputs[0];
    const n = outL.length;
    let inL = inp && inp[0] ? inp[0] : this.silence;
    let inR = inp && inp[1] ? inp[1] : inL;

    if (n <= MAX_BLOCK) {
      if (inL.length < n) inL = this.silence;
      if (inR.length < n) inR = inL;
      this.engine.process(inL, inR, outL, outR, n);
    } else {
      // Quanti di rendering più grandi (renderSizeHint futuro): elabora a pezzi.
      for (let off = 0; off < n; off += MAX_BLOCK) {
        const m = Math.min(MAX_BLOCK, n - off);
        this.engine.process(
          inL.subarray(off, off + m), inR.subarray(off, off + m),
          outL.subarray(off, off + m), outR.subarray(off, off + m), m,
        );
      }
    }

    this.recorder.process(outL, outR, n);
    this.writeTelemetry(n);

    this.busyMs += now() - t0;
    if (++this.cpuBlocks >= this.cpuWindowBlocks) {
      const blockMs = (this.cpuBlocks * n * 1000) / sampleRate;
      this.tele[TELE.CPU] = this.busyMs / blockMs;
      this.busyMs = 0;
      this.cpuBlocks = 0;
    }

    if (!this.sharedTele && ++this.teleCounter >= this.teleEvery) {
      this.teleCounter = 0;
      this.port.postMessage({ type: 'tele', data: this.tele });
    }
    return true;
  }
}

registerProcessor('scalpello-engine', ScalpelloProcessor);
