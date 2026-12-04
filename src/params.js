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
import { COLOR_PARAM } from './dsp/color.js';
import { SPACE_PARAM, DELAY_DIVISIONS } from './dsp/space.js';
import {
  MOD_PARAM, MOD_SLOT_STRIDE, NUM_MOD_SLOTS, MOD_DESTS, SEQ_MAX_STEPS, MOD_DIVISIONS, MOD_TYPE,
} from './dsp/modulators.js';

/** Tracce attive nel motore. */
export const NUM_TRACKS = 4;
/** Tracce mostrate nel selettore della UI. */
export const UI_TRACKS = 4;

export const PAGES = Object.freeze([
  { id: 'sorgente', name: 'Sorgente', enabled: true, banks: ['SUONO', 'INGRESSO'] },
  { id: 'grani', name: 'Grani', enabled: true, phase: 3 },
  { id: 'filtro', name: 'Filtro', enabled: true },
  { id: 'colore', name: 'Colore', enabled: true, phase: 4, banks: ['SAT · COMP', 'TEMPI COMP'] },
  { id: 'spazio', name: 'Spazio', enabled: true, phase: 4, banks: ['DELAY', 'RIVERBERO'] },
  { id: 'mod', name: 'Mod', enabled: true, phase: 5 },
  { id: 'mix', name: 'Mix', enabled: true },
]);

