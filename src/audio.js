// Ponte tra UI e AudioWorklet: avvio del contesto (solo dopo un gesto), ingresso,
// parametri (SharedArrayBuffer o messaggi raggruppati), telemetria e ripresa dopo interruzioni.
import workletUrl from './worklet/processor.js?worker&url';
import { PARAM_COUNT } from './params.js';
import { TELE_SIZE } from './telemetry.js';
import { decodeAudioFile } from './io/decode.js';
import { wavHeader, encodePcm24 } from './io/wav.js';

export const MAX_SAMPLE_SECONDS = 60;
export const MAX_MASTER_SECONDS = 600; // ~170 MB a 48 kHz, 24 bit stereo

const SAMPLE_CHUNK = 65536;
const REPLY_TIMEOUT_MS = 3000;

export class AudioBridge {
  constructor(store) {
    this.store = store;
    this.ctx = null;
    this.node = null;
    this.input = null;
    this.inputStream = null;
    this.tele = new Float32Array(TELE_SIZE);
    this.shared = false;
    this.onPeaks = null;
    this.onStateChange = null;
    this.onError = null;
    // Motore fermo per un errore del dispositivo o del renderer: serve restart().
    this.failed = false;
    // Ultimo file caricato per traccia, per ricaricarlo dopo un riavvio.
    this.files = new Map();
    this.visibilityBound = false;
    this.replies = new Map(); // id della richiesta → resolve
    this.requestId = 0;
    // Registrazione del master in corso: { parts, frames, sampleRate, done }
    this.master = null;
    this.onMasterEnd = null; // (risultato) quando la registrazione è chiusa
  }

  get running() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  // Va chiamata dentro un gestore di gesto dell'utente (requisito iOS).
  async start(latencyHint = 'interactive') {
    if (this.ctx) return this.resume();
    const ctx = new AudioContext({ latencyHint });
    this.ctx = ctx;
    // Su iOS il resume deve partire nello stesso gesto, prima di qualunque await.
    const resumed = ctx.resume();
    await ctx.audioWorklet.addModule(workletUrl);

    this.shared = typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated === true;
    const processorOptions = {};
    if (this.shared) {
      const paramSab = new SharedArrayBuffer(PARAM_COUNT * 4);
      const teleSab = new SharedArrayBuffer(TELE_SIZE * 4);
      this.store.attachShared(new Float32Array(paramSab));
      this.tele = new Float32Array(teleSab);
      processorOptions.paramSab = paramSab;
      processorOptions.teleSab = teleSab;
    }

    this.node = new AudioWorkletNode(ctx, 'scalpello-engine', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers', // un ingresso mono finisce su entrambi i canali
      processorOptions,
    });
    this.node.port.onmessage = (e) => this.onMessage(e.data);
    this.node.connect(ctx.destination);

    if (!this.shared) this.store.markAllDirty();
    this.store.setPort(this.node.port);

