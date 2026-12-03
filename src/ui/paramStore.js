// Valori correnti di tutti i parametri, lato UI. Con SharedArrayBuffer il worklet legge
// direttamente l'array; altrimenti le modifiche vengono raccolte e spedite una volta per frame.
import { PARAMS, PARAM_COUNT, clampParam, defaultValues } from '../params.js';

export class ParamStore {
  constructor() {
    this.values = defaultValues();
    this.shared = false;
    this.port = null;
    this.dirty = new Uint8Array(PARAM_COUNT);
    this.dirtyList = [];
    this.listeners = new Set();
  }

  attachShared(view) {
    view.set(this.values);
    this.values = view;
    this.shared = true;
  }

  setPort(port) {
    this.port = port;
  }

  markAllDirty() {
    for (let i = 0; i < PARAM_COUNT; i++) this._mark(i);
  }

  _mark(i) {
    if (this.shared || this.dirty[i]) return;
    this.dirty[i] = 1;
    this.dirtyList.push(i);
  }

  get(i) {
    return this.values[i];
  }

  set(i, v) {
    const p = PARAMS[i];
    v = clampParam(p, v);
    if (this.values[i] === Math.fround(v)) return;
    this.values[i] = v;
    this._mark(i);
    for (const fn of this.listeners) fn(i, this.values[i]);
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Spedisce tutte le modifiche accumulate in un unico messaggio. */
  flush() {
    if (this.shared || !this.port || this.dirtyList.length === 0) return;
    const data = new Float32Array(this.dirtyList.length * 2);
    let k = 0;
    for (const i of this.dirtyList) {
      data[k++] = i;
      data[k++] = this.values[i];
      this.dirty[i] = 0;
    }
    this.dirtyList.length = 0;
    this.port.postMessage({ type: 'params', data }, [data.buffer]);
  }
}
