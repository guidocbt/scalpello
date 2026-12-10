// Layout della telemetria worklet → UI (Float32Array, in SharedArrayBuffer se disponibile).
import { NUM_TRACKS } from './params.js';

export const BEAT_WRAP = 64;
export const FRAME_WRAP = 4194304; // 2^22: intero esatto in float32

export const TELE = Object.freeze({
  CPU: 0, // carico del worklet, 0..1 (tempo di calcolo / durata del blocco)
  MASTER_L: 1, // picco con decadimento, lineare
  MASTER_R: 2,
  LIMITER_GAIN: 3, // guadagno minimo del limiter, 1 = nessuna riduzione
  SAMPLE_RATE: 4,
  BEAT: 5, // posizione del clock in quarti, modulo BEAT_WRAP (precisione float32 costante)
  CLOCK_FRAME: 6, // frame alla fine dell'ultimo blocco, modulo FRAME_WRAP: riferimento di BEAT
  CLOCK_RUN: 7, // 1 se il clock avanza (sempre con il clock interno)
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
  T_PEAKS_VERSION: 8, // cambia quando panoramica o fette vanno richieste di nuovo
  T_MODE: 9,
  T_LOAD_PROGRESS: 10, // 0..1 durante il caricamento di un file
  T_NUM_SLICES: 11,
  T_LAST_SLICE: 12,
  T_VOICE_0: 13, // 8 campi: posizione di ogni voce, −1 se spenta
  T_GRAIN_COUNT: 21,
  T_GRAIN_FROZEN: 22,
  T_COMP_GR: 23, // riduzione di guadagno del compressore (dB, positivo)
  T_GRAIN_DELAY_0: 24, // 64 campi: distanza dalla testina (0..1), −1 se spento
  T_GRAIN_PITCH_0: 88, // 64 campi: semitoni
  T_GRAIN_PHASE_0: 152, // 64 campi: avanzamento del grano 0..1
  T_GRAIN_BIN_DELAY_0: 216, // 128 campi: posizione dei bin della panoramica
  T_GRAIN_PEAK_0: 344, // 128 campi: picco dei bin
  T_MOD_OUT_0: 472, // 4 campi: uscita di ogni slot di modulazione
  T_MOD_STEP_0: 476, // 4 campi: passo corrente del sequencer
  TRACK_STRIDE: 480,
});

export const TELE_SIZE = TELE.TRACK_BASE + NUM_TRACKS * TELE.TRACK_STRIDE;

export function trackTele(t, field) {
  return TELE.TRACK_BASE + t * TELE.TRACK_STRIDE + field;
}
