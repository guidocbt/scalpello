// Formato del progetto: parametri per id (stabili tra versioni), associazioni MIDI e audio
// delle tracce. Nello zip: project.json + un WAV float per traccia.

import { PARAMS, NUM_TRACKS, clampParam } from '../params.js';
import { encodeFloatWav } from './wav.js';
import { zipParts, readZip } from './zip.js';

export const PROJECT_FORMAT = 'scalpello-project';
export const PROJECT_VERSION = 1;
export const audioName = (t) => `audio/traccia${t + 1}.wav`;

/** Solo i valori diversi dal default: file piccolo e leggibile. */
export function paramsToJson(get) {
  const out = {};
  for (const p of PARAMS) {
    const v = get(p.index);
    if (v !== Math.fround(p.def)) out[p.id] = Number(v.toPrecision(7));
  }
  return out;
}

/** Riporta ogni parametro al valore del progetto, o al default se il progetto non lo nomina. */
export function applyParams(params, set) {
  for (const p of PARAMS) {
    const v = params && Object.hasOwn(params, p.id) ? params[p.id] : p.def;
    set(p.index, Number.isFinite(v) ? clampParam(p, v) : p.def);
  }
}

export function validateProject(json) {
  if (!json || json.format !== PROJECT_FORMAT) throw new Error('Non è un progetto SCALPELLO');
  if (!(json.version >= 1 && json.version <= PROJECT_VERSION)) {
    throw new Error('Progetto creato con una versione più nuova');
  }
  return json;
}

/**
 * project: { name, savedAt, params, midi, tracks: [ {L, R, sampleRate} | null ] }
 * → parti del file .zip.
 */
export function projectToZip(project) {
  const { tracks, ...rest } = project;
  const entries = [];
  const meta = tracks.map((a, t) => {
    if (!a) return null;
    entries.push({ name: audioName(t), data: encodeFloatWav(a.L, a.R, a.sampleRate) });
    return { file: audioName(t) };
  });
  const json = { format: PROJECT_FORMAT, version: PROJECT_VERSION, ...rest, tracks: meta };
  entries.unshift({ name: 'project.json', data: new TextEncoder().encode(JSON.stringify(json, null, 1)) });
  return zipParts(entries);
}

/** Bytes dello zip → { json, wavs: [Uint8Array | null] }. L'audio si decodifica dopo. */
export async function projectFromZip(bytes) {
  const files = await readZip(bytes);
  // Chi ricomprime una cartella aggiunge un livello: si cerca project.json ovunque.
  const key = [...files.keys()].find((n) => !n.startsWith('__MACOSX') && /(^|\/)project\.json$/.test(n));
  if (!key) throw new Error('Nello zip manca project.json');
  const prefix = key.slice(0, -'project.json'.length);
  const json = validateProject(JSON.parse(new TextDecoder().decode(files.get(key))));
  const wavs = [];
  for (let t = 0; t < NUM_TRACKS; t++) {
    const meta = json.tracks && json.tracks[t];
    if (!meta) { wavs.push(null); continue; }
    const data = files.get(prefix + meta.file);
    if (!data) throw new Error(`Nello zip manca ${meta.file}`);
    wavs.push(data);
  }
  return { json, wavs };
}
