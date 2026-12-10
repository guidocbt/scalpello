// Ponte tra UI e AudioWorklet: avvio del contesto (solo dopo un gesto), ingresso,
// parametri (SharedArrayBuffer o messaggi raggruppati), telemetria e ripresa dopo interruzioni.
import workletUrl from './worklet/processor.js?worker&url';
import { PARAM_COUNT } from './params.js';
import { TELE_SIZE } from './telemetry.js';
import { decodeAudioFile } from './io/decode.js';

export const MAX_SAMPLE_SECONDS = 60;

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
  }

  get running() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  // Va chiamata dentro un gestore di gesto dell'utente (requisito iOS).
  async start() {
    if (this.ctx) return this.resume();
    const ctx = new AudioContext({ latencyHint: 'interactive' });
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
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.resume();
    });
    await resumed;
  }

  async resume() {
    if (!this.ctx) return;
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
    return r;
  }

  requestPeaks(track) {
    if (this.node) this.node.port.postMessage({ type: 'getPeaks', track });
  }

  onMessage(msg) {
    if (msg.type === 'tele') this.tele.set(msg.data);
    else if (msg.type === 'peaks' && this.onPeaks) this.onPeaks(msg);
  }

  get sampleRate() {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  get latencyMs() {
    if (!this.ctx) return 0;
    return ((this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0)) * 1000;
  }
}
