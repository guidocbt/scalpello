// Registro centrale dei parametri. Dati puri: lo usano UI, worklet, modulatori, MIDI learn
// e salvataggio. L'indice di un parametro è stabile all'interno di una versione e diventa
// l'indice nell'array condiviso (SharedArrayBuffer) dei valori.
//
// Layout degli indici: [globali][traccia 1][traccia 2]...
//   index = GLOBAL_COUNT + track * TRACK_PARAM_COUNT + local
//
// Valori "plain" (nelle unità del parametro) ovunque; le curve servono solo per
// convertire da/verso lo spazio normalizzato 0..1 usato da encoder e modulatori.

import { MODULE } from './dsp/ids.js';
import { ENGINE_PARAM } from './dsp/engine.js';
import { TRACK_PARAM, SOURCE_MODE } from './dsp/track.js';
import { SAMPLER_PARAM } from './dsp/sampler.js';
import { GRAIN_PARAM } from './dsp/grains.js';
import { TAPE_PARAM } from './dsp/tapeLooper.js';
import { SVF_PARAM } from './dsp/svf.js';

/** Tracce attive nel motore. */
export const NUM_TRACKS = 4;
/** Tracce mostrate nel selettore della UI. */
export const UI_TRACKS = 4;

export const PAGES = Object.freeze([
  { id: 'sorgente', name: 'Sorgente', enabled: true },
  { id: 'grani', name: 'Grani', enabled: true, phase: 3 },
  { id: 'filtro', name: 'Filtro', enabled: true },
  { id: 'colore', name: 'Colore', enabled: false, phase: 4 },
  { id: 'spazio', name: 'Spazio', enabled: false, phase: 4 },
  { id: 'mod', name: 'Mod', enabled: false, phase: 5 },
  { id: 'mix', name: 'Mix', enabled: true },
]);

// Campi: key, name, short (etichetta encoder), unit, min, max, def, curve ('lin'|'exp'),
// smoothMs (0 = nessuno), step (opzionale, quantizzazione del valore), bipolar (anello
// disegnato dal centro), module, mp (id del parametro nel modulo), page, slot (0..7),
// mode (solo pagina SORGENTE: modalità della sorgente in cui il parametro è visibile).
// Gli slot 8..15 formano il banco B della pagina (encoder 1–8 dopo il cambio banco).
const GLOBAL_DEFS = [
  { key: 'bpm', name: 'Tempo', short: 'BPM', unit: 'bpm', min: 40, max: 240, def: 120, curve: 'lin', smoothMs: 0, step: 0.1, module: MODULE.GLOBAL, mp: ENGINE_PARAM.BPM },
  { key: 'master.level', name: 'Volume master', short: 'MASTER', unit: 'dB', min: -60, max: 6, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.GLOBAL, mp: ENGINE_PARAM.MASTER_LEVEL },
];

