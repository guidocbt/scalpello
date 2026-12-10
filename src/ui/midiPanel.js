// Pannello MIDI: dispositivi, instradamento delle note, clock, elenco delle associazioni CC.
import { PARAMS } from '../params.js';
import { NOTE_ROUTING } from '../midi/midi.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function paramLabel(p) {
  return p.track >= 0 ? `T${p.track + 1} ${p.name}` : p.name;
}

export class MidiPanel {
  constructor(midi, { onLearn, onClose }) {
    this.midi = midi;
    this.onLearn = onLearn;
    this.onClose = onClose;
    this.el = document.createElement('div');
    this.el.className = 'overlay midi-panel hidden';
    this.el.innerHTML = `
      <div class="sheet" role="dialog" aria-label="MIDI">
        <div class="sheet-head"><b>MIDI</b><button class="m-close" aria-label="Chiudi">CHIUDI</button></div>
        <p class="m-status"></p>
        <button class="m-enable">ATTIVA MIDI</button>
        <div class="m-body">
          <label class="m-field">INGRESSO <select class="m-in"></select></label>
          <div class="m-field">NOTE
            <div class="seg m-notes">
              <button data-v="${NOTE_ROUTING.SELECTED}" title="Tutte le note vanno alla traccia selezionata">TRACCIA SELEZ.</button>
              <button data-v="${NOTE_ROUTING.CHANNELS}" title="Canali 1–4 → tracce 1–4, gli altri alla traccia selezionata">CANALI 1–4</button>
            </div>
          </div>
          <div class="m-field">CLOCK
            <div class="seg m-clock">
              <button data-v="0" title="Tempo dal BPM interno">INTERNO</button>
              <button data-v="1" title="Segue il clock MIDI dell'ingresso">ESTERNO</button>
            </div>
            <span class="m-clock-state"></span>
          </div>
          <label class="m-field">USCITA CLOCK <select class="m-out"></select></label>
          <div class="m-field"><button class="m-clockout toggle">CLOCK OUT</button>
            <button class="m-restart" title="Stop e nuovo Start alla prossima battuta">RIAVVIA</button></div>
          <div class="m-field learn-field"><button class="m-learn">LEARN</button>
            <span class="m-hint">Tocca LEARN, poi un encoder o un pulsante, poi muovi un controllo MIDI.</span></div>
          <div class="m-maphead">ASSOCIAZIONI <button class="m-clear">CANCELLA TUTTE</button></div>
          <ul class="m-map"></ul>
        </div>
      </div>`;
    const $ = (s) => this.el.querySelector(s);
    this.$status = $('.m-status');
    this.$enable = $('.m-enable');
    this.$body = $('.m-body');
    this.$in = $('.m-in');
    this.$out = $('.m-out');
    this.$notes = $('.m-notes');
    this.$clock = $('.m-clock');
    this.$clockState = $('.m-clock-state');
    this.$clockOut = $('.m-clockout');
    this.$restart = $('.m-restart');
    this.$map = $('.m-map');
    this.$clear = $('.m-clear');

    $('.m-close').addEventListener('click', () => this.hide());
    this.el.addEventListener('click', (e) => { if (e.target === this.el) this.hide(); });
    this.$enable.addEventListener('click', () => this.midi.enable());
    this.$in.addEventListener('change', () => this.midi.set('input', this.$in.value));
    this.$out.addEventListener('change', () => this.midi.set('output', this.$out.value));
    this.$notes.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) this.midi.set('notes', b.dataset.v);
    });
    this.$clock.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) this.midi.set('clockExt', b.dataset.v === '1');
    });
    this.$clockOut.addEventListener('click', () => this.midi.set('clockOut', !this.midi.settings.clockOut));
    this.$restart.addEventListener('click', () => this.midi.restartClockOut());
    $('.m-learn').addEventListener('click', () => { this.hide(); this.onLearn(); });
    this.$clear.addEventListener('click', () => this.midi.clearMap());
    this.$map.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-i]');
      if (b) this.midi.forget(Number(b.dataset.i));
    });
  }

  get visible() {
    return !this.el.classList.contains('hidden');
  }

  show() {
    this.el.classList.remove('hidden');
    this.refresh();
  }

  hide() {
    this.el.classList.add('hidden');
    if (this.onClose) this.onClose();
  }

  refresh() {
    const m = this.midi;
    const s = m.settings;
    if (!m.supported) {
      this.$status.textContent = 'Questo browser non supporta Web MIDI (Safari su Mac, iPhone e iPad). Usa Chrome, Edge o Firefox su computer, o Chrome su Android. Tastiera, pad ed encoder funzionano comunque.';
    } else if (!m.ready) {
      this.$status.textContent = m.error ? `Accesso MIDI negato: ${m.error}` : 'Il browser chiederà il permesso di usare i dispositivi MIDI.';
    } else {
      const n = m.inputs().length;
      this.$status.textContent = n ? (n === 1 ? '1 ingresso MIDI collegato.' : `${n} ingressi MIDI collegati.`) : 'Nessun dispositivo MIDI collegato.';
    }
    this.$enable.classList.toggle('hidden', !m.supported || m.ready);
    this.$body.classList.toggle('hidden', !m.ready);
    if (!m.ready) return;

    const ins = m.inputs();
    this.$in.innerHTML = `<option value="all">Tutti</option>${ins.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}`;
    if (s.input !== 'all' && !ins.some((p) => p.id === s.input)) {
      this.$in.insertAdjacentHTML('beforeend', `<option value="${esc(s.input)}">(scollegato)</option>`);
    }
    this.$in.value = s.input;
    const outs = m.outputs();
    this.$out.innerHTML = `<option value="">Nessuna</option>${outs.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}`;
    if (s.output && !outs.some((p) => p.id === s.output)) {
      this.$out.insertAdjacentHTML('beforeend', `<option value="${esc(s.output)}">(scollegata)</option>`);
    }
    this.$out.value = s.output;
    for (const b of this.$notes.children) b.classList.toggle('on', b.dataset.v === s.notes);
    for (const b of this.$clock.children) b.classList.toggle('on', (b.dataset.v === '1') === s.clockExt);
    this.$clockOut.classList.toggle('on', s.clockOut);
    this.$clockOut.disabled = !s.output;
    this.$restart.disabled = !s.output || !s.clockOut || s.clockExt;
    this.refreshClockState();

    const list = m.map.entries();
    this.$map.innerHTML = list.length
      ? list.map((e) => `<li><span>CH ${e.ch + 1} · CC ${e.cc}</span><span>${esc(paramLabel(PARAMS[e.index]))}</span><button data-i="${e.index}" aria-label="Rimuovi">✕</button></li>`).join('')
      : '<li class="empty">Nessuna associazione.</li>';
    this.$clear.disabled = list.length === 0;
  }

  refreshClockState() {
    const m = this.midi;
    this.$clockState.textContent = m.clockExternal ? (m.clockAlive ? 'clock ricevuto' : 'in attesa di clock…') : '';
  }
}
