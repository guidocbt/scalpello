// Display su canvas: forma d'onda del campione con, a seconda della modalità, regione di
// loop e testina (Nastro), regione start/end e testine delle voci (Poly), fette (Slice).
// A destra i meter della traccia e del master con la riduzione del limiter.
import { TELE, trackTele } from '../telemetry.js';
import { TAPE_STATE } from '../dsp/tapeLooper.js';
import { PEAK_BIN_SHIFT } from '../dsp/sampleBuffer.js';
import { NUM_VOICES } from '../dsp/sampler.js';
import { MAX_GRAINS, GRAIN_PEAK_BINS, GRAIN_BUFFER_SECONDS } from '../dsp/grains.js';

const STATE_LABEL = {
  [TAPE_STATE.EMPTY]: 'VUOTO',
  [TAPE_STATE.RECORDING]: '● REC',
  [TAPE_STATE.PLAYING]: '▶ PLAY',
  [TAPE_STATE.OVERDUB]: '● OVERDUB',
  [TAPE_STATE.STOPPED]: '■ STOP',
  [TAPE_STATE.LOADING]: 'CARICAMENTO',
};
const MODE_LABEL = ['NASTRO', 'POLY', 'SLICE'];

// Palette a tre grigi (#212529, #CED4DA, #F8F9FA) più trasparenze; colori solo per i segnali
// con un significato: registrazione, modulazione, meter.
const C = {
  bg: '#212529',
  grid: '#33383d',
  wave: '#CED4DA',
  waveDim: '#5c6268',
  loop: 'rgba(248, 249, 250, 0.07)',
  loopEdge: '#F8F9FA',
  xfade: 'rgba(33, 37, 41, 0.55)', // scurisce la forma d'onda nella zona di crossfade
  xfadeRamp: '#F8F9FA',
  slice: 'rgba(206, 212, 218, 0.35)',
  sliceHit: 'rgba(248, 249, 250, 0.22)',
  head: '#F8F9FA',
  voice: '#F8F9FA',
  rec: '#ff3b2f',
  text: '#F8F9FA',
  dim: '#CED4DA',
  meterLow: '#8fbf5a',
  meterMid: '#e5c14a',
  meterHigh: '#ff3b2f',
  grain: '#F8F9FA',
  grainRev: '#5fd0c0',
  band: 'rgba(248, 249, 250, 0.08)',
  frozen: 'rgba(95, 208, 192, 0.10)',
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
    this.slices = null;
    this.w = 0; this.h = 0; this.dpr = 1;
    this.seamUntil = 0; // fino a quando mostrare l'ingrandimento della giunzione del loop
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

  /** Mostra per qualche istante l'ingrandimento della giunzione (mentre si muove XFADE). */
  showSeam(ms = 1500) {
    this.seamUntil = performance.now() + ms;
  }

  setPeaks(peaks, recLen, slices) {
    this.peaks = peaks;
    this.slices = slices || null;
  }

  /**
   * view 'grains': vista della nuvola di grani (pagina GRANI). grain = { position, spray, on }.
   */
  draw(tele, track, view, grain) {
    const g = this.ctx;
    const { w, h, dpr } = this;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, w, h);
    const meterW = 46;
    if (view === 'grains') this._drawGrains(g, tele, track, 0, 0, w - meterW - 10, h, grain);
    else if (view === 'mod') this._drawMod(g, 0, 0, w - meterW - 10, h, grain);
    else this._drawWave(g, tele, track, 0, 0, w - meterW - 10, h);
    if (view === 'color') this._drawGr(g, tele, track, w - meterW - 10, h, grain && grain.compOn);
    this._drawMeters(g, tele, track, w - meterW, 0, meterW, h);
  }

  // Pagina MOD: storia dell'uscita dello slot (LFO/ENV) o i passi del sequencer (SEQ).
  _drawMod(g, x0, y0, w, h, mv) {
    // In basso resta una riga libera per le destinazioni: il grafico non ci passa sopra.
    const top = y0 + 18, bh = h - 38;
    const unipolar = mv.type === 1;
    const yOf = (v) => (unipolar ? top + bh - v * bh : top + bh / 2 - v * (bh / 2 - 2));
    g.fillStyle = C.grid;
    g.fillRect(x0, unipolar ? top + bh : top + bh / 2, w, 1);
    if (mv.type === 2) {
      const n = Math.max(2, mv.steps);
      const cw = w / n;
      const cur = Math.round(mv.step) % n;
      for (let j = 0; j < n; j++) {
        const v = mv.values[j];
        const y = yOf(v), y0b = yOf(0);
        g.globalAlpha = 0.25 + 0.75 * mv.probs[j];
        g.fillStyle = j === cur ? C.grainRev : C.loopEdge;
        g.fillRect(x0 + j * cw + 2, Math.min(y, y0b), cw - 4, Math.max(2, Math.abs(y - y0b)));
      }
      g.globalAlpha = 1;
    }
    // Storia dell'uscita (scorre da destra a sinistra)
    const hist = mv.hist, L = hist.length;
    g.strokeStyle = C.grainRev;
    g.lineWidth = 2;
    g.beginPath();
    for (let k = 0; k < L; k++) {
      const v = hist[(mv.histPos + k) % L];
      const x = x0 + (k / (L - 1)) * w;
      const y = yOf(v);
      if (k === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
    g.fillStyle = C.grainRev;
    g.beginPath();
    g.arc(x0 + w - 4, yOf(mv.out), 4, 0, 2 * Math.PI);
    g.fill();

    g.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textBaseline = 'top';
    g.fillStyle = C.text;
    const typeName = ['LFO', 'ENV', 'SEQ'][mv.type] || '';
    g.fillText(`MOD ${mv.slot + 1} · ${typeName} · ${(mv.out >= 0 ? '+' : '') + mv.out.toFixed(2)}`, x0 + 6, y0 + 3);
    g.fillStyle = mv.dests.length ? C.dim : C.dim;
    const dtext = mv.dests.length ? mv.dests.join('  ·  ') : 'nessuna destinazione: ASSEGNA o banco DEST';
    g.textBaseline = 'bottom';
    g.fillText(dtext, x0 + 6, y0 + h - 3, w - 12);
  }

  // Riduzione di guadagno del compressore: barra dall'alto, scala 0..24 dB.
  _drawGr(g, tele, track, right, h, compOn) {
    const gr = compOn ? tele[trackTele(track, TELE.T_COMP_GR)] : 0;
    const x = right - 14, top = 40, bh = h - 52;
    g.fillStyle = C.grid;
    g.fillRect(x, top, 8, bh);
    g.fillStyle = C.grainRev;
    g.fillRect(x, top, 8, Math.min(1, gr / 24) * bh);
    g.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textBaseline = 'top';
    // Con RATIO 1 il compressore è spento: lo si dice, invece di mostrare un GR fermo a zero.
    const txt = compOn ? `GR −${gr.toFixed(1)} dB` : 'COMP OFF · alza RATIO';
    // Fondo dietro al testo: resta leggibile sopra la forma d'onda
    const tw = g.measureText(txt).width;
    g.fillStyle = 'rgba(33, 37, 41, 0.85)';
    g.fillRect(x - tw - 10, top - 2, tw + 8, 15);
    g.fillStyle = gr > 0.05 ? C.grainRev : C.dim;
    g.fillText(txt, x - tw - 6, top);
  }

  // Asse x: tempo all'indietro nel buffer circolare, "ora" a destra. Asse y: pitch del grano.
  _drawGrains(g, tele, track, x0, y0, w, h, grain) {
    const base = trackTele(track, 0);
    const frozen = tele[base + TELE.T_GRAIN_FROZEN] >= 0.5;
    const count = tele[base + TELE.T_GRAIN_COUNT] | 0;
    const top = y0 + 18, bh = h - 30, mid = top + bh / 2;
    const xOf = (delay) => x0 + (1 - delay) * w;

    if (frozen) { g.fillStyle = C.frozen; g.fillRect(x0, top, w, bh); }
    // Banda POSIZIONE … POSIZIONE + SPRAY
    if (grain) {
      const a = Math.min(1, grain.position), b = Math.min(1, grain.position + grain.spray);
      g.fillStyle = C.band;
      g.fillRect(xOf(b), top, Math.max(2, xOf(a) - xOf(b)), bh);
      g.fillStyle = C.loopEdge;
      g.fillRect(xOf(a) - 1, top, 2, bh);
    }
    // Panoramica del materiale nel buffer
    g.fillStyle = C.waveDim;
    const bw = Math.max(1, w / GRAIN_PEAK_BINS);
    for (let b = 0; b < GRAIN_PEAK_BINS; b++) {
      const d = tele[base + TELE.T_GRAIN_BIN_DELAY_0 + b];
      const pk = Math.min(1, tele[base + TELE.T_GRAIN_PEAK_0 + b]);
      const hh = Math.max(1, pk * bh * 0.9);
      g.fillRect(xOf(d) - bw / 2, mid - hh / 2, bw, hh);
    }
    // Linea dello zero di pitch
    g.fillStyle = C.grid;
    g.fillRect(x0, mid, w, 1);
    // Grani
    for (let k = 0; k < MAX_GRAINS; k++) {
      const d = tele[base + TELE.T_GRAIN_DELAY_0 + k];
      if (d < 0) continue;
      const pitch = tele[base + TELE.T_GRAIN_PITCH_0 + k];
      const ph = tele[base + TELE.T_GRAIN_PHASE_0 + k];
      const y = mid - Math.max(-1, Math.min(1, pitch / 24)) * (bh / 2 - 6);
      const r = 1.5 + 4.5 * Math.sin(Math.PI * Math.max(0, Math.min(1, ph)));
      g.fillStyle = C.grain;
      g.globalAlpha = 0.85;
      g.beginPath();
      g.arc(xOf(d), y, r, 0, 2 * Math.PI);
      g.fill();
    }
    g.globalAlpha = 1;
    // Testina ("ora")
    g.fillStyle = frozen ? C.grainRev : C.head;
    g.fillRect(x0 + w - 2, top, 2, bh);

    g.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textBaseline = 'top';
    g.fillStyle = C.text;
    g.fillText(`GRANI ${grain && grain.on ? 'ON' : 'OFF'} · ${count}`, x0 + 6, y0 + 3);
    g.fillStyle = frozen ? C.grainRev : C.dim;
    const right = frozen ? 'FREEZE' : `−${GRAIN_BUFFER_SECONDS}s … ora`;
    g.fillText(right, x0 + w - g.measureText(right).width - 6, y0 + 3);
  }

  _drawWave(g, tele, track, x0, y0, w, h) {
    const f = (k) => tele[trackTele(track, k)];
    const state = f(TELE.T_STATE);
    const mode = f(TELE.T_MODE);
    const recLen = f(TELE.T_REC_LEN);
    const mid = y0 + h / 2;
    const recording = state === TAPE_STATE.RECORDING;

    g.fillStyle = C.grid;
    g.fillRect(x0, Math.round(mid), w, 1);

    if (state === TAPE_STATE.LOADING) {
      const p = f(TELE.T_LOAD_PROGRESS);
      g.fillStyle = C.loop;
      g.fillRect(x0, y0, w * p, h);
      g.fillStyle = C.loopEdge;
      g.fillRect(x0, mid - 2, w * p, 4);
    }

    if (recLen > 1) {
      const sx = (s) => x0 + (s / recLen) * w;
      const start = f(TELE.T_LOOP_START);
      const len = f(TELE.T_LOOP_LEN);
      const showRegion = !recording && len > 0 && mode !== 2;

      if (showRegion) {
        g.fillStyle = C.loop;
        g.fillRect(sx(start), y0, sx(start + len) - sx(start), h);
      }

      // Fetta suonata per ultima
      const slices = this.slices;
      if (mode === 2 && slices && slices.length > 1) {
        const last = f(TELE.T_LAST_SLICE);
        if (last >= 0 && last + 1 < slices.length) {
          g.fillStyle = C.sliceHit;
          g.fillRect(sx(slices[last]), y0, sx(slices[last + 1]) - sx(slices[last]), h);
        }
      }

      // Forma d'onda dalla panoramica a bin (256 campioni per bin).
      const peaks = this.peaks;
      if (peaks) {
        const amp = h * 0.44;
        const bin = 1 << PEAK_BIN_SHIFT;
        for (let px = 0; px < w; px++) {
          const s0 = (px / w) * recLen;
          const a = Math.floor(s0 / bin);
          let b = Math.floor((((px + 1) / w) * recLen) / bin);
          if (b <= a) b = a + 1;
          let m = 0;
          for (let k = a; k < b && k < peaks.length; k++) if (peaks[k] > m) m = peaks[k];
          const s = Math.min(1, Math.sqrt(m)) * amp; // radice: rende visibili i livelli bassi
          const inRegion = !showRegion || (s0 >= start && s0 < start + len);
          g.fillStyle = inRegion ? C.wave : C.waveDim;
          g.fillRect(x0 + px, mid - s, 1, Math.max(1, 2 * s));
        }
      }

      if (mode === 2 && slices && slices.length > 1) {
        g.fillStyle = C.slice;
        g.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        g.textBaseline = 'bottom';
        const n = slices.length - 1;
        for (let k = 0; k < n; k++) {
          const x = sx(slices[k]);
          g.fillRect(Math.round(x), y0, 1, h);
          if (n <= 32 && sx(slices[k + 1]) - x > 16) g.fillText(String(k + 1), x + 3, y0 + h - 4);
        }
      }

      if (showRegion) {
        const xa = sx(start), xb = sx(start + len);
        if (mode === 0) {
          // Crossfade: zone scurite con una rampa (dissolvenza in entrata all'inizio, in uscita
          // alla fine). Larghe almeno 8 px: in scala, 10 ms su un campione lungo sarebbero invisibili.
          const xf = f(TELE.T_XFADE);
          const span = Math.min(xb - xa, Math.max(8, sx(start + xf) - xa));
          g.fillStyle = C.xfade;
          g.fillRect(xa, y0, span, h);
          g.fillRect(xb - span, y0, span, h);
          g.strokeStyle = C.xfadeRamp;
          g.lineWidth = 1.5;
          g.beginPath();
          g.moveTo(xa, y0 + h); g.lineTo(xa + span, y0); // entrata
          g.moveTo(xb - span, y0); g.lineTo(xb, y0 + h); // uscita
          g.stroke();
        }
        // Bordi del loop come parentesi [ ], così non si confondono con la testina.
        g.fillStyle = C.dim;
        g.fillRect(xa - 1, y0, 2, h);
        g.fillRect(xa - 1, y0, 7, 2);
        g.fillRect(xa - 1, y0 + h - 2, 7, 2);
        g.fillRect(xb - 1, y0, 2, h);
        g.fillRect(xb - 6, y0, 7, 2);
        g.fillRect(xb - 6, y0 + h - 2, 7, 2);
      }

      if (mode === 0 && (state === TAPE_STATE.PLAYING || state === TAPE_STATE.OVERDUB)) {
        // Testina: linea piena con un triangolo in alto.
        const x = sx(f(TELE.T_PLAYHEAD));
        g.fillStyle = state === TAPE_STATE.OVERDUB ? C.rec : C.head;
        g.fillRect(x - 1, y0, 2, h);
        g.beginPath();
        g.moveTo(x - 6, y0); g.lineTo(x + 6, y0); g.lineTo(x, y0 + 9);
        g.fill();
      }
      if (recording) {
        g.fillStyle = C.rec;
        g.fillRect(x0 + w - 2, y0, 2, h);
      }
      if (mode !== 0) {
        g.fillStyle = C.voice;
        for (let v = 0; v < NUM_VOICES; v++) {
          const p = f(TELE.T_VOICE_0 + v);
          if (p >= 0) g.fillRect(sx(p) - 1, y0 + h * 0.15, 2, h * 0.7);
        }
      }
    }

    // Etichette
    g.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textBaseline = 'top';
    g.fillStyle = recording || state === TAPE_STATE.OVERDUB ? C.rec : C.text;
    const label = state === TAPE_STATE.LOADING
      ? `CARICAMENTO ${Math.round(f(TELE.T_LOAD_PROGRESS) * 100)}%`
      : STATE_LABEL[state] || '';
    g.fillText(`T${track + 1} · ${MODE_LABEL[mode] || ''} · ${label}`, x0 + 8, y0 + 8);
    if (recLen > 1) {
      const sr = tele[TELE.SAMPLE_RATE] || 48000;
      g.fillStyle = C.text;
      g.textAlign = 'right';
      g.fillText(`${(recLen / sr).toFixed(2)} s`, x0 + w - 8, y0 + 8);
      g.textAlign = 'left';
    } else if (state === TAPE_STATE.EMPTY) {
      g.fillStyle = C.dim;
      g.textAlign = 'center';
      g.fillText('REC per registrare · CARICA per un file', x0 + w / 2, mid + 10);
      g.textAlign = 'left';
    }
    const len = f(TELE.T_LOOP_LEN);
    if (mode === 0 && !recording && recLen > 1 && len > 0 && performance.now() < this.seamUntil) {
      this._drawSeam(g, x0, y0, w, h, recLen, f(TELE.T_LOOP_START), len, f(TELE.T_XFADE), tele[TELE.SAMPLE_RATE] || 48000);
    }
  }

  // Giunzione del loop in scala fissa: a sinistra gli ultimi SEAM_MS prima della fine del loop
  // (dissolvenza in uscita), a destra i primi SEAM_MS dopo l'inizio (dissolvenza in entrata).
  // In scala con tutto il campione un crossfade di 250 ms su un file lungo sarebbe invisibile.
  _drawSeam(g, x0, y0, w, h, recLen, start, len, xf, sr) {
    const SEAM_MS = 300;
    const iw = Math.min(260, Math.round(w * 0.62));
    const ih = Math.round(h * 0.62);
    const ix = Math.round(x0 + (w - iw) / 2);
    const iy = Math.round(y0 + h - ih - 8);
    g.fillStyle = C.bg;
    g.fillRect(ix, iy, iw, ih);
    g.strokeStyle = C.dim;
    g.lineWidth = 1;
    g.strokeRect(ix + 0.5, iy + 0.5, iw - 1, ih - 1);

    const half = iw / 2;
    const cx = ix + half;
    const win = SEAM_MS * 0.001 * sr; // campioni per metà riquadro
    const top = iy + 22, bh = ih - 28, mid = top + bh / 2, amp = bh * 0.46;
    const peaks = this.peaks;
    if (peaks) {
      const bin = 1 << PEAK_BIN_SHIFT;
      const end = start + len;
      const draw = (px, s0, s1) => {
        if (s1 <= 0 || s0 >= recLen) return;
        const a = Math.max(0, Math.floor(s0 / bin));
        let b = Math.floor(s1 / bin);
        if (b <= a) b = a + 1;
        let m = 0;
        for (let k = a; k < b && k < peaks.length; k++) if (peaks[k] > m) m = peaks[k];
        const s = Math.min(1, Math.sqrt(m)) * amp;
        g.fillRect(px, mid - s, 1, Math.max(1, 2 * s));
      };
      g.fillStyle = C.wave;
      for (let p = 0; p < half; p++) {
        const sL = end - win + (p / half) * win; // prima della fine del loop
        draw(ix + p, sL, sL + win / half);
        const sR = start + (p / half) * win; // dopo l'inizio del loop
        draw(cx + p, sR, sR + win / half);
      }
    }
    // Zone e rampe del crossfade
    const xpx = Math.min(half, (xf / win) * half);
    g.fillStyle = C.xfade;
    g.fillRect(cx - xpx, top, xpx, bh);
    g.fillRect(cx, top, xpx, bh);
    g.strokeStyle = C.xfadeRamp;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(cx - xpx, top); g.lineTo(cx, top + bh); // uscita
    g.moveTo(cx, top + bh); g.lineTo(cx + xpx, top); // entrata
    g.stroke();
    g.fillStyle = C.dim;
    g.fillRect(cx - 1, top, 2, bh);

    g.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textBaseline = 'top';
    g.fillStyle = C.text;
    g.fillText(`XFADE ${Math.round(xf / sr * 1000)} ms`, ix + 6, iy + 6);
    g.fillStyle = C.dim;
    g.textAlign = 'right';
    g.fillText('fine ] [ inizio', ix + iw - 6, iy + 6);
    g.textAlign = 'left';
  }

  _drawMeters(g, tele, track, x0, y0, w, h) {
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
    bar(x0, tele[trackTele(track, TELE.T_PEAK_L)]);
    bar(x0 + barW + 2, tele[trackTele(track, TELE.T_PEAK_R)]);
    const mx = x0 + 2 * barW + 2 + pad;
    bar(mx, tele[TELE.MASTER_L]);
    bar(mx + barW + 2, tele[TELE.MASTER_R]);
    const gr = tele[TELE.LIMITER_GAIN];
    if (gr < 0.999) {
      const n = Math.min(1, (-20 * Math.log10(Math.max(1e-4, gr))) / 12);
      g.fillStyle = C.meterHigh;
      g.fillRect(mx, top, 2 * barW + 2, n * bh * 0.25);
    }
  }
}
