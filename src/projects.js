// Progetto corrente: raccolta dello stato, salvataggio, apertura, esportazione e importazione.

import { NUM_TRACKS } from './params.js';
import { TAPE_CMD } from './dsp/tapeLooper.js';
import { paramsToJson, applyParams, projectToZip, projectFromZip } from './io/project.js';
import { encodeFloatWav } from './io/wav.js';
import * as db from './io/projectDb.js';

export class ProjectManager {
  constructor(store, audio, midi) {
    this.store = store;
    this.audio = audio;
    this.midi = midi;
    this.name = '';
    this.onLoaded = null; // la UI si ridisegna
  }

  list() {
    return db.listProjects();
  }

  remove(name) {
    return db.deleteProject(name);
  }

  /** Stato completo, audio compreso. Richiede il motore avviato. */
  async collect(name) {
    const tracks = [];
    for (let t = 0; t < NUM_TRACKS; t++) tracks.push(await this.audio.readSample(t));
    return {
      name,
      savedAt: Date.now(),
      params: paramsToJson((i) => this.store.get(i)),
      midi: this.midi.map.toJSON(),
      tracks,
    };
  }

  async save(name) {
    await db.saveProject(await this.collect(name));
    this.name = name;
    // Senza questo il browser può cancellare i dati se serve spazio.
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  async open(name) {
    const p = await db.getProject(name);
    if (!p) throw new Error('progetto non trovato');
    const wavs = p.tracks.map((a) => a && encodeFloatWav(a.L, a.R, a.sampleRate));
    await this._apply(p, wavs);
    this.name = p.name;
  }

  async exportZip(name) {
    const project = await this.collect(name);
    return new Blob(projectToZip(project), { type: 'application/zip' });
  }

  async importZip(file) {
    const { json, wavs } = await projectFromZip(new Uint8Array(await file.arrayBuffer()));
    await this._apply(json, wavs);
    this.name = String(json.name || '').slice(0, 40);
  }

  /** Progetto vuoto: valori di default e tracce cancellate (le associazioni MIDI restano). */
  async reset() {
    await this._apply({ params: {} }, new Array(NUM_TRACKS).fill(null));
    this.name = '';
  }

  // Le tracce restano ferme: aprire un progetto non deve far partire suoni a sorpresa.
  async _apply(project, wavs) {
    this.audio.stopMasterRec();
    this.midi.allNotesOff();
    for (let t = 0; t < NUM_TRACKS; t++) this.audio.command(t, TAPE_CMD.STOP);
    applyParams(project.params, (i, v) => this.store.set(i, v));
    this.store.flush();
    for (let t = 0; t < NUM_TRACKS; t++) {
      if (wavs[t]) {
        // Il File resta in audio.files: serve anche a ricaricare dopo un guasto audio.
        await this.audio.loadFile(t, new File([wavs[t]], `traccia${t + 1}.wav`, { type: 'audio/wav' }));
      } else {
        this.audio.forgetFile(t);
        this.audio.command(t, TAPE_CMD.CLEAR);
      }
    }
    this.midi.loadMap(project.midi);
    if (this.onLoaded) this.onLoaded();
  }
}
