// Layout della telemetria worklet → UI (Float32Array, in SharedArrayBuffer se disponibile).
import { NUM_TRACKS } from './params.js';

export const TELE = Object.freeze({
  CPU: 0, // carico del worklet, 0..1 (tempo di calcolo / durata del blocco)
  MASTER_L: 1, // picco con decadimento, lineare
  MASTER_R: 2,
  LIMITER_GAIN: 3, // guadagno minimo del limiter, 1 = nessuna riduzione
  SAMPLE_RATE: 4,
  TRACK_BASE: 8,
  // Campi per traccia (offset rispetto a TRACK_BASE + t * TRACK_STRIDE)
  T_PEAK_L: 0,
  T_PEAK_R: 1,
  T_STATE: 2,
  T_REC_LEN: 3,
  T_PLAYHEAD: 4,
  T_LOOP_START: 5,
  T_LOOP_LEN: 6,
  T_XFADE: 7,
  T_PEAKS_VERSION: 8,
  TRACK_STRIDE: 12,
});

export const TELE_SIZE = TELE.TRACK_BASE + NUM_TRACKS * TELE.TRACK_STRIDE;

export function trackTele(t, field) {
  return TELE.TRACK_BASE + t * TELE.TRACK_STRIDE + field;
}
