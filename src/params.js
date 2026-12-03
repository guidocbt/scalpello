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
import { TRACK_PARAM } from './dsp/track.js';
import { TAPE_PARAM } from './dsp/tapeLooper.js';
import { SVF_PARAM } from './dsp/svf.js';

/** Tracce attive nel motore. Fase 1: una. Diventano 4 nella fase 2. */
export const NUM_TRACKS = 1;
/** Tracce mostrate nel selettore della UI. */
export const UI_TRACKS = 4;

export const PAGES = Object.freeze([
  { id: 'sorgente', name: 'Sorgente', enabled: true },
  { id: 'grani', name: 'Grani', enabled: false },
  { id: 'filtro', name: 'Filtro', enabled: true },
  { id: 'colore', name: 'Colore', enabled: false },
  { id: 'spazio', name: 'Spazio', enabled: false },
  { id: 'mod', name: 'Mod', enabled: false },
  { id: 'mix', name: 'Mix', enabled: false },
]);

// Campi: key, name, short (etichetta encoder), unit, min, max, def, curve ('lin'|'exp'),
// smoothMs (0 = nessuno), step (opzionale, quantizzazione del valore), bipolar (anello
// disegnato dal centro), module, mp (id del parametro nel modulo), page, slot (0..7).
const GLOBAL_DEFS = [
  { key: 'bpm', name: 'Tempo', short: 'BPM', unit: 'bpm', min: 40, max: 240, def: 120, curve: 'lin', smoothMs: 0, step: 0.1, module: MODULE.GLOBAL, mp: ENGINE_PARAM.BPM },
  { key: 'master.level', name: 'Volume master', short: 'MASTER', unit: 'dB', min: -60, max: 6, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.GLOBAL, mp: ENGINE_PARAM.MASTER_LEVEL },
];

const TRACK_DEFS = [
  // SORGENTE / Nastro
  { key: 'tape.speed', name: 'Varispeed', short: 'VELOC', unit: 'oct', min: -2, max: 2, def: 0, curve: 'lin', smoothMs: 30, bipolar: true, module: MODULE.TAPE, mp: TAPE_PARAM.SPEED, page: 'sorgente', slot: 0 },
  { key: 'tape.reverse', name: 'Reverse', short: 'REVERSE', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.TAPE, mp: TAPE_PARAM.REVERSE, page: 'sorgente', slot: 1 },
  { key: 'tape.start', name: 'Inizio loop', short: 'INIZIO', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, module: MODULE.TAPE, mp: TAPE_PARAM.START, page: 'sorgente', slot: 2 },
  { key: 'tape.length', name: 'Lunghezza loop', short: 'LUNGH', unit: '%', min: 0, max: 1, def: 1, curve: 'lin', smoothMs: 0, module: MODULE.TAPE, mp: TAPE_PARAM.LENGTH, page: 'sorgente', slot: 3 },
  { key: 'tape.xfade', name: 'Crossfade loop', short: 'XFADE', unit: 'ms', min: 1, max: 250, def: 10, curve: 'exp', smoothMs: 0, module: MODULE.TAPE, mp: TAPE_PARAM.XFADE, page: 'sorgente', slot: 4 },
  { key: 'tape.feedback', name: 'Feedback overdub', short: 'FEEDBK', unit: '%', min: 0, max: 1, def: 0.9, curve: 'lin', smoothMs: 20, module: MODULE.TAPE, mp: TAPE_PARAM.FEEDBACK, page: 'sorgente', slot: 5 },
  { key: 'tape.inGain', name: 'Guadagno ingresso', short: 'INGRESSO', unit: 'dB', min: -24, max: 24, def: 0, curve: 'lin', smoothMs: 20, bipolar: true, module: MODULE.TAPE, mp: TAPE_PARAM.INPUT_GAIN, page: 'sorgente', slot: 6 },
  { key: 'tape.monitor', name: 'Monitor ingresso', short: 'MONITOR', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.TAPE, mp: TAPE_PARAM.MONITOR, page: 'sorgente', slot: 7 },
  { key: 'tape.quantize', name: 'Quantizza alla battuta', short: 'QUANT', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.TAPE, mp: TAPE_PARAM.QUANTIZE },

  // FILTRO
  { key: 'filter.cutoff', name: 'Cutoff', short: 'CUTOFF', unit: 'Hz', min: 20, max: 20000, def: 20000, curve: 'exp', smoothMs: 15, module: MODULE.FILTER, mp: SVF_PARAM.CUTOFF, page: 'filtro', slot: 0 },
  { key: 'filter.resonance', name: 'Risonanza', short: 'RISON', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 15, module: MODULE.FILTER, mp: SVF_PARAM.RESONANCE, page: 'filtro', slot: 1 },
  { key: 'filter.morph', name: 'Modo filtro', short: 'MODO', unit: 'mode', min: 0, max: 3, def: 0, curve: 'lin', smoothMs: 15, module: MODULE.FILTER, mp: SVF_PARAM.MORPH, page: 'filtro', slot: 2 },
  { key: 'filter.drive', name: 'Drive', short: 'DRIVE', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 15, module: MODULE.FILTER, mp: SVF_PARAM.DRIVE, page: 'filtro', slot: 3 },

  // Livello di traccia: temporaneamente sulla pagina FILTRO finché non arriva MIX (fase 2).
  { key: 'track.level', name: 'Volume traccia', short: 'LIVELLO', unit: 'dB', min: -60, max: 6, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.TRACK, mp: TRACK_PARAM.LEVEL, page: 'filtro', slot: 7 },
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

export function trackParamsForPage(track, page) {
  const out = new Array(8).fill(null);
  if (track < 0 || track >= NUM_TRACKS) return out;
  for (const p of PARAMS) {
    if (p.track === track && p.page === page && p.slot !== undefined) out[p.slot] = p;
  }
  return out;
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