const TRACK_DEFS = [
  // SORGENTE / Nastro
  { key: 'tape.speed', name: 'Varispeed', short: 'VELOC', unit: 'oct', min: -2, max: 2, def: 0, curve: 'lin', smoothMs: 30, bipolar: true, module: MODULE.TAPE, mp: TAPE_PARAM.SPEED, mode: SOURCE_MODE.TAPE, page: 'sorgente', slot: 0 },
  { key: 'tape.reverse', name: 'Reverse', short: 'REVERSE', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.TAPE, mp: TAPE_PARAM.REVERSE, mode: SOURCE_MODE.TAPE, page: 'sorgente', slot: 1 },
  { key: 'tape.start', name: 'Inizio loop', short: 'INIZIO', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, module: MODULE.TAPE, mp: TAPE_PARAM.START, mode: SOURCE_MODE.TAPE, page: 'sorgente', slot: 2 },
  { key: 'tape.length', name: 'Lunghezza loop', short: 'LUNGH', unit: '%', min: 0, max: 1, def: 1, curve: 'lin', smoothMs: 0, module: MODULE.TAPE, mp: TAPE_PARAM.LENGTH, mode: SOURCE_MODE.TAPE, page: 'sorgente', slot: 3 },
  { key: 'tape.xfade', name: 'Crossfade loop', short: 'XFADE', unit: 'ms', min: 1, max: 250, def: 10, curve: 'exp', smoothMs: 0, module: MODULE.TAPE, mp: TAPE_PARAM.XFADE, mode: SOURCE_MODE.TAPE, page: 'sorgente', slot: 4 },
  { key: 'tape.feedback', name: 'Feedback overdub', short: 'FEEDBK', unit: '%', min: 0, max: 1, def: 0.9, curve: 'lin', smoothMs: 20, module: MODULE.TAPE, mp: TAPE_PARAM.FEEDBACK, mode: SOURCE_MODE.TAPE, page: 'sorgente', slot: 5 },
  { key: 'tape.inGain', name: 'Guadagno ingresso', short: 'INGRESSO', unit: 'dB', min: -24, max: 24, def: 0, curve: 'lin', smoothMs: 20, bipolar: true, module: MODULE.TAPE, mp: TAPE_PARAM.INPUT_GAIN, mode: SOURCE_MODE.TAPE, page: 'sorgente', slot: 6 },
  { key: 'tape.monitor', name: 'Monitor ingresso', short: 'MONITOR', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.TAPE, mp: TAPE_PARAM.MONITOR, mode: SOURCE_MODE.TAPE, page: 'sorgente', slot: 7 },
  { key: 'tape.quantize', name: 'Quantizza alla battuta', short: 'QUANT', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.TAPE, mp: TAPE_PARAM.QUANTIZE },

  // GRANI — banco A
  { key: 'grains.position', name: 'Posizione', short: 'POSIZ', unit: '%', min: 0, max: 1, def: 0.1, curve: 'lin', smoothMs: 0, module: MODULE.GRAINS, mp: GRAIN_PARAM.POSITION, page: 'grani', slot: 0 },
  { key: 'grains.size', name: 'Dimensione grano', short: 'DIMENS', unit: 'ms', min: 5, max: 1000, def: 120, curve: 'exp', smoothMs: 0, module: MODULE.GRAINS, mp: GRAIN_PARAM.SIZE, page: 'grani', slot: 1 },
  { key: 'grains.density', name: 'Densità', short: 'DENSITÀ', unit: 'Hz', min: 1, max: 200, def: 20, curve: 'exp', smoothMs: 0, module: MODULE.GRAINS, mp: GRAIN_PARAM.DENSITY, page: 'grani', slot: 2 },
  { key: 'grains.spray', name: 'Spray di posizione', short: 'SPRAY', unit: '%', min: 0, max: 1, def: 0.05, curve: 'lin', smoothMs: 0, module: MODULE.GRAINS, mp: GRAIN_PARAM.SPRAY, page: 'grani', slot: 3 },
  { key: 'grains.pitch', name: 'Pitch', short: 'PITCH', unit: 'st', min: -24, max: 24, def: 0, curve: 'lin', smoothMs: 0, bipolar: true, module: MODULE.GRAINS, mp: GRAIN_PARAM.PITCH, page: 'grani', slot: 4 },
  { key: 'grains.pitchRand', name: 'Pitch casuale', short: 'PITCH RND', unit: 'st', min: 0, max: 24, def: 0, curve: 'lin', smoothMs: 0, module: MODULE.GRAINS, mp: GRAIN_PARAM.PITCH_RAND, page: 'grani', slot: 5 },
  { key: 'grains.spread', name: 'Spread stereo', short: 'SPREAD', unit: '%', min: 0, max: 1, def: 0.5, curve: 'lin', smoothMs: 0, module: MODULE.GRAINS, mp: GRAIN_PARAM.SPREAD, page: 'grani', slot: 6 },
  { key: 'grains.mix', name: 'Mix grani', short: 'MIX', unit: '%', min: 0, max: 1, def: 0.5, curve: 'lin', smoothMs: 20, module: MODULE.GRAINS, mp: GRAIN_PARAM.MIX, page: 'grani', slot: 7 },
  // GRANI — banco B
  { key: 'grains.reverse', name: 'Probabilità reverse', short: 'REVERSE', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, module: MODULE.GRAINS, mp: GRAIN_PARAM.REVERSE, page: 'grani', slot: 8 },
  { key: 'grains.shape', name: 'Inviluppo del grano', short: 'FORMA', unit: 'shape', min: 0, max: 2, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.GRAINS, mp: GRAIN_PARAM.SHAPE, page: 'grani', slot: 9 },
  // GRANI — pulsanti
  { key: 'grains.on', name: 'Grani attivi', short: 'ON', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.GRAINS, mp: GRAIN_PARAM.ON, button: 'grani' },
  { key: 'grains.freeze', name: 'Freeze', short: 'FREEZE', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.GRAINS, mp: GRAIN_PARAM.FREEZE, button: 'grani' },

  // FILTRO
  { key: 'filter.cutoff', name: 'Cutoff', short: 'CUTOFF', unit: 'Hz', min: 20, max: 20000, def: 20000, curve: 'exp', smoothMs: 15, module: MODULE.FILTER, mp: SVF_PARAM.CUTOFF, page: 'filtro', slot: 0 },
  { key: 'filter.resonance', name: 'Risonanza', short: 'RISON', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 15, module: MODULE.FILTER, mp: SVF_PARAM.RESONANCE, page: 'filtro', slot: 1 },
  { key: 'filter.morph', name: 'Modo filtro', short: 'MODO', unit: 'mode', min: 0, max: 3, def: 0, curve: 'lin', smoothMs: 15, module: MODULE.FILTER, mp: SVF_PARAM.MORPH, page: 'filtro', slot: 2 },
  { key: 'filter.drive', name: 'Drive', short: 'DRIVE', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 15, module: MODULE.FILTER, mp: SVF_PARAM.DRIVE, page: 'filtro', slot: 3 },

  // SORGENTE / Poly
  { key: 'poly.start', name: 'Inizio campione', short: 'INIZIO', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.POLY_START, mode: SOURCE_MODE.POLY, page: 'sorgente', slot: 0 },
  { key: 'poly.end', name: 'Fine campione', short: 'FINE', unit: '%', min: 0, max: 1, def: 1, curve: 'lin', smoothMs: 0, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.POLY_END, mode: SOURCE_MODE.POLY, page: 'sorgente', slot: 1 },
  { key: 'poly.tune', name: 'Intonazione', short: 'TUNE', unit: 'st', min: -24, max: 24, def: 0, curve: 'lin', smoothMs: 20, bipolar: true, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.POLY_TUNE, mode: SOURCE_MODE.POLY, page: 'sorgente', slot: 2 },
  { key: 'poly.glide', name: 'Glide', short: 'GLIDE', unit: 'ms', min: 1, max: 2000, def: 1, curve: 'exp', smoothMs: 0, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.POLY_GLIDE, mode: SOURCE_MODE.POLY, page: 'sorgente', slot: 3 },
  { key: 'poly.attack', name: 'Attacco', short: 'ATTACCO', unit: 'ms', min: 1, max: 5000, def: 5, curve: 'exp', smoothMs: 0, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.POLY_ATTACK, mode: SOURCE_MODE.POLY, page: 'sorgente', slot: 4 },
  { key: 'poly.decay', name: 'Decadimento', short: 'DECAD', unit: 'ms', min: 1, max: 5000, def: 300, curve: 'exp', smoothMs: 0, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.POLY_DECAY, mode: SOURCE_MODE.POLY, page: 'sorgente', slot: 5 },
  { key: 'poly.sustain', name: 'Sostegno', short: 'SOSTEGNO', unit: '%', min: 0, max: 1, def: 1, curve: 'lin', smoothMs: 0, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.POLY_SUSTAIN, mode: SOURCE_MODE.POLY, page: 'sorgente', slot: 6 },
  { key: 'poly.release', name: 'Rilascio', short: 'RILASCIO', unit: 'ms', min: 1, max: 10000, def: 300, curve: 'exp', smoothMs: 0, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.POLY_RELEASE, mode: SOURCE_MODE.POLY, page: 'sorgente', slot: 7 },

  // SORGENTE / Slice
  { key: 'slice.count', name: 'Numero di fette', short: 'FETTE', unit: 'int', min: 4, max: 64, def: 16, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.SLICE_COUNT, mode: SOURCE_MODE.SLICE, page: 'sorgente', slot: 0 },
  { key: 'slice.detect', name: 'Fette da transienti', short: 'TRANSIENTI', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.SLICE_DETECT, mode: SOURCE_MODE.SLICE, page: 'sorgente', slot: 1 },
  { key: 'slice.sens', name: 'Sensibilità transienti', short: 'SENSIB', unit: '%', min: 0, max: 1, def: 0.5, curve: 'lin', smoothMs: 0, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.SLICE_SENS, mode: SOURCE_MODE.SLICE, page: 'sorgente', slot: 2 },
  { key: 'slice.tune', name: 'Intonazione', short: 'TUNE', unit: 'st', min: -24, max: 24, def: 0, curve: 'lin', smoothMs: 20, bipolar: true, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.SLICE_TUNE, mode: SOURCE_MODE.SLICE, page: 'sorgente', slot: 3 },
  { key: 'slice.attack', name: 'Attacco', short: 'ATTACCO', unit: 'ms', min: 1, max: 1000, def: 1, curve: 'exp', smoothMs: 0, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.SLICE_ATTACK, mode: SOURCE_MODE.SLICE, page: 'sorgente', slot: 4 },
  { key: 'slice.release', name: 'Rilascio', short: 'RILASCIO', unit: 'ms', min: 2, max: 2000, def: 10, curve: 'exp', smoothMs: 0, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.SLICE_RELEASE, mode: SOURCE_MODE.SLICE, page: 'sorgente', slot: 5 },
  { key: 'slice.oneshot', name: 'One-shot', short: 'ONE-SHOT', unit: 'switch', min: 0, max: 1, def: 1, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.SLICE_ONESHOT, mode: SOURCE_MODE.SLICE, page: 'sorgente', slot: 6 },
  { key: 'slice.reverse', name: 'Fette al contrario', short: 'REVERSE', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.SAMPLER, mp: SAMPLER_PARAM.SLICE_REVERSE, mode: SOURCE_MODE.SLICE, page: 'sorgente', slot: 7 },

  // Sorgente: selettori (pulsanti, non encoder)
  { key: 'source.mode', name: 'Modalità sorgente', short: 'MODO', unit: 'srcmode', min: 0, max: 2, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.TRACK, mp: TRACK_PARAM.MODE },
  { key: 'source.input', name: 'Ingresso di registrazione', short: 'INGR', unit: 'srcinput', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.TRACK, mp: TRACK_PARAM.INPUT },

  // MIX (la pagina mostra livello e pan di tutte e 4 le tracce; mute/solo sono pulsanti)
  { key: 'track.level', name: 'Volume traccia', short: 'VOL', unit: 'dB', min: -60, max: 6, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.TRACK, mp: TRACK_PARAM.LEVEL },
  { key: 'track.pan', name: 'Pan traccia', short: 'PAN', unit: 'pan', min: -1, max: 1, def: 0, curve: 'lin', smoothMs: 20, bipolar: true, module: MODULE.TRACK, mp: TRACK_PARAM.PAN },
  { key: 'track.mute', name: 'Mute', short: 'MUTE', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.TRACK, mp: TRACK_PARAM.MUTE },
  { key: 'track.solo', name: 'Solo', short: 'SOLO', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.TRACK, mp: TRACK_PARAM.SOLO },
];

