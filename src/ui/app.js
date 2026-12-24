// Interfaccia principale: selettore tracce, tab delle pagine, 8 encoder, trasporto,
// display, pannello di esecuzione (tastiera/pad) e scorciatoie da tastiera.
import {
  PAGES, UI_TRACKS, NUM_TRACKS, trackParamsForPage, trackParamIndex, paramIndex,
  pageBanks, pageButtons, CONDITION_KEYS, PARAMS,
  GLOBAL_COUNT, TRACK_PARAM_COUNT, TARGET_OF_LOCAL, MOD_BANK_NAMES,
} from '../params.js';
import { NUM_MOD_SLOTS, MOD_DESTS, MOD_TYPE, SEQ_MAX_STEPS } from '../dsp/modulators.js';
import { targetName } from './format.js';
import { TELE, trackTele } from '../telemetry.js';
import { TAPE_CMD, TAPE_STATE } from '../dsp/tapeLooper.js';
import { SOURCE_MODE } from '../dsp/track.js';
import { Encoder } from './encoder.js';
import { Display } from './display.js';
import { PlayPanel } from './playPanel.js';
import { MAX_SAMPLE_SECONDS } from '../audio.js';
import { MidiPanel, paramLabel } from './midiPanel.js';
import { ProjectPanel, clockText } from './projectPanel.js';
import { ProjectManager } from '../projects.js';

const PEAKS_INTERVAL_MS = 200;
const AUTO_RESTART_DELAY_MS = 600;
const AUTO_RESTART_MAX = 3; // riavvii automatici consentiti...
const AUTO_RESTART_WINDOW_MS = 30000; // ...in questa finestra
const MODE_NAMES = ['NASTRO', 'POLY', 'SLICE'];

// Tastiera del computer come pianoforte: riga centrale = tasti bianchi, riga sopra = neri.
const KEY_TO_OFFSET = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7,
  KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16,
};

export class App {
  constructor(root, store, audio, midi) {
    this.root = root;
    this.store = store;
    this.audio = audio;
    this.midi = midi;
    this.learning = false; // MIDI learn: tocca un parametro, poi muovi un CC
    this.learnTarget = null;
    this.track = 0;
    this.page = 'sorgente';
    this.banks = {}; // banco di encoder scelto per pagina (0 = A)
    this.modSlot = 0; // slot di modulazione mostrato nella pagina MOD
    this.assigning = false; // ASSEGNA attivo: il prossimo encoder toccato diventa destinazione
    this.modHist = new Float32Array(256); // storia dell'uscita dello slot mostrato
    this.modHistPos = 0;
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
    audio.onError = () => this.showAudioError();
    requestAnimationFrame(() => this.frame());
  }

