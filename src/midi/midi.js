// Web MIDI: dispositivi, note verso le tracce, CC (MIDI learn), clock in/out.
// Dove Web MIDI non esiste (Safari macOS/iOS) `supported` è false e tutto il resto è inerte.

import { MSG, parseMidi } from './parse.js';
import { BpmEstimator } from './clockIn.js';
import { ClockOutScheduler, unwrapNear } from './clockOut.js';
import { MidiMap, ccToValue } from './learn.js';
import { PARAMS, paramIndex, NUM_TRACKS } from '../params.js';
import { TELE, FRAME_WRAP } from '../telemetry.js';

const STORAGE_KEY = 'scalpello.midi';
const PUMP_MS = 25; // periodo dello scheduler del clock in uscita
const LOOKAHEAD_MS = 120; // i tick partono con questo anticipo, con timestamp

export const NOTE_ROUTING = Object.freeze({ SELECTED: 'sel', CHANNELS: 'ch' });

const DEFAULTS = {
  enabled: false, // l'utente ha già concesso l'accesso: lo si richiede all'avvio
  input: 'all', // 'all' o id della porta
  output: '', // porta del clock in uscita, '' = nessuna
  notes: NOTE_ROUTING.SELECTED,
  clockExt: false,
  clockOut: false,
};

export class MidiManager {
  constructor(store, audio) {
    this.store = store;
    this.audio = audio;
    this.supported = typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
    this.access = null;
    this.error = '';
    this.settings = { ...DEFAULTS };
    this.map = new MidiMap();
    this.est = new BpmEstimator();
    this.sched = new ClockOutScheduler();
    this.msg = { kind: MSG.NONE, ch: 0, a: 0, b: 0 };
    this.held = new Map(); // (canale·128 + nota) → traccia: il note off va dove è andato il note on
    this.bpmIdx = paramIndex('bpm');
    this.pumpTimer = 0;
    this.extRunning = false;
    this.lastClockMs = 0;
    // Callback impostate dalla UI
    this.getTrack = () => 0;
    this.onNote = null; // (track, note, vel, on)
    this.onLearn = null; // (ch, cc) → true se il CC è stato usato per il learn
    this.onCc = null; // (index) dopo l'applicazione di un CC mappato
    this.onChange = null; // dispositivi o impostazioni cambiate
    this._load();
  }