// Campi: key, name, short (etichetta encoder), unit, min, max, def, curve ('lin'|'exp'),
// smoothMs (0 = nessuno), step (opzionale, quantizzazione del valore), bipolar (anello
// disegnato dal centro), module, mp (id del parametro nel modulo), page, slot (0..7),
// mode (solo pagina SORGENTE: modalità della sorgente in cui il parametro è visibile),
// slotByMode (slot diverso per ogni modalità: INGRESSO e MONITOR valgono in tutte).
// Gli slot 8..15 formano il banco B della pagina (encoder 1–8 dopo il cambio banco).
// when: [chiave, valore] — l'encoder compare solo se quel parametro della traccia vale così
// (es. tempo del delay libero o sincronizzato). button: pulsante nella riga della pagina.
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
  { key: 'tape.inGain', name: 'Guadagno ingresso', short: 'INGRESSO', unit: 'dB', min: -24, max: 24, def: 0, curve: 'lin', smoothMs: 20, bipolar: true, module: MODULE.TAPE, mp: TAPE_PARAM.INPUT_GAIN, page: 'sorgente', slot: 6, slotByMode: [6, 8, 8] },
  { key: 'tape.monitor', name: 'Monitor ingresso', short: 'MONITOR', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.TAPE, mp: TAPE_PARAM.MONITOR, page: 'sorgente', slot: 7, slotByMode: [7, 9, 9] },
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

  // COLORE — banco A
  { key: 'color.drive', name: 'Saturazione', short: 'DRIVE', unit: 'dB', min: 0, max: 36, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.COLOR, mp: COLOR_PARAM.DRIVE, page: 'colore', slot: 0 },
  { key: 'color.asym', name: 'Asimmetria', short: 'ASIMM', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.COLOR, mp: COLOR_PARAM.ASYM, page: 'colore', slot: 1 },
  { key: 'color.bits', name: 'Risoluzione', short: 'BIT', unit: 'bits', min: 1, max: 24, def: 24, curve: 'lin', smoothMs: 20, module: MODULE.COLOR, mp: COLOR_PARAM.BITS, page: 'colore', slot: 2 },
  { key: 'color.downsample', name: 'Riduzione di campionamento', short: 'DOWNSMP', unit: 'x', min: 1, max: 64, def: 1, curve: 'exp', smoothMs: 0, module: MODULE.COLOR, mp: COLOR_PARAM.DOWNSAMPLE, page: 'colore', slot: 3 },
  { key: 'color.tilt', name: 'EQ tilt', short: 'TILT', unit: 'dB', min: -12, max: 12, def: 0, curve: 'lin', smoothMs: 20, bipolar: true, module: MODULE.COLOR, mp: COLOR_PARAM.TILT, page: 'colore', slot: 4 },
  { key: 'color.threshold', name: 'Soglia compressore', short: 'SOGLIA', unit: 'dB', min: -60, max: 0, def: -18, curve: 'lin', smoothMs: 20, module: MODULE.COLOR, mp: COLOR_PARAM.THRESHOLD, page: 'colore', slot: 5 },
  { key: 'color.ratio', name: 'Rapporto compressore', short: 'RATIO', unit: 'ratio', min: 1, max: 20, def: 1, curve: 'exp', smoothMs: 20, module: MODULE.COLOR, mp: COLOR_PARAM.RATIO, page: 'colore', slot: 6 },
  { key: 'color.makeup', name: 'Guadagno di compensazione', short: 'MAKEUP', unit: 'dB', min: 0, max: 24, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.COLOR, mp: COLOR_PARAM.MAKEUP, page: 'colore', slot: 7 },
  // COLORE — banco B
  { key: 'color.attack', name: 'Attacco compressore', short: 'ATTACCO', unit: 'ms', min: 0.1, max: 100, def: 10, curve: 'exp', smoothMs: 0, module: MODULE.COLOR, mp: COLOR_PARAM.ATTACK, page: 'colore', slot: 8 },
  { key: 'color.release', name: 'Rilascio compressore', short: 'RILASCIO', unit: 'ms', min: 10, max: 2000, def: 150, curve: 'exp', smoothMs: 0, module: MODULE.COLOR, mp: COLOR_PARAM.RELEASE, page: 'colore', slot: 9 },

  // SPAZIO — banco A (delay)
  { key: 'space.time', name: 'Tempo delay', short: 'TEMPO', unit: 'ms', min: 10, max: 2000, def: 375, curve: 'exp', smoothMs: 0, module: MODULE.SPACE, mp: SPACE_PARAM.DLY_TIME, page: 'spazio', slot: 0, when: [['space.sync', 0]] },
  { key: 'space.div', name: 'Divisione delay', short: 'TEMPO', unit: 'div', min: 0, max: DELAY_DIVISIONS.length - 1, def: 6, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.SPACE, mp: SPACE_PARAM.DLY_DIV, page: 'spazio', slot: 0, when: [['space.sync', 1]] },
  { key: 'space.feedback', name: 'Feedback delay', short: 'FEEDBK', unit: '%', min: 0, max: 1, def: 0.4, curve: 'lin', smoothMs: 20, module: MODULE.SPACE, mp: SPACE_PARAM.DLY_FEEDBACK, page: 'spazio', slot: 1 },
  { key: 'space.pitch', name: 'Pitch nel feedback', short: 'PITCH FB', unit: 'st', min: -12, max: 12, def: 0, curve: 'lin', smoothMs: 0, step: 1, bipolar: true, module: MODULE.SPACE, mp: SPACE_PARAM.DLY_PITCH, page: 'spazio', slot: 2 },
  { key: 'space.tone', name: 'Tono del feedback', short: 'TONO', unit: 'tone', min: -1, max: 1, def: 0, curve: 'lin', smoothMs: 20, bipolar: true, module: MODULE.SPACE, mp: SPACE_PARAM.DLY_TONE, page: 'spazio', slot: 3 },
  { key: 'space.dlyMix', name: 'Mix delay', short: 'MIX DLY', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.SPACE, mp: SPACE_PARAM.DLY_MIX, page: 'spazio', slot: 4 },
  // SPAZIO — banco B (riverbero)
  { key: 'space.size', name: 'Dimensione riverbero', short: 'SIZE', unit: '%', min: 0, max: 1, def: 0.5, curve: 'lin', smoothMs: 150, module: MODULE.SPACE, mp: SPACE_PARAM.REV_SIZE, page: 'spazio', slot: 8 },
  { key: 'space.decay', name: 'Decadimento (RT60)', short: 'DECAY', unit: 'ms', min: 200, max: 30000, def: 2500, curve: 'exp', smoothMs: 0, module: MODULE.SPACE, mp: SPACE_PARAM.REV_DECAY, page: 'spazio', slot: 9 },
  { key: 'space.damp', name: 'Smorzamento', short: 'DAMP', unit: '%', min: 0, max: 1, def: 0.4, curve: 'lin', smoothMs: 20, module: MODULE.SPACE, mp: SPACE_PARAM.REV_DAMP, page: 'spazio', slot: 10 },
  { key: 'space.mod', name: 'Modulazione', short: 'MOD', unit: '%', min: 0, max: 1, def: 0.3, curve: 'lin', smoothMs: 20, module: MODULE.SPACE, mp: SPACE_PARAM.REV_MOD, page: 'spazio', slot: 11 },
  { key: 'space.shimmer', name: 'Shimmer (+12)', short: 'SHIMMER', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.SPACE, mp: SPACE_PARAM.REV_SHIMMER, page: 'spazio', slot: 12 },
  { key: 'space.revMix', name: 'Mix riverbero', short: 'MIX REV', unit: '%', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 20, module: MODULE.SPACE, mp: SPACE_PARAM.REV_MIX, page: 'spazio', slot: 13 },
  // SPAZIO — pulsanti
  { key: 'space.sync', name: 'Delay sincronizzato', short: 'SYNC', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.SPACE, mp: SPACE_PARAM.DLY_SYNC, button: 'spazio' },
  { key: 'space.pingpong', name: 'Ping-pong', short: 'PING-PONG', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.SPACE, mp: SPACE_PARAM.DLY_PINGPONG, button: 'spazio' },
  { key: 'space.freeze', name: 'Freeze', short: 'FREEZE', unit: 'switch', min: 0, max: 1, def: 0, curve: 'lin', smoothMs: 0, step: 1, module: MODULE.SPACE, mp: SPACE_PARAM.FREEZE, button: 'spazio' },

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