export const GLOBAL_COUNT = GLOBAL_DEFS.length;
export const TRACK_PARAM_COUNT = TRACK_DEFS.length;
export const PARAM_COUNT = GLOBAL_COUNT + NUM_TRACKS * TRACK_PARAM_COUNT;

function build() {
  const list = [];
  for (const d of GLOBAL_DEFS) {
    list.push(Object.freeze({ ...d, id: d.key, index: list.length, track: -1 }));
  }
  for (let t = 0; t < NUM_TRACKS; t++) {
    for (const d of TRACK_DEFS) {
      list.push(Object.freeze({ ...d, id: `t${t + 1}.${d.key}`, index: list.length, track: t }));
    }
  }
  return Object.freeze(list);
}

export const PARAMS = build();

const byId = new Map(PARAMS.map((p) => [p.id, p.index]));

/** Tabelle di instradamento, comode da copiare in C++ come array statici. */
export const ROUTE_TRACK = Int8Array.from(PARAMS, (p) => p.track);
export const ROUTE_MODULE = Uint8Array.from(PARAMS, (p) => p.module);
export const ROUTE_ID = Uint8Array.from(PARAMS, (p) => p.mp);

export function paramIndex(id) {
  const i = byId.get(id);
  if (i === undefined) throw new Error(`Parametro sconosciuto: ${id}`);
  return i;
}

