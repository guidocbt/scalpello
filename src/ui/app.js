// Interfaccia principale: selettore tracce, tab delle pagine, 8 encoder, trasporto,
// display, pannello di esecuzione (tastiera/pad) e scorciatoie da tastiera.
import {
  PAGES, UI_TRACKS, NUM_TRACKS, trackParamsForPage, trackParamIndex, paramIndex,
  pageBanks, pageButtons, CONDITION_KEYS, PARAMS,
} from '../params.js';
import { TELE, trackTele } from '../telemetry.js';
import { TAPE_CMD, TAPE_STATE } from '../dsp/tapeLooper.js';
import { SOURCE_MODE } from '../dsp/track.js';
import { Encoder } from './encoder.js';
import { Display } from './display.js';
import { PlayPanel } from './playPanel.js';
import { MAX_SAMPLE_SECONDS } from '../audio.js';

const PEAKS_INTERVAL_MS = 200;
const MODE_NAMES = ['NASTRO', 'POLY', 'SLICE'];

// Tastiera del computer come pianoforte: riga centrale = tasti bianchi, riga sopra = neri.
const KEY_TO_OFFSET = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7,
  KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16,
};

export class App {
  constructor(root, store, audio) {
    this.root = root;
    this.store = store;
    this.audio = audio;
    this.track = 0;
    this.page = 'sorgente';
    this.banks = {}; // banco di encoder scelto per pagina (0 = A)
    this.encoders = [];
    this.lastPeaksVersion = -1;
    this.lastPeaksRequest = 0;
    this.keyNotes = new Map(); // code → nota (per il keyup)
    this.render();
    this.bindKeys();
    this.bindDrop();
    store.subscribe((i) => this.onParamChange(i));
    audio.onPeaks = (msg) => {
      if (msg.track === this.track) this.display.setPeaks(msg.peaks, msg.recLen, msg.slices);
    };
    audio.onStateChange = (s) => this.showResume(s !== 'running');
    requestAnimationFrame(() => this.frame());
  }