// ── Modulazione ────────────────────────────────────────────────────────────────────────
// Parametri che non si possono modulare: struttura della traccia, routing, comandi e
// l'analisi dei transienti (ricalcolarla a ogni blocco non ha senso).
const NO_MOD = new Set(['source.mode', 'source.input', 'track.mute', 'track.solo', 'tape.quantize',
  'slice.count', 'slice.detect', 'slice.sens']);

/** Indici locali (in TRACK_DEFS) dei parametri modulabili; il valore DEST è l'indice qui. */
export const MOD_TARGETS = Object.freeze(TRACK_DEFS.map((d, i) => (NO_MOD.has(d.key) ? -1 : i)).filter((i) => i >= 0));
export const MOD_TARGET_COUNT = MOD_TARGETS.length;

/** Nomi dei banchi della pagina MOD per tipo di modulatore. */
export const MOD_BANK_NAMES = Object.freeze([
  ['LFO', 'DEST'],
  ['ENV', 'DEST'],
  ['SEQ', 'V 1–8', 'V 9–16', 'P 1–8', 'P 9–16', 'DEST'],
]);

function modDefs() {
  const out = [];
  const P = MOD_PARAM;
  for (let s = 0; s < NUM_MOD_SLOTS; s++) {
    const k = (n) => `mod${s + 1}.${n}`;
    const T = k('type'), SYNC = k('sync'), FOLLOW = k('follow');
    const base = { module: MODULE.MOD, page: 'mod', modSlot: s, curve: 'lin', smoothMs: 0 };
    const mp = (l) => s * MOD_SLOT_STRIDE + l;
    const name = (n) => `Mod ${s + 1}: ${n}`;
    out.push(
      { ...base, key: T, name: name('tipo'), short: 'TIPO', unit: 'modtype', min: 0, max: 2, def: MOD_TYPE.LFO, step: 1, mp: mp(P.TYPE) },
      // LFO e SEQ
      { ...base, key: k('shape'), name: name('forma LFO'), short: 'FORMA', unit: 'lfoshape', min: 0, max: 5, def: 0, step: 1, mp: mp(P.SHAPE), slot: 0, when: [[T, MOD_TYPE.LFO]] },
      { ...base, key: k('rate'), name: name('velocità'), short: 'RATE', unit: 'Hz', min: 0.02, max: 40, def: 1, curve: 'exp', mp: mp(P.RATE), slot: 1, when: [[T, [MOD_TYPE.LFO, MOD_TYPE.SEQ]], [SYNC, 0]] },
      { ...base, key: k('div'), name: name('divisione'), short: 'RATE', unit: 'moddiv', min: 0, max: MOD_DIVISIONS.length - 1, def: 6, step: 1, mp: mp(P.DIV), slot: 1, when: [[T, [MOD_TYPE.LFO, MOD_TYPE.SEQ]], [SYNC, 1]] },
      { ...base, key: k('phase'), name: name('fase'), short: 'FASE', unit: 'deg', min: 0, max: 1, def: 0, mp: mp(P.PHASE), slot: 2, when: [[T, MOD_TYPE.LFO]] },
      { ...base, key: SYNC, name: name('sincronizzato'), short: 'SYNC', unit: 'switch', min: 0, max: 1, def: 0, step: 1, mp: mp(P.SYNC), button: 'mod', when: [[T, [MOD_TYPE.LFO, MOD_TYPE.SEQ]]] },
      { ...base, key: k('retrig'), name: name('riparte con la nota'), short: 'RETRIG', unit: 'switch', min: 0, max: 1, def: 0, step: 1, mp: mp(P.RETRIG), button: 'mod', when: [[T, [MOD_TYPE.LFO, MOD_TYPE.SEQ]]] },
      // ENV
      { ...base, key: k('attack'), name: name('attacco'), short: 'ATTACCO', unit: 'ms', min: 1, max: 10000, def: 10, curve: 'exp', mp: mp(P.ATTACK), slot: 0, when: [[T, MOD_TYPE.ENV]] },
      { ...base, key: k('decay'), name: name('decadimento'), short: 'DECAD', unit: 'ms', min: 5, max: 10000, def: 300, curve: 'exp', mp: mp(P.DECAY), slot: 1, when: [[T, MOD_TYPE.ENV]] },
      { ...base, key: k('sustain'), name: name('sostegno'), short: 'SOSTEGNO', unit: '%', min: 0, max: 1, def: 0.6, mp: mp(P.SUSTAIN), slot: 2, when: [[T, MOD_TYPE.ENV]] },
      { ...base, key: k('release'), name: name('rilascio'), short: 'RILASCIO', unit: 'ms', min: 5, max: 20000, def: 400, curve: 'exp', mp: mp(P.RELEASE), slot: 3, when: [[T, MOD_TYPE.ENV]] },
      { ...base, key: FOLLOW, name: name("segue l'ingresso"), short: 'SEGUI INGR', unit: 'switch', min: 0, max: 1, def: 0, step: 1, mp: mp(P.FOLLOW), button: 'mod', when: [[T, MOD_TYPE.ENV]] },
      { ...base, key: k('thresh'), name: name('soglia'), short: 'SOGLIA', unit: 'dB', min: -60, max: 0, def: -30, mp: mp(P.THRESH), slot: 4, when: [[T, MOD_TYPE.ENV], [FOLLOW, 1]] },
      // SEQ
      { ...base, key: k('steps'), name: name('passi'), short: 'PASSI', unit: 'int', min: 2, max: SEQ_MAX_STEPS, def: 8, step: 1, mp: mp(P.STEPS), slot: 0, when: [[T, MOD_TYPE.SEQ]] },
      { ...base, key: k('walk'), name: name('random walk'), short: 'WALK', unit: '%', min: 0, max: 1, def: 0, mp: mp(P.WALK), slot: 2, when: [[T, MOD_TYPE.SEQ]] },
      { ...base, key: k('slew'), name: name('slew'), short: 'SLEW', unit: '%', min: 0, max: 1, def: 0, mp: mp(P.SLEW), slot: 3, when: [[T, MOD_TYPE.SEQ]] },
    );
    for (let j = 0; j < SEQ_MAX_STEPS; j++) {
      const ramp = Math.round(((j % 8) / 7 * 2 - 1) * 100) / 100;
      out.push({ ...base, key: k(`step${j + 1}`), name: name(`valore passo ${j + 1}`), short: `V${j + 1}`, unit: 'bip', min: -1, max: 1, def: ramp, bipolar: true, mp: mp(P.STEP_0 + j), slot: 8 + j, when: [[T, MOD_TYPE.SEQ]] });
    }
    for (let j = 0; j < SEQ_MAX_STEPS; j++) {
      out.push({ ...base, key: k(`prob${j + 1}`), name: name(`probabilità passo ${j + 1}`), short: `P${j + 1}`, unit: '%', min: 0, max: 1, def: 1, mp: mp(P.PROB_0 + j), slot: 24 + j, when: [[T, MOD_TYPE.SEQ]] });
    }
    for (let d = 0; d < MOD_DESTS; d++) {
      out.push({ ...base, key: k(`dst${d + 1}`), name: name(`destinazione ${d + 1}`), short: `DEST ${d + 1}`, unit: 'dest', min: -1, max: MOD_TARGET_COUNT - 1, def: -1, step: 1, mp: mp(P.DST_0 + d), slot: 8 + d, slotBy: [T, [8 + d, 8 + d, 40 + d]] });
    }
    for (let d = 0; d < MOD_DESTS; d++) {
      out.push({ ...base, key: k(`amt${d + 1}`), name: name(`profondità ${d + 1}`), short: `PROF ${d + 1}`, unit: '%', min: -1, max: 1, def: 0, bipolar: true, mp: mp(P.AMT_0 + d), slot: 12 + d, slotBy: [T, [12 + d, 12 + d, 44 + d]] });
    }
  }
  return out;
}
TRACK_DEFS.push(...modDefs());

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