    ctx.onstatechange = () => this.onStateChange && this.onStateChange(ctx.state);
    // Chrome segnala così i guasti del dispositivo di uscita (es. cuffie Bluetooth che
    // cambiano profilo): da quel momento il contesto non elabora più nulla.
    ctx.addEventListener('error', (e) => this.fail(ctx, (e && e.message) || 'errore del dispositivo audio'));
    this.node.onprocessorerror = () => this.fail(ctx, 'errore nel motore DSP');
    if (!this.visibilityBound) {
      this.visibilityBound = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.resume();
      });
    }
    await resumed;
  }

  fail(ctx, reason) {
    if (ctx !== this.ctx || this.failed) return;
    this.failed = true;
    console.error(`Audio fermo: ${reason}`);
    if (this.onError) this.onError(reason);
  }

  /**
   * Ricrea contesto e worklet dopo un errore. Va chiamata dentro un gesto dell'utente.
   * I parametri vengono rispediti e i file caricati ricaricati; le registrazioni
   * (REC) vivevano solo nel worklet e vanno perse. Il microfono resta spento.
   */
  async restart() {
    this._finishMaster(); // ciò che è arrivato prima del guasto non va perso
    const old = this.ctx;
    if (old) {
      old.onstatechange = null;
      this.disableInput();
      if (this.node) {
        this.node.port.onmessage = null;
        this.node.onprocessorerror = null;
        this.node.disconnect();
      }
      old.close().catch(() => {}); // senza await: start() deve creare il nuovo contesto nel gesto
    }
    this.ctx = null;
    this.node = null;
    this.failed = false;
    try {
      // Dopo un guasto del dispositivo si chiede un buffer più grande: con le cuffie
      // Bluetooth la latenza è già alta, e un buffer piccolo può essere la causa.
      await this.start('playback');
    } catch (err) {
      this.failed = true; // si potrà ritentare
      throw err;
    }
    const reloaded = [];
    for (const [track, file] of this.files) {
      try {
        await this.loadFile(track, file);
        reloaded.push(track);
      } catch (err) {
        console.error(err);
        this.files.delete(track);
      }
    }
    return reloaded;
  }

  /** La traccia non contiene più il file caricato (cancellata o registrata da capo). */
  forgetFile(track) {
    this.files.delete(track);
  }

  async resume() {
    if (!this.ctx || this.failed) return;
    // 'interrupted' (Safari: telefonata, Siri) e 'suspended' si riprendono allo stesso modo.
    if (this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      try { await this.ctx.resume(); } catch { /* ritenta al prossimo gesto */ }
    }
  }

  async enableInput() {
    if (this.input) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
      },
    });
    this.inputStream = stream;
    this.input = this.ctx.createMediaStreamSource(stream);
    this.input.connect(this.node);
  }

  disableInput() {
    if (!this.input) return;
    this.input.disconnect();
    for (const t of this.inputStream.getTracks()) t.stop();
    this.input = null;
    this.inputStream = null;
  }

  command(track, cmd) {
    if (this.node) this.node.port.postMessage({ type: 'cmd', track, cmd });
  }

  /** Eventi del clock MIDI verso il motore: source, tick, start, stop, continue, spp. */
  clock(op, value = 0) {
    if (this.node) this.node.port.postMessage({ type: 'clock', op, value });
  }

  note(track, note, vel, on) {
    if (this.node) this.node.port.postMessage({ type: 'note', track, note, vel, on });
  }

  /** Decodifica un file e lo trasferisce (senza copia) al worklet. */
  async loadFile(track, file) {
    const data = await file.arrayBuffer();
    const r = await decodeAudioFile(this.ctx, data, MAX_SAMPLE_SECONDS);
    this.node.port.postMessage(
      { type: 'load', track, L: r.L, R: r.R, length: r.length },
      [r.L.buffer, r.R.buffer],
    );
    this.files.set(track, file);
    return r;
  }

  _request(msg) {
    return new Promise((resolve, reject) => {
      const id = ++this.requestId;
      const timer = setTimeout(() => {
        this.replies.delete(id);
        reject(new Error('il motore audio non risponde'));
      }, REPLY_TIMEOUT_MS);
      this.replies.set(id, (r) => { clearTimeout(timer); resolve(r); });
      this.node.port.postMessage({ ...msg, id });
    });
  }

  /** Copia dell'audio di una traccia: { L, R, sampleRate } oppure null se è vuota. */
  async readSample(track) {
    let L = null, R = null, offset = 0, length = 0;
    do {
      const r = await this._request({ type: 'getSample', track, offset, count: SAMPLE_CHUNK });
      if (r.busy) throw new Error(`la traccia ${track + 1} sta registrando o caricando: premi STOP`);
      if (!L) {
        length = r.length;
        if (length < 2) return null;
        L = new Float32Array(length);
        R = new Float32Array(length);
      } else if (r.length !== length) {
        throw new Error(`la traccia ${track + 1} è cambiata durante il salvataggio`);
      }
      L.set(r.L, offset);
      R.set(r.R, offset);
      offset += r.L.length;
    } while (offset < length);
    return { L, R, sampleRate: this.sampleRate };
  }

  get masterRecording() {
    return !!this.master && !this.master.stopping;
  }

  get masterSeconds() {
    return this.master ? this.master.frames / this.master.sampleRate : 0;
  }

  startMasterRec() {
    if (!this.node || this.master) return false;
    this.master = { parts: [], frames: 0, sampleRate: this.sampleRate, stopping: false };
    this.node.port.postMessage({ type: 'masterRec', on: true });
    return true;
  }

  stopMasterRec() {
    if (!this.masterRecording) return;
    this.master.stopping = true;
    this.node.port.postMessage({ type: 'masterRec', on: false });
  }

  _finishMaster() {
    const m = this.master;
    if (!m) return;
    this.master = null;
    const blob = new Blob([wavHeader(m.frames, m.sampleRate, 24, 1), ...m.parts], { type: 'audio/wav' });
    if (this.onMasterEnd) this.onMasterEnd({ blob, seconds: m.frames / m.sampleRate });
  }

  requestPeaks(track) {
    if (this.node) this.node.port.postMessage({ type: 'getPeaks', track });
  }

  onMessage(msg) {
    if (msg.type === 'tele') this.tele.set(msg.data);
    else if (msg.type === 'peaks' && this.onPeaks) this.onPeaks(msg);
    else if (msg.type === 'sample') {
      const resolve = this.replies.get(msg.id);
      if (resolve) { this.replies.delete(msg.id); resolve(msg); }
    } else if (msg.type === 'mrec' && this.master) {
      const m = this.master;
      const n = Math.min(msg.n, MAX_MASTER_SECONDS * m.sampleRate - m.frames);
      if (n > 0) {
        m.parts.push(encodePcm24(msg.L, msg.R, n));
        m.frames += n;
      }
      if (n < msg.n) this.stopMasterRec();
    } else if (msg.type === 'mrecEnd') this._finishMaster();
  }

  get sampleRate() {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  get latencyMs() {
    if (!this.ctx) return 0;
    return ((this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0)) * 1000;
  }
}
