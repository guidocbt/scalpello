// Display su canvas: forma d'onda del nastro con regione di loop, crossfade e testina;
// meter di traccia e master con riduzione del limiter.
import { TELE, trackTele } from '../telemetry.js';
import { TAPE_STATE, PEAK_BIN_SHIFT } from '../dsp/tapeLooper.js';

const STATE_LABEL = {
  [TAPE_STATE.EMPTY]: 'VUOTO',
  [TAPE_STATE.RECORDING]: '● REC',
  [TAPE_STATE.PLAYING]: '▶ PLAY',
  [TAPE_STATE.OVERDUB]: '● OVERDUB',
  [TAPE_STATE.STOPPED]: '■ STOP',
};

const C = {
  bg: '#0d0e0c',
  grid: '#1f211c',
  wave: '#d9d3c3',
  waveDim: '#55524a',
  loop: 'rgba(232, 120, 58, 0.10)',
  loopEdge: '#e8783a',
  xfade: 'rgba(232, 120, 58, 0.28)',
  head: '#f4efe2',
  rec: '#ff3b2f',
  text: '#d9d3c3',
  meterLow: '#8fbf5a',
  meterMid: '#e5c14a',
  meterHigh: '#ff3b2f',
};

function dbNorm(lin) {
  if (lin <= 0.001) return 0;
  const db = 20 * Math.log10(lin);
  return Math.max(0, Math.min(1, (db + 60) / 60));
}

export class Display {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.peaks = null;
    this.peaksRecLen = 0;
    this.w = 0; this.h = 0; this.dpr = 1;
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(canvas);
    this.resize();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    this.w = Math.max(1, Math.round(r.width));
    this.h = Math.max(1, Math.round(r.height));
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
  }

  setPeaks(peaks, recLen) {
    this.peaks = peaks;
    this.peaksRecLen = recLen;
  }

  draw(tele, track, numTracks) {
    const g = this.ctx;
    const { w, h, dpr } = this;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, w, h);

    const meterW = 46;
    const waveW = w - meterW - 10;
    this._drawWave(g, tele, track, 0, 0, waveW, h);
    this._drawMeters(g, tele, track, numTracks, w - meterW, 0, meterW, h);
  }

  _drawWave(g, tele, track, x0, y0, w, h) {
    const state = track < 0 ? TAPE_STATE.EMPTY : tele[trackTele(track, TELE.T_STATE)];
    const recLen = track < 0 ? 0 : tele[trackTele(track, TELE.T_REC_LEN)];
    const mid = y0 + h / 2;

    g.strokeStyle = C.grid;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x0, mid + 0.5);
    g.lineTo(x0 + w, mid + 0.5);
    g.stroke();

    if (recLen > 1) {
      const start = tele[trackTele(track, TELE.T_LOOP_START)];
      const len = tele[trackTele(track, TELE.T_LOOP_LEN)];
      const xf = tele[trackTele(track, TELE.T_XFADE)];
      const sx = (s) => x0 + (s / recLen) * w;
      const recording = state === TAPE_STATE.RECORDING;

      if (!recording && len > 0) {
        g.fillStyle = C.loop;
        g.fillRect(sx(start), y0, sx(start + len) - sx(start), h);
        g.fillStyle = C.xfade;
        g.fillRect(sx(start + len - xf), y0, Math.max(1, sx(start + len) - sx(start + len - xf)), h);
        g.fillRect(sx(start), y0, Math.max(1, sx(start + xf) - sx(start)), h);
      }

      // Forma d'onda dalla panoramica a bin (256 campioni per bin).
      const peaks = this.peaks;
      if (peaks) {
        const amp = h * 0.46;
        const binsTotal = peaks.length;
        for (let px = 0; px < w; px++) {
          const a = Math.floor(((px / w) * recLen) / (1 << PEAK_BIN_SHIFT));
          let b = Math.floor((((px + 1) / w) * recLen) / (1 << PEAK_BIN_SHIFT));
          if (b <= a) b = a + 1;
          let m = 0;
          for (let k = a; k < b && k < binsTotal; k++) if (peaks[k] > m) m = peaks[k];
          const s = Math.min(1, Math.sqrt(m)) * amp; // radice: rende visibili i livelli bassi
          const inLoop = recording || ((px / w) * recLen >= start && (px / w) * recLen < start + len);
          g.fillStyle = inLoop ? C.wave : C.waveDim;
          g.fillRect(x0 + px, mid - s, 1, Math.max(1, 2 * s));
        }
      }

      if (!recording && len > 0) {
        g.fillStyle = C.loopEdge;
        g.fillRect(sx(start) - 1, y0, 2, h);
        g.fillRect(sx(start + len) - 1, y0, 2, h);
      }

      if (state === TAPE_STATE.PLAYING || state === TAPE_STATE.OVERDUB) {
        const ph = tele[trackTele(track, TELE.T_PLAYHEAD)];
        g.fillStyle = state === TAPE_STATE.OVERDUB ? C.rec : C.head;
        g.fillRect(sx(ph) - 1, y0, 2, h);
      }
    }

    // Etichette
    g.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textBaseline = 'top';
    g.fillStyle = state === TAPE_STATE.RECORDING || state === TAPE_STATE.OVERDUB ? C.rec : C.text;
    g.fillText(track < 0 ? 'TRACCIA NON ATTIVA (fase 2)' : STATE_LABEL[state] || '', x0 + 8, y0 + 8);
    if (recLen > 1) {
      const sr = tele[TELE.SAMPLE_RATE] || 48000;
      g.fillStyle = C.text;
      g.textAlign = 'right';
      g.fillText(`${(recLen / sr).toFixed(2)} s`, x0 + w - 8, y0 + 8);
      g.textAlign = 'left';
    }
  }

  _drawMeters(g, tele, track, numTracks, x0, y0, w, h) {
    const barW = 8;
    const pad = 6;
    const top = y0 + 8;
    const bh = h - 16;
    const bar = (x, lin) => {
      const n = dbNorm(lin);
      g.fillStyle = C.grid;
      g.fillRect(x, top, barW, bh);
      const fill = n * bh;
      g.fillStyle = lin >= 0.95 ? C.meterHigh : n > 0.8 ? C.meterMid : C.meterLow;
      g.fillRect(x, top + bh - fill, barW, fill);
    };
    if (track >= 0 && track < numTracks) {
      bar(x0, tele[trackTele(track, TELE.T_PEAK_L)]);
      bar(x0 + barW + 2, tele[trackTele(track, TELE.T_PEAK_R)]);
    }
    const mx = x0 + 2 * barW + 2 + pad;
    bar(mx, tele[TELE.MASTER_L]);
    bar(mx + barW + 2, tele[TELE.MASTER_R]);
    // Riduzione di guadagno del limiter: barra che scende dall'alto
    const gr = tele[TELE.LIMITER_GAIN];
    if (gr < 0.999) {
      const n = Math.min(1, (-20 * Math.log10(Math.max(1e-4, gr))) / 12);
      g.fillStyle = C.meterHigh;
      g.fillRect(mx, top, 2 * barW + 2, n * bh * 0.25);
    }
  }
}
