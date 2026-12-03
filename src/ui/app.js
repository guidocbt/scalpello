// Interfaccia principale: selettore tracce, tab delle pagine, 8 encoder, trasporto,
// display e scorciatoie da tastiera.
import {
  PAGES, UI_TRACKS, NUM_TRACKS, trackParamsForPage, trackParamIndex, paramIndex,
} from '../params.js';
import { TELE, trackTele } from '../telemetry.js';
import { TAPE_CMD, TAPE_STATE } from '../dsp/tapeLooper.js';
import { Encoder } from './encoder.js';
import { Display } from './display.js';

const PEAKS_INTERVAL_MS = 200;

export class App {
  constructor(root, store, audio) {
    this.root = root;
    this.store = store;
    this.audio = audio;
    this.track = 0;
    this.page = 'sorgente';
    this.encoders = [];
    this.lastPeaksVersion = -1;
    this.lastPeaksRequest = 0;
    this.render();
    this.bindKeys();
    store.subscribe((i) => this.onParamChange(i));
    audio.onPeaks = (msg) => {
      if (msg.track === this.track) this.display.setPeaks(msg.peaks, msg.recLen);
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
        <button class="t-clear" data-cmd="clear" title="Cancella il nastro (Backspace)">CANC</button>
        <button class="t-quant toggle" data-cmd="quant" title="Quantizza la lunghezza alla battuta (Q)">QUANT</button>
        <button class="t-input toggle" data-cmd="input" title="Ingresso microfono / linea (I)">IN</button>
      </section>
      <nav class="pages" role="tablist" aria-label="Pagine"></nav>
      <section class="encoders"></section>
      <div class="overlay start-overlay">
        <button class="start-btn">TOCCA PER AVVIARE L'AUDIO</button>
        <p class="hint">Scorciatoie: 1–4 tracce · Shift+1–7 o [ ] pagine · spazio play/stop · R rec · Q quant · I ingresso</p>
      </div>
      <div class="overlay resume-overlay hidden"><button class="resume-btn">AUDIO SOSPESO — TOCCA PER RIPRENDERE</button></div>
      <div class="toast hidden" role="status"></div>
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
    this.display = new Display($('.display'));

    for (let t = 0; t < UI_TRACKS; t++) {
      const b = document.createElement('button');
      b.textContent = String(t + 1);
      b.setAttribute('role', 'tab');
      b.disabled = t >= NUM_TRACKS;
      b.title = t >= NUM_TRACKS ? 'Disponibile dalla fase 2' : `Traccia ${t + 1}`;
      b.addEventListener('click', () => this.selectTrack(t));
      this.$tracks.appendChild(b);
    }
    PAGES.forEach((p, i) => {
      const b = document.createElement('button');
      b.textContent = p.name;
      b.dataset.page = p.id;
      b.setAttribute('role', 'tab');
      b.disabled = !p.enabled;
      b.title = p.enabled ? `${p.name} (Shift+${i + 1})` : `${p.name}: in arrivo`;
      b.addEventListener('click', () => this.selectPage(p.id));
      this.$pages.appendChild(b);
    });
    for (let i = 0; i < 8; i++) {
      const e = new Encoder(this.store);
      this.encoders.push(e);
      this.$enc.appendChild(e.el);
    }

    this.root.querySelector('.transport').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) this.transport(b.dataset.cmd);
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

  selectTrack(t) {
    if (t < 0 || t >= UI_TRACKS) return;
    this.track = t;
    [...this.$tracks.children].forEach((b, i) => b.classList.toggle('active', i === t));
    this.lastPeaksVersion = -1;
    this.display.setPeaks(null, 0);
    this.bindEncoders();
    this.refreshQuant();
  }

  selectPage(id) {
    const page = PAGES.find((p) => p.id === id);
    if (!page || !page.enabled) return;
    this.page = id;
    [...this.$pages.children].forEach((b) => b.classList.toggle('active', b.dataset.page === id));
    this.bindEncoders();
  }

  stepPage(dir) {
    const enabled = PAGES.filter((p) => p.enabled);
    const i = enabled.findIndex((p) => p.id === this.page);
    this.selectPage(enabled[(i + dir + enabled.length) % enabled.length].id);
  }

  bindEncoders() {
    const params = trackParamsForPage(this.track, this.page);
    this.encoders.forEach((e, i) => e.bind(params[i]));
  }

  onParamChange(i) {
    for (const e of this.encoders) if (e.param && e.param.index === i) e.refresh();
    if (i === paramIndex('bpm') && document.activeElement !== this.$bpm) {
      this.$bpm.value = this.store.get(i).toFixed(1);
    }
    if (this.track < NUM_TRACKS && i === trackParamIndex(this.track, 'tape.quantize')) this.refreshQuant();
  }

  refreshQuant() {
    if (this.track >= NUM_TRACKS) return;
    const on = this.store.get(trackParamIndex(this.track, 'tape.quantize')) >= 0.5;
    this.$quant.classList.toggle('on', on);
  }

  tapeState() {
    if (this.track >= NUM_TRACKS) return TAPE_STATE.EMPTY;
    return this.audio.tele[trackTele(this.track, TELE.T_STATE)];
  }

  async transport(cmd) {
    if (!this.audio.ctx) {
      await this.startAudio();
      if (!this.audio.ctx) return;
    }
    this.audio.resume();
    if (this.track >= NUM_TRACKS) return;
    const t = this.track;
    switch (cmd) {
      case 'rec':
        if (!this.audio.input && this.tapeState() === TAPE_STATE.EMPTY) {
          await this.toggleInput(true);
          if (!this.audio.input) return;
        }
        this.audio.command(t, TAPE_CMD.REC);
        break;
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
      default:
        break;
    }
  }

  async toggleInput(on) {
    if (on) {
      try {
        await this.audio.enableInput();
        this.toast('Ingresso attivo (elaborazioni del browser disattivate)');
      } catch (err) {
        this.toast(`Ingresso non disponibile: ${err.message}`);
      }
    } else {
      this.audio.disableInput();
      this.toast('Ingresso spento');
    }
    this.$input.classList.toggle('on', !!this.audio.input);
  }

  bindKeys() {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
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
        case 'Backspace': this.transport('clear'); break;
        case 'BracketLeft': this.stepPage(-1); break;
        case 'BracketRight': this.stepPage(1); break;
        default: return;
      }
      e.preventDefault();
    });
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
    const active = this.track < NUM_TRACKS ? this.track : -1;

    if (active >= 0 && this.audio.ctx) {
      const v = tele[trackTele(active, TELE.T_PEAKS_VERSION)];
      const now = performance.now();
      if (v !== this.lastPeaksVersion && now - this.lastPeaksRequest > PEAKS_INTERVAL_MS) {
        this.lastPeaksVersion = v;
        this.lastPeaksRequest = now;
        this.audio.requestPeaks(active);
      }
      const s = tele[trackTele(active, TELE.T_STATE)];
      this.$rec.classList.toggle('on', s === TAPE_STATE.RECORDING || s === TAPE_STATE.OVERDUB);
      this.$play.classList.toggle('on', s === TAPE_STATE.PLAYING || s === TAPE_STATE.OVERDUB);
    }

    if (this.audio.ctx) {
      const cpu = tele[TELE.CPU] * 100;
      this.$cpu.textContent = `DSP ${cpu.toFixed(1)}% · ${Math.round(this.audio.latencyMs)} ms`;
      this.$cpu.classList.toggle('warn', cpu > 60);
    }
    this.display.draw(tele, active, NUM_TRACKS);
    requestAnimationFrame(() => this.frame());
  }
}