function matches(v, want) {
  const r = Math.round(v);
  return Array.isArray(want) ? want.includes(r) : r === want;
}

/**
 * Contesto di una pagina: modalità della sorgente, slot MOD selezionato e get(key) → valore
 * corrente di un parametro della traccia (per `when` e `slotBy`; senza get vale il default).
 */
function ctxGet(track, ctx) {
  if (ctx && ctx.get) return ctx.get;
  return (key) => PARAMS[trackParamIndex(track, key)].def;
}

function visible(p, ctx, get) {
  if (p.mode !== undefined && p.mode !== (ctx.mode || 0)) return false;
  if (p.modSlot !== undefined && p.modSlot !== (ctx.modSlot || 0)) return false;
  if (p.when) for (const [key, want] of p.when) if (!matches(get(key), want)) return false;
  return true;
}

function slotOf(p, ctx, get) {
  if (p.slotByMode) return p.slotByMode[ctx.mode || 0];
  if (p.slotBy) return p.slotBy[1][Math.round(get(p.slotBy[0]))];
  return p.slot;
}

/** Parametri con encoder visibili in una pagina: [{ p, slot }]. */
function pageLayout(track, page, ctx) {
  const get = ctxGet(track, ctx);
  const out = [];
  for (const p of PARAMS) {
    if (p.track !== track || p.page !== page || p.slot === undefined) continue;
    if (!visible(p, ctx, get)) continue;
    out.push({ p, slot: slotOf(p, ctx, get) });
  }
  return out;
}