  _load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (s && typeof s === 'object') {
        for (const k of Object.keys(DEFAULTS)) if (typeof s[k] === typeof DEFAULTS[k]) this.settings[k] = s[k];
        this.map.fromJSON(s.map);
      }
    } catch { /* impostazioni corrotte: si riparte dai default */ }
    if (!this.supported) { this.settings.clockExt = false; this.settings.clockOut = false; }
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...this.settings, map: this.map.toJSON() }));
    } catch { /* storage pieno o negato: le impostazioni valgono per questa sessione */ }
  }

  /** Associazioni CC di un progetto: sostituiscono quelle correnti (se il progetto ne ha). */
  loadMap(list) {
    if (!Array.isArray(list) || list.length === 0) return;
    this.map.fromJSON(list);
    this.save();
    this._changed();
  }

  get ready() {
    return !!this.access;
  }

  /** Chiede l'accesso (Chrome mostra un permesso). Va chiamata da un gesto o se già concesso. */
  async enable() {
    if (!this.supported) return false;
    if (this.access) return true;
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
    } catch (err) {
      this.error = err && err.message ? err.message : String(err);
      this.settings.enabled = false;
      this.save();
      this._changed();
      return false;
    }
    this.error = '';
    this.settings.enabled = true;
    this.save();
    this.access.onstatechange = () => { this._attach(); this._changed(); };
    this._attach();
    this.applyClockSource();
    this._updatePump();
    this._changed();
    return true;
  }

  inputs() {
    return this.access ? [...this.access.inputs.values()] : [];
  }

  outputs() {
    return this.access ? [...this.access.outputs.values()] : [];
  }

  _attach() {
    for (const inp of this.inputs()) {
      inp.onmidimessage = (e) => this._onMessage(inp, e);
    }
  }

  _output() {
    if (!this.access || !this.settings.output) return null;
    const o = this.access.outputs.get(this.settings.output);
    return o && o.state !== 'disconnected' ? o : null;
  }

  set(key, value) {
    if (!(key in DEFAULTS)) return;
    const prev = this.settings[key];
    this.settings[key] = value;
    this.save();
    if (key === 'clockExt') this.applyClockSource();
    if (key === 'clockOut' || key === 'output') {
      const out = prev && key === 'output' ? this.access && this.access.outputs.get(prev) : this._output();
      if (key === 'clockOut' && !value && out) out.send([0xfc]);
      if (key === 'output' && out && this.settings.clockOut) out.send([0xfc]);
      this.sched.active = false;
      this._updatePump();
    }
    if (key === 'input') this.allNotesOff();
    this._changed();
  }

  /** Va chiamata anche quando l'audio parte: il worklet nasce con il clock interno. */
  applyClockSource() {
    const ext = this.settings.clockExt && this.ready;
    this.est.reset();
    this.extRunning = false;
    this.audio.clock('source', ext ? 1 : 0);
  }

  get clockExternal() {
    return this.settings.clockExt && this.ready;
  }

  /** Clock esterno: true se arrivano tick (negli ultimi 500 ms). */
  get clockAlive() {
    return this.clockExternal && performance.now() - this.lastClockMs < 500;
  }

  allNotesOff() {
    for (const [k, track] of this.held) this.onNote && this.onNote(track, k & 127, 0, false);
    this.held.clear();
  }

  _routeNote(ch) {
    if (this.settings.notes === NOTE_ROUTING.CHANNELS && ch < NUM_TRACKS) return ch;
    return this.getTrack();
  }

  _onMessage(port, e) {
    const s = this.settings;
    const m = parseMidi(e.data, this.msg);
    if (m.kind === MSG.NONE) return;
    const isClock = m.kind === MSG.CLOCK || m.kind === MSG.START || m.kind === MSG.STOP
      || m.kind === MSG.CONTINUE || m.kind === MSG.SPP;
    if (isClock) { this._onClock(port, m, e.timeStamp); return; }
    if (s.input !== 'all' && port.id !== s.input) return;
    switch (m.kind) {
      case MSG.NOTE_ON: {
        const key = m.ch * 128 + m.a;
        const old = this.held.get(key);
        if (old !== undefined && this.onNote) this.onNote(old, m.a, 0, false);
        const track = this._routeNote(m.ch);
        this.held.set(key, track);
        if (this.onNote) this.onNote(track, m.a, m.b, true);
        break;
      }
      case MSG.NOTE_OFF: {
        const key = m.ch * 128 + m.a;
        const track = this.held.get(key);
        if (track === undefined) break;
        this.held.delete(key);
        if (this.onNote) this.onNote(track, m.a, 0, false);
        break;
      }
      case MSG.CC: {
        if (this.onLearn && this.onLearn(m.ch, m.a)) break;
        if (m.a === 123 || m.a === 120) { this.allNotesOff(); break; } // All Notes Off / All Sound Off
        const i = this.map.lookup(m.ch, m.a);
        if (i < 0) break;
        this.store.set(i, ccToValue(PARAMS[i], m.b));
        if (this.onCc) this.onCc(i);
        break;
      }
      default: break;
    }
  }

  _onClock(port, m, timeStamp) {
    const s = this.settings;
    if (!this.clockExternal) return;
    if (s.input !== 'all' && port.id !== s.input) return;
    // Anello: il proprio clock in uscita che rientra (es. bus IAC) non va seguito.
    const out = s.clockOut ? this._output() : null;
    if (out && out.name === port.name) return;
    switch (m.kind) {
      case MSG.CLOCK: {
        this.lastClockMs = performance.now();
        const bpm = this.est.tick(timeStamp);
        if (bpm > 0 && Math.abs(bpm - this.store.get(this.bpmIdx)) >= 0.15) this.store.set(this.bpmIdx, bpm); // niente sfarfallio del decimale
        this.audio.clock('tick');
        break;
      }
      case MSG.START: this.audio.clock('start'); if (out) out.send([0xfa]); break;
      case MSG.CONTINUE: this.audio.clock('continue'); if (out) out.send([0xfb]); break;
      case MSG.STOP: this.audio.clock('stop'); this.est.reset(); if (out) out.send([0xfc]); break;
      case MSG.SPP: this.audio.clock('spp', m.a); if (out) out.send([0xf2, m.a & 0x7f, m.a >> 7]); break;
      default: break;
    }
  }

  // ——— clock in uscita ———

  _updatePump() {
    const on = this.settings.clockOut && !!this._output();
    if (on && !this.pumpTimer) this.pumpTimer = setInterval(() => this._pump(), PUMP_MS);
    if (!on && this.pumpTimer) { clearInterval(this.pumpTimer); this.pumpTimer = 0; this.sched.active = false; }
  }

  _pump() {
    const out = this._output();
    const ctx = this.audio.ctx;
    if (!out || !ctx || ctx.state !== 'running') return;
    const tele = this.audio.tele;
    const jumped = this.sched.observe(tele[TELE.BEAT]);
    const sr = ctx.sampleRate;
    // Istante (ms, orologio di performance.now) in cui si sente il frame dell'istantanea.
    const frame = unwrapNear(tele[TELE.CLOCK_FRAME], FRAME_WRAP, ctx.currentTime * sr);
    const ctxTime = frame / sr;
    const ts = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
    const nowMs = performance.now();
    const refMs = ts && ts.performanceTime > 0
      ? ts.performanceTime + (ctxTime - ts.contextTime) * 1000
      : nowMs + (ctxTime - ctx.currentTime + (ctx.outputLatency || ctx.baseLatency || 0)) * 1000;
    const beat = this.sched.beatAbs;
    const running = tele[TELE.CLOCK_RUN] >= 0.5;
    if (!running) return; // clock esterno fermo: niente tick (Stop già inoltrato)
    const bpm = this.store.get(this.bpmIdx);
    if (!this.sched.active) {
      if (this.clockExternal) { this.sched.active = true; this.sched.resync(beat + (nowMs - refMs) * bpm / 60000); }
      else this.sched.begin(beat + (nowMs - refMs) * bpm / 60000);
    } else if (jumped) {
      this.sched.resync(beat);
    }
    this.sched.schedule(beat, refMs, bpm, nowMs, nowMs + LOOKAHEAD_MS, (kind, t) => {
      out.send([kind === 'start' ? 0xfa : 0xf8], t < nowMs ? nowMs : t);
    });
  }

  /** Riparte la battuta per gli strumenti collegati: Stop, poi Start alla prossima battuta. */
  restartClockOut() {
    const out = this._output();
    if (!out || !this.settings.clockOut || this.clockExternal) return;
    out.send([0xfc]);
    this.sched.active = false;
  }

  // ——— MIDI learn ———

  learn(ch, cc, index) {
    this.map.learn(ch, cc, index);
    this.save();
    this._changed();
  }

  forget(index) {
    this.map.forget(index);
    this.save();
    this._changed();
  }

  clearMap() {
    this.map.clear();
    this.save();
    this._changed();
  }

  _changed() {
    if (this.onChange) this.onChange();
  }
}
