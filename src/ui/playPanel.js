// Pannello di esecuzione: tastiera cromatica (Poly) o pad delle fette (Slice).
// Multi-touch; trascinando il dito si passa da un tasto all'altro (glissando).
import { ROOT_NOTE, SLICE_BASE_NOTE } from '../dsp/sampler.js';

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const BLACK = new Set([1, 3, 6, 8, 10]);
const PADS = 16;
const VELOCITY = 110;

export function noteName(n) {
  return `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
}

export class PlayPanel {
  constructor(onNote) {
    this.onNote = onNote; // (note, vel, on)
    this.mode = 0;
    this.octave = 0; // spostamento in ottave rispetto a C4 (nota 60 = altezza originale)
    this.bank = 0;
    this.numSlices = 0;
    this.lastSlice = -1;
    this.held = new Map(); // pointerId → nota
    this.el = document.createElement('section');
    this.el.className = 'play';
    this.el.addEventListener('pointerdown', (e) => this._down(e));
    this.el.addEventListener('pointermove', (e) => this._move(e));
    const up = (e) => this._up(e);
    this.el.addEventListener('pointerup', up);
    this.el.addEventListener('pointercancel', up);
    this.el.addEventListener('lostpointercapture', up);
    this.el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** Nota della base corrente: tastiera → C dell'ottava, pad → prima fetta del banco. */
  baseNote() {
    return this.mode === 1 ? ROOT_NOTE + this.octave * 12 : SLICE_BASE_NOTE + this.bank * PADS;
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.releaseAll();
    this.mode = mode;
    this.render();
  }

  setSlices(numSlices, lastSlice) {
    const changed = numSlices !== this.numSlices;
    this.numSlices = numSlices;
    if (changed) {
      const banks = Math.max(1, Math.ceil(numSlices / PADS));
      if (this.bank >= banks) this.bank = banks - 1;
      if (this.mode === 2) this.render();
    }
    if (lastSlice !== this.lastSlice) {
      this.lastSlice = lastSlice;
      if (this.mode === 2) {
        for (const p of this.el.querySelectorAll('.pad')) {
          p.classList.toggle('last', Number(p.dataset.note) - SLICE_BASE_NOTE === lastSlice);
        }
      }
    }
  }

  shiftOctave(d) {
    this.octave = Math.max(-4, Math.min(4, this.octave + d));
    this.render();
  }

  shiftBank(d) {
    const banks = Math.max(1, Math.ceil(this.numSlices / PADS));
    this.bank = Math.max(0, Math.min(banks - 1, this.bank + d));
    this.render();
  }

  render() {
    this.el.hidden = this.mode === 0;
    if (this.mode === 1) this._renderKeys();
    else if (this.mode === 2) this._renderPads();
    else this.el.innerHTML = '';
  }

  _renderKeys() {
    const base = this.baseNote();
    let white = '';
    let black = '';
    let wi = 0;
    for (let k = 0; k <= 12; k++) {
      const n = base + k;
      if (BLACK.has(k % 12)) {
        black += `<button class="key black" data-note="${n}" style="left:calc(${wi} * var(--kw) - var(--bw) / 2)"></button>`;
      } else {
        white += `<button class="key white" data-note="${n}">${k === 0 || k === 12 ? noteName(n) : ''}</button>`;
        wi++;
      }
    }
    this.el.innerHTML = `
      <div class="play-bar">
        <button class="pp-shift" data-d="-1" aria-label="Ottava giù">−</button>
        <span class="pp-label">OTTAVA ${this.octave > 0 ? '+' : ''}${this.octave} · ${noteName(base)}</span>
        <button class="pp-shift" data-d="1" aria-label="Ottava su">+</button>
      </div>
      <div class="keys" style="--white:${wi}">${white}${black}</div>`;
    this._bindShift((d) => this.shiftOctave(d));
  }

  _renderPads() {
    const base = this.baseNote();
    const banks = Math.max(1, Math.ceil(this.numSlices / PADS));
    let pads = '';
    // Righe dal basso verso l'alto, come sui controller a pad.
    for (let row = 3; row >= 0; row--) {
      for (let col = 0; col < 4; col++) {
        const i = row * 4 + col;
        const slice = this.bank * PADS + i;
        const n = base + i;
        const off = slice >= this.numSlices;
        pads += `<button class="pad${off ? ' off' : ''}${slice === this.lastSlice ? ' last' : ''}" data-note="${n}"${off ? ' disabled' : ''}>${slice + 1}</button>`;
      }
    }
    this.el.innerHTML = `
      <div class="play-bar">
        <button class="pp-shift" data-d="-1" aria-label="Banco precedente">−</button>
        <span class="pp-label">BANCO ${this.bank + 1}/${banks} · ${this.numSlices} FETTE</span>
        <button class="pp-shift" data-d="1" aria-label="Banco successivo">+</button>
      </div>
      <div class="pads">${pads}</div>`;
    this._bindShift((d) => this.shiftBank(d));
  }

  _bindShift(fn) {
    for (const b of this.el.querySelectorAll('.pp-shift')) {
      b.addEventListener('click', () => fn(Number(b.dataset.d)));
    }
  }

  _target(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const b = el && el.closest('[data-note]');
    return b && !b.disabled && this.el.contains(b) ? b : null;
  }

  _press(pointerId, b) {
    const note = Number(b.dataset.note);
    this.held.set(pointerId, note);
    b.classList.add('down');
    this.onNote(note, VELOCITY, true);
  }

  _releasePointer(pointerId) {
    const note = this.held.get(pointerId);
    if (note === undefined) return;
    this.held.delete(pointerId);
    this.onNote(note, 0, false);
    // Spegne l'evidenziazione solo se nessun altro dito tiene la stessa nota.
    if (![...this.held.values()].includes(note)) {
      const b = this.el.querySelector(`[data-note="${note}"]`);
      if (b) b.classList.remove('down');
    }
  }

  _down(e) {
    const b = this._target(e);
    if (!b) return;
    e.preventDefault();
    // Cattura sul pannello (non sul tasto) per ricevere move/up anche fuori dal tasto.
    this.el.setPointerCapture(e.pointerId);
    this._press(e.pointerId, b);
  }

  _move(e) {
    if (!this.held.has(e.pointerId)) return;
    const b = this._target(e);
    const note = b ? Number(b.dataset.note) : null;
    if (note === this.held.get(e.pointerId)) return;
    this._releasePointer(e.pointerId);
    if (b) this._press(e.pointerId, b);
    else this.held.set(e.pointerId, undefined);
  }

  _up(e) {
    if (!this.held.has(e.pointerId)) return;
    this._releasePointer(e.pointerId);
    this.held.delete(e.pointerId);
  }

  releaseAll() {
    for (const id of [...this.held.keys()]) this._releasePointer(id);
    this.held.clear();
  }

  /** Evidenzia un tasto suonato dalla tastiera del computer. */
  flash(note, on) {
    const b = this.el.querySelector(`[data-note="${note}"]`);
    if (b) b.classList.toggle('down', on);
  }
}
