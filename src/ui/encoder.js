// Encoder virtuale: drag verticale, Shift o due dita = regolazione fine, doppio tap = default,
// tap su un interruttore = commuta, frecce da tastiera quando ha il fuoco.
// Un arco esterno (colore della modulazione) mostra il valore modulato attorno alla base.
import { toNormalized, fromNormalized } from '../params.js';
import { formatValue } from './format.js';

const SWEEP = 270; // gradi
const START = -135;
const PX_FULL = 220; // pixel per tutta la corsa
const FINE = 0.1;
const DOUBLE_TAP_MS = 300;
const TAP_SLOP_PX = 4;

function polar(cx, cy, r, deg) {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

function arc(cx, cy, r, from, to) {
  if (Math.abs(to - from) < 0.01) return '';
  const a = Math.min(from, to), b = Math.max(from, to);
  const [x1, y1] = polar(cx, cy, r, a);
  const [x2, y2] = polar(cx, cy, r, b);
  const large = b - a > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export class Encoder {
  constructor(store, onPress = null) {
    this.store = store;
    this.onPress = onPress; // (param) → true per intercettare il tocco (assegnazione MOD)
    this.param = null;
    this.modOffset = 0;
    this.el = document.createElement('div');
    this.el.className = 'enc';
    this.el.tabIndex = 0;
    this.el.innerHTML = `
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <path class="enc-track" d="${arc(50, 50, 40, START, START + SWEEP)}"/>
        <path class="enc-mod"/>
        <path class="enc-arc"/>
        <line class="enc-ptr" x1="50" y1="50" x2="50" y2="18"/>
      </svg>
      <span class="enc-cc"></span>
      <div class="enc-name"></div>
      <div class="enc-value"><span class="enc-num"></span><span class="enc-unit"></span></div>`;
    this.$arc = this.el.querySelector('.enc-arc');
    this.$mod = this.el.querySelector('.enc-mod');
    this.$ptr = this.el.querySelector('.enc-ptr');
    this.$cc = this.el.querySelector('.enc-cc');
    this.$name = this.el.querySelector('.enc-name');
    this.$num = this.el.querySelector('.enc-num');
    this.$unit = this.el.querySelector('.enc-unit');

    this.pointers = new Map();
    this.dragId = null;
    this.lastTap = 0;
    this._bindEvents();
  }

  bind(param, label) {
    this.param = param;
    this.el.classList.toggle('empty', !param);
    this.el.classList.toggle('switch', !!param && param.unit === 'switch');
    this.el.setAttribute('aria-label', param ? param.name : 'vuoto');
    this.$name.textContent = param ? (label || param.short) : '';
    this.el.title = param ? param.name : '';
    this.refresh();
  }

  refresh() {
    const p = this.param;
    if (!p) {
      this.$arc.setAttribute('d', '');
      this.$ptr.style.display = 'none';
      this.$num.textContent = '';
      this.$unit.textContent = '';
      return;
    }
    const v = this.store.get(p.index);
    const n = toNormalized(p, v);
    const deg = START + n * SWEEP;
    const from = p.bipolar ? START + SWEEP / 2 : START;
    this.$arc.setAttribute('d', arc(50, 50, 40, from, deg));
    this.$ptr.style.display = '';
    this.$ptr.setAttribute('transform', `rotate(${deg} 50 50)`);
    const f = formatValue(p, v);
    this.$num.textContent = f.text;
    this.$unit.textContent = f.unit;
    this.el.classList.toggle('on', p.unit === 'switch' && v >= 0.5);
    this._drawMod(n);
  }

  /** Etichetta del CC MIDI associato ('' = nessuno). */
  setCc(text) {
    if (this.$cc.textContent !== text) this.$cc.textContent = text;
  }

  /** Scostamento normalizzato dovuto alla modulazione (0 = nessuna). */
  setMod(offset) {
    if (offset === this.modOffset) return;
    this.modOffset = offset;
    if (this.param) this._drawMod(toNormalized(this.param, this.store.get(this.param.index)));
  }

  _drawMod(n) {
    const off = this.modOffset;
    if (!off || !this.param) { this.$mod.setAttribute('d', ''); this.el.classList.remove('modulated'); return; }
    const m = Math.min(1, Math.max(0, n + off));
    // Almeno 2° di arco, così una modulazione attiva resta visibile anche a valore fermo.
    let a = START + n * SWEEP, b = START + m * SWEEP;
    if (Math.abs(b - a) < 2) b = a + (off >= 0 ? 2 : -2);
    this.$mod.setAttribute('d', arc(50, 50, 47, a, b));
    this.el.classList.add('modulated');
  }

  _setNorm(n) {
    const p = this.param;
    this.store.set(p.index, fromNormalized(p, n));
  }

  _bindEvents() {
    const el = this.el;
    el.addEventListener('pointerdown', (e) => {
      if (!this.param) return;
      e.preventDefault();
      if (this.onPress && this.onPress(this.param)) return;
      el.focus({ preventScroll: true });
      el.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { y: e.clientY, y0: e.clientY, t0: performance.now(), moved: false });
      if (this.dragId === null) {
        this.dragId = e.pointerId;
        this.dragNorm = toNormalized(this.param, this.store.get(this.param.index));
      }
      el.classList.add('active');
    });

    el.addEventListener('pointermove', (e) => {
      const ptr = this.pointers.get(e.pointerId);
      if (!ptr || e.pointerId !== this.dragId || !this.param) return;
      const dy = ptr.y - e.clientY;
      ptr.y = e.clientY;
      if (Math.abs(e.clientY - ptr.y0) > TAP_SLOP_PX) ptr.moved = true;
      const fine = e.shiftKey || this.pointers.size >= 2;
      this.dragNorm = Math.min(1, Math.max(0, this.dragNorm + (dy / PX_FULL) * (fine ? FINE : 1)));
      this._setNorm(this.dragNorm);
    });

    const end = (e) => {
      const ptr = this.pointers.get(e.pointerId);
      if (!ptr) return;
      this.pointers.delete(e.pointerId);
      if (e.pointerId === this.dragId) {
        this.dragId = null;
        // Se resta un dito, diventa lui il riferimento (passaggio fine → normale senza salti).
        const next = this.pointers.keys().next();
        if (!next.done) this.dragId = next.value;
        const isTap = !ptr.moved && performance.now() - ptr.t0 < 300 && e.type === 'pointerup';
        if (isTap) this._onTap();
      }
      if (this.pointers.size === 0) el.classList.remove('active');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);

    el.addEventListener('keydown', (e) => {
      if (!this.param) return;
      const step = e.shiftKey ? 0.002 : 0.02;
      let n = toNormalized(this.param, this.store.get(this.param.index));
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') n += step;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') n -= step;
      else if (e.key === 'Backspace' || e.key === 'Delete') {
        this.store.set(this.param.index, this.param.def);
        e.preventDefault();
        return;
      } else return;
      e.preventDefault();
      e.stopPropagation();
      if (this.param.step) {
        const p = this.param;
        const v = this.store.get(p.index) + (n > toNormalized(p, this.store.get(p.index)) ? p.step : -p.step);
        this.store.set(p.index, v);
      } else {
        this._setNorm(n);
      }
    });
  }

  _onTap() {
    const now = performance.now();
    const p = this.param;
    if (now - this.lastTap < DOUBLE_TAP_MS) {
      this.lastTap = 0;
      this.store.set(p.index, p.def);
      return;
    }
    this.lastTap = now;
    if (p.unit === 'switch') {
      this.store.set(p.index, this.store.get(p.index) >= 0.5 ? 0 : 1);
    }
  }
}