export function trackParamIndex(track, key) {
  return paramIndex(`t${track + 1}.${key}`);
}

/**
 * Gli 8 parametri mostrati dagli encoder per una pagina. La pagina SORGENTE dipende dalla
 * modalità della sorgente; la pagina MIX mostra volume (1–4) e pan (5–8) di tutte le tracce.
 */
export function trackParamsForPage(track, page, mode = 0, bank = 0) {
  const out = new Array(8).fill(null);
  if (page === 'mix') {
    for (let t = 0; t < NUM_TRACKS && t < 4; t++) {
      out[t] = PARAMS[trackParamIndex(t, 'track.level')];
      out[t + 4] = PARAMS[trackParamIndex(t, 'track.pan')];
    }
    return out;
  }
  if (track < 0 || track >= NUM_TRACKS) return out;
  for (const p of PARAMS) {
    if (p.track !== track || p.page !== page || p.slot === undefined) continue;
    if (p.mode !== undefined && p.mode !== mode) continue;
    const k = p.slot - bank * 8;
    if (k >= 0 && k < 8) out[k] = p;
  }
  return out;
}

/** Numero di banchi da 8 encoder di una pagina (per la traccia 1, uguale per tutte). */
export function pageBanks(page) {
  let maxSlot = 0;
  for (const p of PARAMS) if (p.track === 0 && p.page === page && p.slot > maxSlot) maxSlot = p.slot;
  return Math.floor(maxSlot / 8) + 1;
}

/** Parametri mostrati come pulsanti nella riga della pagina. */
export function pageButtons(track, page) {
  return PARAMS.filter((p) => p.track === track && p.button === page);
}

export function clampParam(p, v) {
  if (!(v >= p.min)) v = p.min; // gestisce anche NaN
  if (v > p.max) v = p.max;
  if (p.step) v = p.min + Math.round((v - p.min) / p.step) * p.step;
  return v > p.max ? p.max : v;
}

export function toNormalized(p, v) {
  v = clampParam(p, v);
  if (p.curve === 'exp') return Math.log(v / p.min) / Math.log(p.max / p.min);
  return (v - p.min) / (p.max - p.min);
}

export function fromNormalized(p, n) {
  n = n < 0 ? 0 : n > 1 ? 1 : n;
  const v = p.curve === 'exp'
    ? p.min * Math.pow(p.max / p.min, n)
    : p.min + n * (p.max - p.min);
  return clampParam(p, v);
}

export function defaultValues() {
  return Float32Array.from(PARAMS, (p) => p.def);
}