/**
 * Gli 8 parametri degli encoder per traccia, pagina e banco. La pagina MIX mostra volume
 * (1–4) e pan (5–8) di tutte le tracce. ctx: { mode, modSlot, get }.
 */
export function trackParamsForPage(track, page, mode = 0, bank = 0, get = null, modSlot = 0) {
  const out = new Array(8).fill(null);
  if (page === 'mix') {
    for (let t = 0; t < NUM_TRACKS && t < 4; t++) {
      out[t] = PARAMS[trackParamIndex(t, 'track.level')];
      out[t + 4] = PARAMS[trackParamIndex(t, 'track.pan')];
    }
    return out;
  }
  if (track < 0 || track >= NUM_TRACKS) return out;
  for (const { p, slot } of pageLayout(track, page, { mode, modSlot, get })) {
    const k = slot - bank * 8;
    if (k >= 0 && k < 8) out[k] = p;
  }
  return out;
}

/** Numero di banchi da 8 encoder di una pagina nel contesto dato. */
export function pageBanks(page, mode = 0, get = null, modSlot = 0, track = 0) {
  let maxSlot = 0;
  for (const { slot } of pageLayout(track, page, { mode, modSlot, get })) if (slot > maxSlot) maxSlot = slot;
  return Math.floor(maxSlot / 8) + 1;
}

/** Chiavi locali dei parametri che cambiano quali encoder o pulsanti sono visibili. */
export const CONDITION_KEYS = new Set(TRACK_DEFS.flatMap((d) => [
  ...(d.when ? d.when.map((w) => w[0]) : []),
  ...(d.slotBy ? [d.slotBy[0]] : []),
]));

/** Parametri mostrati come pulsanti nella riga della pagina. */
export function pageButtons(track, page, get = null, modSlot = 0) {
  const g = ctxGet(track, { get });
  return PARAMS.filter((p) => p.track === track && p.button === page && visible(p, { modSlot }, g));
}

/** Tabella dei parametri modulabili per il motore (dati puri, array tipizzati). */
export function modTargetTable() {
  const defs = MOD_TARGETS.map((i) => TRACK_DEFS[i]);
  return {
    count: defs.length,
    module: Uint8Array.from(defs, (d) => d.module),
    id: Uint8Array.from(defs, (d) => d.mp),
    min: Float32Array.from(defs, (d) => d.min),
    max: Float32Array.from(defs, (d) => d.max),
    exp: Uint8Array.from(defs, (d) => (d.curve === 'exp' ? 1 : 0)),
    step: Float32Array.from(defs, (d) => d.step || 0),
    smoothMs: Float32Array.from(defs, (d) => d.smoothMs),
    def: Float32Array.from(defs, (d) => d.def),
  };
}

/** Per ogni parametro locale della traccia: indice del target di modulazione, −1 se non modulabile. */
export const TARGET_OF_LOCAL = (() => {
  const a = new Int16Array(TRACK_PARAM_COUNT).fill(-1);
  MOD_TARGETS.forEach((local, t) => { a[local] = t; });
  return a;
})();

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