  render() {
    this.root.innerHTML = `
      <header class="top">
        <div class="brand"><span class="brand-mark" aria-hidden="true"></span>SCALPELLO</div>
        <nav class="tracks" role="tablist" aria-label="Tracce"></nav>
        <div class="status">
          <label class="bpm">BPM <input type="number" min="40" max="240" step="0.1" inputmode="decimal" /></label>
          <span class="cpu" title="Carico del worklet audio">DSP —</span>
        </div>
      </header>
      <section class="screen"><canvas class="display"></canvas></section>
      <section class="transport">
        <button class="t-rec" data-cmd="rec" title="Registra / overdub (R)">REC</button>
        <button class="t-play" data-cmd="play" title="Play / stop (spazio)">PLAY</button>
        <button class="t-stop" data-cmd="stop" title="Stop">STOP</button>
        <button class="t-clear" data-cmd="clear" title="Cancella il campione (Backspace)">CANC</button>
        <button class="t-load" data-cmd="load" title="Carica un file audio (L) — o trascinalo qui">CARICA</button>
        <button class="t-input toggle" data-cmd="input" title="Microfono / ingresso di linea (I)">MIC</button>
      </section>
      <section class="source-row">
        <div class="seg modes" role="radiogroup" aria-label="Modalità sorgente"></div>
        <div class="seg inputs" role="radiogroup" aria-label="Ingresso di registrazione">
          <button data-input="0" title="Registra dall'ingresso">IN</button>
          <button data-input="1" title="Ricampiona il master">MASTER</button>
        </div>
        <button class="t-quant toggle" data-cmd="quant" title="Quantizza la lunghezza alla battuta (Q)">QUANT</button>
        <button class="view-toggle" title="Mostra pad o encoder (telefono)">KNOB</button>
      </section>
      <section class="page-row hidden"></section>
      <nav class="pages" role="tablist" aria-label="Pagine"></nav>
      <section class="encoders"></section>
      <section class="mixrow hidden"></section>
      <div class="overlay start-overlay">
        <button class="start-btn">TOCCA PER AVVIARE L'AUDIO</button>
        <p class="hint">1–4 tracce · Shift+1–7 o [ ] pagine · spazio play/stop · R rec · L carica · Q quant · I mic · B banco encoder<br>
        In Poly/Slice: A W S E D F T G Y H U J K suonano, Z/X cambiano ottava o banco.</p>
      </div>
      <div class="overlay resume-overlay hidden"><button class="resume-btn">AUDIO SOSPESO — TOCCA PER RIPRENDERE</button></div>
      <div class="drop-hint hidden">Rilascia per caricare sulla traccia</div>
      <div class="toast hidden" role="status"></div>
      <input class="file-input" type="file" accept="audio/*,.wav,.aif,.aiff,.aifc,.mp3,.m4a" hidden />
    `;
    const $ = (s) => this.root.querySelector(s);
    this.$tracks = $('.tracks');
    this.$pages = $('.pages');
    this.$enc = $('.encoders');
    this.$cpu = $('.cpu');
    this.$bpm = $('.bpm input');
    this.$toast = $('.toast');
    this.$quant = $('.t-quant');
    this.$input = $('.t-input');
    this.$rec = $('.t-rec');
    this.$play = $('.t-play');
    this.$modes = $('.modes');
    this.$inputs = $('.inputs');
    this.$sourceRow = $('.source-row');
    this.$mixrow = $('.mixrow');
    this.$pageRow = $('.page-row');
    this.$file = $('.file-input');
    this.display = new Display($('.display'));
    this.play = new PlayPanel((note, vel, on) => this.audio.note(this.track, note, vel, on));
    this.$enc.after(this.play.el);

    for (let t = 0; t < UI_TRACKS; t++) {
      const b = document.createElement('button');
      b.innerHTML = `${t + 1}<i class="tr-led"></i>`;
      b.setAttribute('role', 'tab');
      b.disabled = t >= NUM_TRACKS;
      b.title = `Traccia ${t + 1} (${t + 1})`;
      b.addEventListener('click', () => this.selectTrack(t));
      this.$tracks.appendChild(b);
    }
    PAGES.forEach((p, i) => {
      const b = document.createElement('button');
      b.textContent = p.name;
      b.dataset.page = p.id;
      b.setAttribute('role', 'tab');
      // Le pagine non ancora implementate restano toccabili e spiegano quando arrivano.
      b.classList.toggle('soon', !p.enabled);
      b.setAttribute('aria-disabled', String(!p.enabled));
      b.title = p.enabled ? `${p.name} (Shift+${i + 1})` : `${p.name}: in arrivo nella fase ${p.phase}`;
      b.addEventListener('click', () => {
        if (p.enabled) this.selectPage(p.id);
        else this.toast(`${p.name}: non ancora disponibile, arriva nella fase ${p.phase}`);
      });
      this.$pages.appendChild(b);
    });
    for (let i = 0; i < 8; i++) {
      const e = new Encoder(this.store);
      this.encoders.push(e);
      this.$enc.appendChild(e.el);
    }
    MODE_NAMES.forEach((name, m) => {
      const b = document.createElement('button');
      b.textContent = name;
      b.dataset.mode = String(m);
      b.addEventListener('click', () => this.setSourceMode(m));
      this.$modes.appendChild(b);
    });
    for (const b of this.$inputs.querySelectorAll('button')) {
      b.addEventListener('click', () => {
        this.store.set(trackParamIndex(this.track, 'source.input'), Number(b.dataset.input));
      });
    }
    this.$quant.addEventListener('click', () => this.transport('quant'));
    this.$view = $('.view-toggle');
    this.$view.addEventListener('click', () => this.setPhoneView(this.phoneView === 'play' ? 'knob' : 'play'));
    this.phoneView = 'knob';

    // Pagina MIX: mute/solo per traccia
    for (let t = 0; t < NUM_TRACKS; t++) {
      const cell = document.createElement('div');
      cell.className = 'mixcell';
      cell.innerHTML = `<span>${t + 1}</span><button data-t="${t}" data-k="track.mute">M</button><button data-t="${t}" data-k="track.solo">S</button>`;
      this.$mixrow.appendChild(cell);
    }
    this.$mixrow.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const i = trackParamIndex(Number(b.dataset.t), b.dataset.k);
      this.store.set(i, this.store.get(i) >= 0.5 ? 0 : 1);
    });

    // Riga della pagina: pulsanti (es. GRANI ON / FREEZE) e cambio banco A/B
    this.$pageRow.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.bank !== undefined) { this.setBank(Number(b.dataset.bank)); return; }
      const i = trackParamIndex(this.track, b.dataset.k);
      this.store.set(i, this.store.get(i) >= 0.5 ? 0 : 1);
    });

    this.root.querySelector('.transport').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) this.transport(b.dataset.cmd);
    });
    this.$file.addEventListener('change', () => {
      const f = this.$file.files && this.$file.files[0];
      this.$file.value = '';
      if (f) this.loadFile(f);
    });

    const bpmIdx = paramIndex('bpm');
    this.$bpm.value = this.store.get(bpmIdx).toFixed(1);
    this.$bpm.addEventListener('change', () => {
      this.store.set(bpmIdx, parseFloat(this.$bpm.value));
      this.$bpm.value = this.store.get(bpmIdx).toFixed(1);
    });

    $('.start-btn').addEventListener('click', () => this.startAudio());
    $('.resume-btn').addEventListener('click', () => this.audio.resume());

    this.selectTrack(0);
    this.selectPage('sorgente');
  }

  async startAudio() {
    try {
      await this.audio.start();
      this.root.querySelector('.start-overlay').classList.add('hidden');
      const mode = this.audio.shared ? 'SharedArrayBuffer' : 'messaggi';
      this.toast(`Audio avviato · ${this.audio.sampleRate} Hz · parametri via ${mode}`);
    } catch (err) {
      console.error(err);
      this.toast(`Impossibile avviare l'audio: ${err.message}`);
    }
  }

  showResume(show) {
    if (!this.audio.ctx) return;
    this.root.querySelector('.resume-overlay').classList.toggle('hidden', !show);
  }

  sourceMode(t = this.track) {
    return Math.round(this.store.get(trackParamIndex(t, 'source.mode')));
  }

  setSourceMode(m) {
    this.store.set(trackParamIndex(this.track, 'source.mode'), m);
    // Sul telefono, scegliere Poly o Slice porta subito ai pad.
    if (m !== SOURCE_MODE.TAPE) this.setPhoneView('play');
  }

  /** Solo telefono (CSS): mostra il pannello di esecuzione al posto degli encoder. */
  setPhoneView(v) {
    this.phoneView = v;
    this.root.classList.toggle('phone-play', v === 'play');
    this.$view.textContent = v === 'play' ? 'KNOB' : 'PAD';
  }

  selectTrack(t) {
    if (t < 0 || t >= NUM_TRACKS) return;
    this.releaseKeys();
    this.play.releaseAll();
    this.track = t;
    [...this.$tracks.children].forEach((b, i) => b.classList.toggle('active', i === t));
    this.lastPeaksVersion = -1;
    this.display.setPeaks(null, 0, null);
    this.refreshSourceRow();
    this.buildPageRow();
    this.bindEncoders();
  }

  setBank(b) {
    const n = pageBanks(this.page, this.sourceMode());
    this.banks[this.page] = ((b % n) + n) % n;
    this.refreshPageRow();
    this.bindEncoders();
  }

  /** Riga sopra le tab: pulsanti della pagina e, se servono, i banchi di encoder. */
  buildPageRow() {
    const row = this.$pageRow;
    row.textContent = '';
    const btns = pageButtons(this.track, this.page);
    const banks = pageBanks(this.page, this.sourceMode());
    if ((this.banks[this.page] || 0) >= banks) this.banks[this.page] = 0;
    for (const p of btns) {
      const b = document.createElement('button');
      b.className = 'toggle';
      b.dataset.k = p.key;
      b.textContent = p.short;
      b.title = p.name;
      row.appendChild(b);
    }
    if (banks > 1) {
      const seg = document.createElement('div');
      seg.className = 'seg banks';
      seg.setAttribute('role', 'radiogroup');
      seg.setAttribute('aria-label', 'Banco di encoder');
      for (let k = 0; k < banks; k++) {
        const b = document.createElement('button');
        b.dataset.bank = String(k);
        const page = PAGES.find((p) => p.id === this.page);
        b.textContent = page.banks ? page.banks[k] : `BANCO ${String.fromCharCode(65 + k)}`;
        b.title = 'Cambia banco di encoder (B)';
        seg.appendChild(b);
      }
      row.appendChild(seg);
    }
    row.classList.toggle('hidden', btns.length === 0 && banks <= 1);
    this.refreshPageRow();
  }

  refreshPageRow() {
    const bank = this.banks[this.page] || 0;
    for (const b of this.$pageRow.querySelectorAll('button')) {
      if (b.dataset.bank !== undefined) b.classList.toggle('on', Number(b.dataset.bank) === bank);
      else b.classList.toggle('on', this.store.get(trackParamIndex(this.track, b.dataset.k)) >= 0.5);
    }
  }

  selectPage(id) {
    const page = PAGES.find((p) => p.id === id);
    if (!page || !page.enabled) return;
    this.page = id;
    [...this.$pages.children].forEach((b) => b.classList.toggle('active', b.dataset.page === id));
    this.$sourceRow.classList.toggle('hidden', id !== 'sorgente');
    this.root.classList.toggle('on-source', id === 'sorgente');
    this.$mixrow.classList.toggle('hidden', id !== 'mix');
    this.buildPageRow();
    this.bindEncoders();
  }

  stepPage(dir) {
    const enabled = PAGES.filter((p) => p.enabled);
    const i = enabled.findIndex((p) => p.id === this.page);
    this.selectPage(enabled[(i + dir + enabled.length) % enabled.length].id);
  }

  bindEncoders() {
    const t = this.track;
    const params = trackParamsForPage(t, this.page, this.sourceMode(), this.banks[this.page] || 0,
      (key) => this.store.get(trackParamIndex(t, key)));
    this.encoders.forEach((e, i) => {
      const p = params[i];
      // Nella pagina MIX l'etichetta dice di quale traccia è il parametro.
      e.bind(p, p && this.page === 'mix' ? `${p.short} ${p.track + 1}` : undefined);
    });
  }

  refreshSourceRow() {
    const m = this.sourceMode();
    for (const b of this.$modes.children) b.classList.toggle('on', Number(b.dataset.mode) === m);
    const inp = Math.round(this.store.get(trackParamIndex(this.track, 'source.input')));
    for (const b of this.$inputs.children) b.classList.toggle('on', Number(b.dataset.input) === inp);
    this.$quant.classList.toggle('on', this.store.get(trackParamIndex(this.track, 'tape.quantize')) >= 0.5);
    this.$quant.disabled = m !== SOURCE_MODE.TAPE;
    this.$play.disabled = m !== SOURCE_MODE.TAPE;
    this.$view.classList.toggle('hidden', m === SOURCE_MODE.TAPE);
    if (m === SOURCE_MODE.TAPE) this.setPhoneView('knob');
    this.play.setMode(m);
    if (this.page === 'sorgente') this.buildPageRow(); // i banchi dipendono dalla modalità
  }

  refreshMixRow() {
    for (const b of this.$mixrow.querySelectorAll('button')) {
      b.classList.toggle('on', this.store.get(trackParamIndex(Number(b.dataset.t), b.dataset.k)) >= 0.5);
    }
    for (let t = 0; t < NUM_TRACKS; t++) {
      const muted = this.store.get(trackParamIndex(t, 'track.mute')) >= 0.5;
      const solo = this.store.get(trackParamIndex(t, 'track.solo')) >= 0.5;
      const b = this.$tracks.children[t];
      b.classList.toggle('muted', muted);
      b.classList.toggle('solo', solo);
    }
  }

  onParamChange(i) {
    for (const e of this.encoders) if (e.param && e.param.index === i) e.refresh();
    if (i === paramIndex('bpm') && document.activeElement !== this.$bpm) {
      this.$bpm.value = this.store.get(i).toFixed(1);
    }
    const t = this.track;
    if (i === trackParamIndex(t, 'source.mode')) {
      this.releaseKeys();
      this.refreshSourceRow();
      this.bindEncoders();
      this.lastPeaksVersion = -1;
    } else if (i === trackParamIndex(t, 'source.input') || i === trackParamIndex(t, 'tape.quantize')) {
      this.refreshSourceRow();
    }
    this.refreshMixRow();
    this.refreshPageRow();
    const p = PARAMS[i];
    if (p && p.track === t && CONDITION_KEYS.has(p.key)) this.bindEncoders();
  }

  tapeState() {
    return this.audio.tele[trackTele(this.track, TELE.T_STATE)];
  }

  async ensureAudio() {
    if (!this.audio.ctx) await this.startAudio();
    if (!this.audio.ctx) return false;
    this.audio.resume();
    return true;
  }

  async transport(cmd) {
    if (!(await this.ensureAudio())) return;
    const t = this.track;
    switch (cmd) {
      case 'rec': {
        const fromMaster = this.store.get(trackParamIndex(t, 'source.input')) >= 0.5;
        const s = this.tapeState();
        const startsRecording = s === TAPE_STATE.EMPTY || (s === TAPE_STATE.STOPPED && this.sourceMode() !== SOURCE_MODE.TAPE);
        if (!fromMaster && !this.audio.input && startsRecording) {
          await this.toggleInput(true);
          if (!this.audio.input) return;
        }
        this.audio.command(t, TAPE_CMD.REC);
        break;
      }
      case 'play': {
        const s = this.tapeState();
        this.audio.command(t, s === TAPE_STATE.PLAYING || s === TAPE_STATE.OVERDUB ? TAPE_CMD.STOP : TAPE_CMD.PLAY);
        break;
      }
      case 'stop':
        this.audio.command(t, TAPE_CMD.STOP);
        break;
      case 'clear':
        this.audio.command(t, TAPE_CMD.CLEAR);
        break;
      case 'quant': {
        const i = trackParamIndex(t, 'tape.quantize');
        this.store.set(i, this.store.get(i) >= 0.5 ? 0 : 1);
        break;
      }
      case 'input':
        await this.toggleInput(!this.audio.input);
        break;
      case 'load':
        this.$file.click();
        break;
      default:
        break;
    }
  }

  async loadFile(file) {
    if (!(await this.ensureAudio())) return;
    const t = this.track;
    this.toast(`Decodifica di ${file.name}…`);
    try {
      const r = await this.audio.loadFile(t, file);
      const secs = (r.length / this.audio.sampleRate).toFixed(2);
      this.toast(r.truncated
        ? `${file.name}: troncato a ${MAX_SAMPLE_SECONDS} s (durata ${r.seconds.toFixed(1)} s)`
        : `${file.name} → traccia ${t + 1} (${secs} s)`);
    } catch (err) {
      console.error(err);
      this.toast(`Impossibile caricare ${file.name}: ${err.message}`);
    }
  }

  async toggleInput(on) {
    if (on) {
      try {
        await this.audio.enableInput();
        this.toast('Microfono attivo (elaborazioni del browser disattivate)');
      } catch (err) {
        this.toast(`Microfono non disponibile: ${err.message}`);
      }
    } else {
      this.audio.disableInput();
      this.toast('Microfono spento');
    }
    this.$input.classList.toggle('on', !!this.audio.input);
  }

  bindDrop() {
    const hint = this.root.querySelector('.drop-hint');
    let depth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
      depth++;
      hint.textContent = `Rilascia per caricare sulla traccia ${this.track + 1}`;
      hint.classList.remove('hidden');
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) hint.classList.add('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      hint.classList.add('hidden');
      const f = e.dataTransfer && e.dataTransfer.files[0];
      if (f) this.loadFile(f);
    });
  }

  bindKeys() {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const mode = this.sourceMode();

      // Note dalla tastiera del computer (Poly/Slice)
      if (mode !== SOURCE_MODE.TAPE && e.code in KEY_TO_OFFSET && !e.shiftKey) {
        e.preventDefault();
        if (e.repeat || this.keyNotes.has(e.code)) return;
        const note = this.play.baseNote() + KEY_TO_OFFSET[e.code];
        this.keyNotes.set(e.code, note);
        this.ensureAudio().then(() => this.audio.note(this.track, note, 110, true));
        this.play.flash(note, true);
        return;
      }
      if (e.repeat) return;
      if (mode !== SOURCE_MODE.TAPE && (e.code === 'KeyZ' || e.code === 'KeyX')) {
        const d = e.code === 'KeyZ' ? -1 : 1;
        this.releaseKeys();
        if (mode === SOURCE_MODE.POLY) this.play.shiftOctave(d); else this.play.shiftBank(d);
        e.preventDefault();
        return;
      }

      const digit = /^Digit([1-7])$/.exec(e.code);
      if (digit) {
        const n = Number(digit[1]);
        if (e.shiftKey) {
          const p = PAGES[n - 1];
          if (p) this.selectPage(p.id);
        } else if (n <= UI_TRACKS) {
          this.selectTrack(n - 1);
        }
        e.preventDefault();
        return;
      }
      switch (e.code) {
        case 'Space': this.transport('play'); break;
        case 'KeyR': this.transport('rec'); break;
        case 'KeyQ': this.transport('quant'); break;
        case 'KeyI': this.transport('input'); break;
        case 'KeyL': this.transport('load'); break;
        case 'Backspace': this.transport('clear'); break;
        case 'BracketLeft': this.stepPage(-1); break;
        case 'BracketRight': this.stepPage(1); break;
        case 'KeyB': this.setBank((this.banks[this.page] || 0) + 1); break;
        default: return;
      }
      e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      const note = this.keyNotes.get(e.code);
      if (note === undefined) return;
      this.keyNotes.delete(e.code);
      this.audio.note(this.track, note, 0, false);
      this.play.flash(note, false);
    });
    window.addEventListener('blur', () => this.releaseKeys());
  }

  releaseKeys() {
    for (const [, note] of this.keyNotes) {
      this.audio.note(this.track, note, 0, false);
      this.play.flash(note, false);
    }
    this.keyNotes.clear();
  }

  toast(text) {
    this.$toast.textContent = text;
    this.$toast.classList.remove('hidden');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.$toast.classList.add('hidden'), 3500);
  }

  frame() {
    this.store.flush();
    const tele = this.audio.tele;
    const t = this.track;

    if (this.audio.ctx) {
      const v = tele[trackTele(t, TELE.T_PEAKS_VERSION)];
      const now = performance.now();
      if (v !== this.lastPeaksVersion && now - this.lastPeaksRequest > PEAKS_INTERVAL_MS) {
        this.lastPeaksVersion = v;
        this.lastPeaksRequest = now;
        this.audio.requestPeaks(t);
      }
      const s = tele[trackTele(t, TELE.T_STATE)];
      this.$rec.classList.toggle('on', s === TAPE_STATE.RECORDING || s === TAPE_STATE.OVERDUB);
      this.$play.classList.toggle('on', s === TAPE_STATE.PLAYING || s === TAPE_STATE.OVERDUB);
      this.play.setSlices(tele[trackTele(t, TELE.T_NUM_SLICES)], tele[trackTele(t, TELE.T_LAST_SLICE)]);

      // LED delle tracce: segnale in uscita
      for (let k = 0; k < NUM_TRACKS; k++) {
        const lvl = Math.max(tele[trackTele(k, TELE.T_PEAK_L)], tele[trackTele(k, TELE.T_PEAK_R)]);
        const led = this.$tracks.children[k].firstElementChild;
        led.style.opacity = String(Math.min(1, lvl * 3));
      }

      const cpu = tele[TELE.CPU] * 100;
      this.$cpu.textContent = `DSP ${cpu.toFixed(1)}% · ${Math.round(this.audio.latencyMs)} ms`;
      this.$cpu.classList.toggle('warn', cpu > 60);
    }
    if (this.page === 'grani') {
      const gv = this.grainView || (this.grainView = { position: 0, spray: 0, on: false });
      gv.position = this.store.get(trackParamIndex(t, 'grains.position'));
      gv.spray = this.store.get(trackParamIndex(t, 'grains.spray'));
      gv.on = this.store.get(trackParamIndex(t, 'grains.on')) >= 0.5;
      this.display.draw(tele, t, 'grains', gv);
    } else {
      this.display.draw(tele, t, this.page === 'colore' ? 'color' : null);
    }
    requestAnimationFrame(() => this.frame());
  }
}