  render() {
    this.root.innerHTML = `
      <header class="top">
        <div class="brand"><span class="brand-mark" aria-hidden="true"></span>SCALPELLO</div>
        <nav class="tracks" role="tablist" aria-label="Tracce"></nav>
        <div class="status">
          <label class="bpm">BPM <input type="number" min="40" max="240" step="0.1" inputmode="decimal" /></label>
          <button class="file-btn" title="Progetti, esportazione e registrazione del master (P in Nastro)">FILE</button>
          <button class="midi-btn" title="MIDI: dispositivi, clock, learn (M)">MIDI</button>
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
        <p class="hint">1–4 tracce · Shift+1–7 o [ ] pagine · spazio play/stop · R rec · L carica · Q quant · I mic · B banco encoder · M MIDI · P file (in Nastro)<br>
        In Poly/Slice: A W S E D F T G Y H U J K suonano, Z/X cambiano ottava o banco.</p>
      </div>
      <div class="overlay resume-overlay hidden"><button class="resume-btn">AUDIO SOSPESO — TOCCA PER RIPRENDERE</button></div>
      <div class="overlay error-overlay hidden">
        <button class="restart-btn">AUDIO FERMO — TOCCA PER RIAVVIARE</button>
        <p class="hint">Il dispositivo di uscita ha smesso di funzionare. Succede soprattutto con cuffie Bluetooth (AirPods) quando cambiano modalità, per esempio se si attiva il loro microfono.<br>
        Il riavvio ricarica i file caricati; le registrazioni fatte con REC vanno perse.</p>
      </div>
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
      const e = new Encoder(this.store, (p) => this.setLearnTarget(p) || this.assignTo(p));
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
      if (this.setLearnTarget(PARAMS[i])) return;
      this.store.set(i, this.store.get(i) >= 0.5 ? 0 : 1);
    });

    // Riga della pagina: pulsanti (es. GRANI ON / FREEZE) e cambio banco A/B
    this.$pageRow.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.bank !== undefined) { this.setBank(Number(b.dataset.bank)); return; }
      if (b.dataset.modslot !== undefined) { this.selectModSlot(Number(b.dataset.modslot)); return; }
      if (b.dataset.modtype !== undefined) {
        this.store.set(trackParamIndex(this.track, `mod${this.modSlot + 1}.type`), Number(b.dataset.modtype));
        return;
      }
      if (b.dataset.assign !== undefined) { this.setAssigning(!this.assigning); return; }
      const i = trackParamIndex(this.track, b.dataset.k);
      if (this.setLearnTarget(PARAMS[i])) return;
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

    this.setupMidi();
    this.setupProjects();

    $('.start-btn').addEventListener('click', () => this.startAudio());
    $('.resume-btn').addEventListener('click', () => this.audio.resume());
    $('.restart-btn').addEventListener('click', () => this.restartAudio());

    this.selectTrack(0);
    this.selectPage('sorgente');
  }

  // Con le cuffie Bluetooth il dispositivo può sparire per un attimo (cambio di profilo):
  // si riavvia da soli, con una breve attesa perché il dispositivo si assesti. Se l'errore
  // si ripete a raffica il riavvio automatico non serve e si chiede un tocco.
  showAudioError() {
    this.root.querySelector('.resume-overlay').classList.add('hidden');
    this.releaseKeys();
    const now = performance.now();
    this.autoRestarts = (this.autoRestarts || []).filter((t) => now - t < AUTO_RESTART_WINDOW_MS);
    if (this.autoRestarts.length < AUTO_RESTART_MAX) {
      this.autoRestarts.push(now);
      this.toast('Dispositivo audio cambiato: riavvio dell\'audio…');
      setTimeout(() => this.restartAudio(), AUTO_RESTART_DELAY_MS);
      return;
    }
    this.root.querySelector('.error-overlay').classList.remove('hidden');
  }

  async restartAudio() {
    if (!this.audio.failed || this.restarting) return;
    this.restarting = true;
    this.root.querySelector('.error-overlay').classList.add('hidden');
    try {
      const reloaded = await this.audio.restart();
      this.midi.applyClockSource();
      this.$input.classList.remove('on');
      this.lastPeaksVersion = -1;
      const files = reloaded.length ? ` · ricaricate le tracce ${reloaded.map((t) => t + 1).join(', ')}` : '';
      this.toast(`Audio riavviato · ${this.audio.sampleRate} Hz${files}`);
    } catch (err) {
      console.error(err);
      this.toast(`Impossibile riavviare l'audio: ${err.message}`);
      this.root.querySelector('.error-overlay').classList.remove('hidden');
    } finally {
      this.restarting = false;
    }
  }

  async startAudio() {
    try {
      await this.audio.start();
      this.root.querySelector('.start-overlay').classList.add('hidden');
      this.midi.applyClockSource(); // il worklet nasce con il clock interno
      const mode = this.audio.shared ? 'SharedArrayBuffer' : 'messaggi';
      this.toast(`Audio avviato · ${this.audio.sampleRate} Hz · parametri via ${mode}`);
    } catch (err) {
      console.error(err);
      this.toast(`Impossibile avviare l'audio: ${err.message}`);
    }
  }

  // ——— Progetti ———

  setupProjects() {
    this.projects = new ProjectManager(this.store, this.audio, this.midi);
    this.projects.onLoaded = () => {
      this.releaseKeys();
      this.selectTrack(this.track);
      this.$bpm.value = this.store.get(paramIndex('bpm')).toFixed(1);
      this.lastPeaksVersion = -1;
      this.display.seamUntil = 0;
    };
    this.projectPanel = new ProjectPanel(this.projects, {
      ensureAudio: () => this.ensureAudio(),
      toast: (text) => this.toast(text),
    });
    this.root.appendChild(this.projectPanel.el);
    this.$fileBtn = this.root.querySelector('.file-btn');
    this.$fileBtn.addEventListener('click', () => {
      if (this.learning) this.setLearning(false);
      if (this.assigning) this.setAssigning(false);
      this.releaseKeys();
      this.projectPanel.show();
    });
    window.addEventListener('beforeunload', (e) => { if (this.audio.masterRecording) e.preventDefault(); });
  }

  // Con la registrazione del master in corso il pulsante FILE mostra il tempo.
  refreshRecording() {
    const on = this.audio.masterRecording;
    const text = on ? `● ${clockText(this.audio.masterSeconds)}` : 'FILE';
    if (this.$fileBtn.textContent === text) return;
    this.$fileBtn.textContent = text;
    this.$fileBtn.classList.toggle('recording', on);
    if (this.projectPanel.visible) this.projectPanel.refreshRec();
  }

  // ——— MIDI ———

  setupMidi() {
    const midi = this.midi;
    this.$midiBtn = this.root.querySelector('.midi-btn');
    this.midiPanel = new MidiPanel(midi, {
      onLearn: () => this.setLearning(true),
      onClose: () => {},
    });
    this.root.appendChild(this.midiPanel.el);
    this.$midiBtn.addEventListener('click', () => {
      if (this.learning) { this.setLearning(false); return; }
      this.midiPanel.show();
    });
    midi.getTrack = () => this.track;
    midi.onNote = (track, note, vel, on) => {
      if (on) this.ensureAudio().then(() => this.audio.note(track, note, vel, true));
      else this.audio.note(track, note, 0, false);
      if (track === this.track) this.play.flash(note, on);
    };
    midi.onLearn = (ch, cc) => this.learnCc(ch, cc);
    midi.onChange = () => {
      if (this.midiPanel.visible) this.midiPanel.refresh();
      this.refreshMidi();
    };
    if (midi.supported && midi.settings.enabled) midi.enable(); // permesso già concesso: nessuna richiesta
    this.refreshMidi();
  }

  setLearning(on) {
    if (on && !this.midi.ready) {
      this.toast(this.midi.supported ? 'Attiva prima il MIDI dal pannello MIDI' : 'MIDI non disponibile in questo browser');
      return;
    }
    if (on && this.assigning) this.setAssigning(false);
    this.learning = on;
    this.learnTarget = null;
    this.root.classList.toggle('learning', on);
    this.refreshMidi();
    if (on) this.toast('LEARN: tocca un encoder o un pulsante, poi muovi un controllo MIDI · Esc o LEARN per uscire');
  }

  /** In LEARN il tocco sceglie il parametro invece di cambiarlo. Restituisce true se intercettato. */
  setLearnTarget(p) {
    if (!this.learning || !p) return false;
    this.learnTarget = p;
    this.refreshMidi();
    const cc = this.midi.map.ccOf(p.index);
    this.toast(`${paramLabel(p)}: muovi un controllo MIDI${cc ? ` (ora CC ${cc.cc}, canale ${cc.ch + 1})` : ''}`);
    return true;
  }

  learnCc(ch, cc) {
    if (!this.learning) return false;
    const p = this.learnTarget;
    if (!p) {
      const now = performance.now();
      if (now - (this.lastLearnHint || 0) > 2000) {
        this.lastLearnHint = now;
        this.toast(`CC ${cc} ricevuto: tocca prima il parametro da controllare`);
      }
      return true;
    }
    this.midi.learn(ch, cc, p.index);
    this.learnTarget = null;
    this.refreshMidi();
    this.toast(`CC ${cc} · canale ${ch + 1} → ${paramLabel(p)}`);
    return true;
  }

  refreshMidi() {
    const midi = this.midi;
    this.$midiBtn.textContent = this.learning ? 'LEARN' : 'MIDI';
    this.$midiBtn.classList.toggle('on', this.learning);
    this.$midiBtn.classList.toggle('unsupported', !midi.supported);
    const ext = midi.clockExternal;
    this.$bpm.disabled = ext;
    this.$bpm.title = ext ? 'Tempo dal clock MIDI esterno' : '';
    const target = this.learnTarget ? this.learnTarget.index : -1;
    for (const e of this.encoders) {
      const cc = e.param ? midi.map.ccOf(e.param.index) : null;
      e.setCc(cc ? `CC${cc.cc}` : '');
      e.el.classList.toggle('learn-target', !!e.param && e.param.index === target);
    }
    for (const b of this.root.querySelectorAll('.page-row button[data-k], .mixrow button[data-k]')) {
      const t = b.dataset.t !== undefined ? Number(b.dataset.t) : this.track;
      b.classList.toggle('learn-target', target >= 0 && trackParamIndex(t, b.dataset.k) === target);
    }
  }

  showResume(show) {
    if (!this.audio.ctx || this.audio.failed) return;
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

  /** get(key) per la traccia corrente: valori usati dalle condizioni del registro. */
  trackGetter() {
    const t = this.track;
    return (key) => this.store.get(trackParamIndex(t, key));
  }

  banksOf(page = this.page) {
    return pageBanks(page, this.sourceMode(), this.trackGetter(), this.modSlot, this.track);
  }

  setBank(b) {
    const n = this.banksOf();
    this.banks[this.page] = ((b % n) + n) % n;
    this.refreshPageRow();
    this.bindEncoders();
  }

  selectModSlot(s) {
    this.modSlot = s;
    this.modHist.fill(0);
    this.buildPageRow();
    this.bindEncoders();
  }

  modType() {
    return Math.round(this.store.get(trackParamIndex(this.track, `mod${this.modSlot + 1}.type`)));
  }

  _seg(cls, label, items) {
    const seg = document.createElement('div');
    seg.className = `seg ${cls}`;
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', label);
    for (const [attr, value, text, title] of items) {
      const b = document.createElement('button');
      b.dataset[attr] = String(value);
      b.textContent = text;
      if (title) b.title = title;
      seg.appendChild(b);
    }
    return seg;
  }

  /** Riga sopra le tab: pulsanti della pagina e, se servono, i banchi di encoder. */
  buildPageRow() {
    const row = this.$pageRow;
    row.textContent = '';
    const isMod = this.page === 'mod';
    if (isMod) {
      row.appendChild(this._seg('modslots', 'Slot di modulazione',
        Array.from({ length: NUM_MOD_SLOTS }, (_, k) => ['modslot', k, `M${k + 1}`, `Slot di modulazione ${k + 1}`])));
      row.appendChild(this._seg('modtypes', 'Tipo di modulatore',
        [['modtype', MOD_TYPE.LFO, 'LFO'], ['modtype', MOD_TYPE.ENV, 'ENV'], ['modtype', MOD_TYPE.SEQ, 'SEQ']]));
    }
    const btns = pageButtons(this.track, this.page, this.trackGetter(), this.modSlot);
    for (const p of btns) {
      const b = document.createElement('button');
      b.className = 'toggle';
      b.dataset.k = p.key;
      b.textContent = p.short;
      b.title = p.name;
      row.appendChild(b);
    }
    if (isMod) {
      const b = document.createElement('button');
      b.className = 'toggle assign';
      b.dataset.assign = '1';
      b.textContent = 'ASSEGNA';
      b.title = 'Poi tocca un encoder di qualunque pagina: diventa una destinazione di questo slot (Esc annulla)';
      row.appendChild(b);
    }
    const banks = this.banksOf();
    if ((this.banks[this.page] || 0) >= banks) this.banks[this.page] = 0;
    if (banks > 1) {
      const page = PAGES.find((p) => p.id === this.page);
      const names = isMod ? MOD_BANK_NAMES[this.modType()] : page.banks;
      const seg = this._seg('banks', 'Banco di encoder', Array.from({ length: banks }, (_, k) => [
        'bank', k, names ? names[k] : `BANCO ${String.fromCharCode(65 + k)}`, 'Cambia banco di encoder (B)']));
      row.appendChild(seg);
    }
    row.classList.toggle('hidden', row.children.length === 0);
    this.refreshPageRow();
    if (this.$midiBtn) this.refreshMidi();
  }

  refreshPageRow() {
    const bank = this.banks[this.page] || 0;
    const type = this.page === 'mod' ? this.modType() : -1;
    for (const b of this.$pageRow.querySelectorAll('button')) {
      const d = b.dataset;
      let on;
      if (d.bank !== undefined) on = Number(d.bank) === bank;
      else if (d.modslot !== undefined) on = Number(d.modslot) === this.modSlot;
      else if (d.modtype !== undefined) on = Number(d.modtype) === type;
      else if (d.assign !== undefined) on = this.assigning;
      else on = this.store.get(trackParamIndex(this.track, d.k)) >= 0.5;
      b.classList.toggle('on', on);
    }
  }

  setAssigning(on) {
    if (on && this.learning) this.setLearning(false);
    this.assigning = on;
    this.root.classList.toggle('assigning', on);
    this.refreshPageRow();
    if (on) this.toast(`ASSEGNA → MOD ${this.modSlot + 1}: tocca un encoder di questa traccia, in qualunque pagina`);
  }

  /** Chiamato dall'encoder al tocco: con ASSEGNA attivo il parametro diventa una destinazione. */
  assignTo(p) {
    if (!this.assigning) return false;
    const t = this.track;
    const local = p.index - GLOBAL_COUNT - p.track * TRACK_PARAM_COUNT;
    const target = p.track === t && local >= 0 ? TARGET_OF_LOCAL[local] : -1;
    if (target < 0) {
      this.toast(p.track !== t ? 'Si possono modulare solo i parametri della traccia selezionata' : `${p.name}: non modulabile`);
      return true;
    }
    const slot = this.modSlot + 1;
    let free = -1;
    for (let d = 1; d <= MOD_DESTS; d++) {
      const v = Math.round(this.store.get(trackParamIndex(t, `mod${slot}.dst${d}`)));
      if (v === target) { free = d; break; }
      if (v < 0 && free < 0) free = d;
    }
    if (free < 0) {
      this.toast(`MOD ${slot}: le 4 destinazioni sono occupate`);
    } else {
      this.store.set(trackParamIndex(t, `mod${slot}.dst${free}`), target);
      const amtIdx = trackParamIndex(t, `mod${slot}.amt${free}`);
      if (this.store.get(amtIdx) === 0) this.store.set(amtIdx, 0.5);
      const pct = Math.round(this.store.get(amtIdx) * 100);
      this.toast(`MOD ${slot} → ${targetName(target)} (${pct > 0 ? '+' : ''}${pct}%) · profondità nel banco DEST`);
    }
    this.setAssigning(false);
    return true;
  }

  /** Scostamento normalizzato del parametro p dovuto alla modulazione (dalla telemetria). */
  modOffsetOf(p) {
    if (!p || p.track < 0) return 0;
    const local = p.index - GLOBAL_COUNT - p.track * TRACK_PARAM_COUNT;
    const target = TARGET_OF_LOCAL[local];
    if (target < 0) return 0;
    const tele = this.audio.tele;
    let off = 0;
    for (let s = 1; s <= NUM_MOD_SLOTS; s++) {
      for (let d = 1; d <= MOD_DESTS; d++) {
        if (Math.round(this.store.get(trackParamIndex(p.track, `mod${s}.dst${d}`))) !== target) continue;
        off += this.store.get(trackParamIndex(p.track, `mod${s}.amt${d}`)) * tele[trackTele(p.track, TELE.T_MOD_OUT_0 + s - 1)];
      }
    }
    return off;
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
    const params = trackParamsForPage(this.track, this.page, this.sourceMode(), this.banks[this.page] || 0,
      this.trackGetter(), this.modSlot);
    this.encoders.forEach((e, i) => {
      const p = params[i];
      // Nella pagina MIX l'etichetta dice di quale traccia è il parametro.
      e.bind(p, p && this.page === 'mix' ? `${p.short} ${p.track + 1}` : undefined);
    });
    if (this.$midiBtn) this.refreshMidi();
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
    if (i === trackParamIndex(t, 'tape.xfade')) this.display.showSeam();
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
    if (p && p.track === t && CONDITION_KEYS.has(p.key)) {
      this.buildPageRow();
      this.bindEncoders();
    }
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
        if (startsRecording) this.audio.forgetFile(t);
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
        this.audio.forgetFile(t);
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
    if (this.audio.failed) {
      this.audio.files.set(t, file);
      this.toast(`${file.name}: verrà caricato sulla traccia ${t + 1} al riavvio dell'audio`);
      return;
    }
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
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (this.projectPanel.visible) { // niente scorciatoie dietro al pannello
        if (e.code === 'Escape') this.projectPanel.hide();
        return;
      }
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
        case 'KeyP': this.releaseKeys(); this.projectPanel.show(); break;
        case 'KeyM': if (this.midiPanel.visible) this.midiPanel.hide(); else this.midiPanel.show(); break;
        case 'Escape':
          if (this.midiPanel.visible) this.midiPanel.hide();
          else if (this.learning) this.setLearning(false);
          else if (this.assigning) this.setAssigning(false);
          else return;
          break;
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
    this.refreshRecording();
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
    if (this.midiPanel.visible && this.midi.clockExternal) this.midiPanel.refreshClockState();
    // Anelli di modulazione sugli encoder
    for (const e of this.encoders) e.setMod(this.audio.ctx ? this.modOffsetOf(e.param) : 0);

    if (this.page === 'mod') {
      const s = this.modSlot;
      const out = tele[trackTele(t, TELE.T_MOD_OUT_0 + s)];
      this.modHist[this.modHistPos] = out;
      this.modHistPos = (this.modHistPos + 1) % this.modHist.length;
      const mv = this.modView || (this.modView = {
        values: new Float32Array(SEQ_MAX_STEPS), probs: new Float32Array(SEQ_MAX_STEPS), dests: [],
      });
      const k = (n) => this.store.get(trackParamIndex(t, `mod${s + 1}.${n}`));
      mv.slot = s;
      const type = this.modType();
      if (mv.type !== type) this.modHist.fill(0); // la storia del tipo precedente non vale più
      mv.type = type;
      mv.out = out;
      mv.hist = this.modHist;
      mv.histPos = this.modHistPos;
      mv.steps = Math.round(k('steps'));
      mv.step = tele[trackTele(t, TELE.T_MOD_STEP_0 + s)];
      for (let j = 0; j < SEQ_MAX_STEPS; j++) { mv.values[j] = k(`step${j + 1}`); mv.probs[j] = k(`prob${j + 1}`); }
      mv.dests.length = 0;
      for (let d = 1; d <= MOD_DESTS; d++) {
        const dst = Math.round(k(`dst${d}`));
        if (dst >= 0) mv.dests.push(`${targetName(dst)} ${Math.round(k(`amt${d}`) * 100)}%`);
      }
      this.display.draw(tele, t, 'mod', mv);
    } else if (this.page === 'grani') {
      const gv = this.grainView || (this.grainView = { position: 0, spray: 0, on: false });
      gv.position = this.store.get(trackParamIndex(t, 'grains.position'));
      gv.spray = this.store.get(trackParamIndex(t, 'grains.spray'));
      gv.on = this.store.get(trackParamIndex(t, 'grains.on')) >= 0.5;
      this.display.draw(tele, t, 'grains', gv);
    } else {
      this.display.draw(tele, t, this.page === 'colore' ? 'color' : null,
        { compOn: this.store.get(trackParamIndex(t, 'color.ratio')) > 1.001 });
    }
    requestAnimationFrame(() => this.frame());
  }
}
