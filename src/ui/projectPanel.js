// Pannello FILE: progetti salvati nel browser, esportazione/importazione .zip e
// registrazione WAV del master.
import { MAX_MASTER_SECONDS } from '../audio.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CONFIRM_MS = 3000;

export const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const sizeText = (b) => (b ? `${(b / 1048576).toFixed(1)} MB` : 'senza audio');
const fileSafe = (s) => s.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-') || 'scalpello';
const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};

export class ProjectPanel {
  constructor(projects, { ensureAudio, toast }) {
    this.projects = projects;
    this.audio = projects.audio;
    this.ensureAudio = ensureAudio;
    this.toast = toast;
    this.busy = false;
    this.file = null; // file pronto da salvare sul dispositivo
    this.el = document.createElement('div');
    this.el.className = 'overlay project-panel hidden';
    this.el.innerHTML = `
      <div class="sheet" role="dialog" aria-label="File">
        <div class="sheet-head"><b>FILE</b><button class="p-close" aria-label="Chiudi">CHIUDI</button></div>
        <p class="p-status" role="status"></p>
        <button class="p-download hidden"></button>
        <div class="m-field">PROGETTO
          <input class="p-name" type="text" maxlength="40" placeholder="nome del progetto" autocomplete="off" />
          <button class="p-save">SALVA</button></div>
        <div class="m-field">
          <button class="p-new">NUOVO</button>
          <button class="p-export">ESPORTA .ZIP</button>
          <button class="p-import">IMPORTA .ZIP</button></div>
        <div class="m-field">MASTER <button class="p-rec">REGISTRA WAV</button><span class="p-time"></span></div>
        <div class="m-maphead">SALVATI IN QUESTO BROWSER</div>
        <ul class="m-map p-list"></ul>
        <p class="m-hint">Il browser può cancellare questi dati (Safari dopo 7 giorni senza visite, se l'app non è nella schermata Home). Per una copia sicura usa ESPORTA .ZIP.</p>
        <input class="p-file" type="file" accept=".zip,application/zip" hidden />
      </div>`;
    const $ = (s) => this.el.querySelector(s);
    this.$status = $('.p-status');
    this.$download = $('.p-download');
    this.$name = $('.p-name');
    this.$save = $('.p-save');
    this.$rec = $('.p-rec');
    this.$time = $('.p-time');
    this.$list = $('.p-list');
    this.$file = $('.p-file');

    $('.p-close').addEventListener('click', () => this.hide());
    this.el.addEventListener('click', (e) => { if (e.target === this.el) this.hide(); });
    this.$save.addEventListener('click', () => this.save());
    this.$name.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.save(); });
    $('.p-new').addEventListener('click', (e) => this.confirm(e.currentTarget, () => this.run('Nuovo progetto…', async () => {
      await this.needAudio();
      await this.projects.reset();
      this.$name.value = '';
      return 'Progetto vuoto.';
    })));
    $('.p-export').addEventListener('click', () => this.run('Preparo lo zip…', async () => {
      await this.needAudio();
      const name = this.$name.value.trim() || `progetto-${stamp()}`;
      this.offer(await this.projects.exportZip(name), `${fileSafe(name)}.scalpello.zip`);
      return 'Zip pronto: salvalo con il pulsante qui sotto.';
    }));
    $('.p-import').addEventListener('click', () => this.$file.click());
    this.$file.addEventListener('change', () => {
      const f = this.$file.files && this.$file.files[0];
      this.$file.value = '';
      if (!f) return;
      this.run(`Importo ${f.name}…`, async () => {
        await this.needAudio();
        await this.projects.importZip(f);
        this.$name.value = this.projects.name;
        return 'Progetto importato. Premi SALVA per tenerlo in questo browser.';
      });
    });
    this.$rec.addEventListener('click', () => this.toggleRec());
    this.$download.addEventListener('click', () => this.download());
    this.$list.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-name]');
      if (!b) return;
      const name = b.dataset.name;
      if (b.dataset.op === 'open') {
        this.confirm(b, () => this.run(`Apro ${name}…`, async () => {
          await this.needAudio();
          await this.projects.open(name);
          this.$name.value = name;
          return `Aperto "${name}". Le tracce sono ferme: premi PLAY.`;
        }));
      } else {
        this.confirm(b, () => this.run('Cancello…', async () => {
          await this.projects.remove(name);
          return `Cancellato "${name}".`;
        }));
      }
    });

    this.audio.onMasterEnd = ({ blob, seconds }) => {
      this.offer(blob, `scalpello-master-${stamp()}.wav`);
      this.$status.textContent = `Registrazione chiusa (${clockText(seconds)}): salva il WAV con il pulsante qui sotto.`;
      this.refreshRec();
      if (!this.visible) this.show();
    };
  }

  get visible() {
    return !this.el.classList.contains('hidden');
  }

  show() {
    this.el.classList.remove('hidden');
    if (!this.$name.value) this.$name.value = this.projects.name;
    this.refreshRec();
    this.refreshList();
  }

  hide() {
    this.el.classList.add('hidden');
  }

  async needAudio() {
    if (!(await this.ensureAudio())) throw new Error('audio non avviato');
  }

  /** Il primo tocco chiede conferma, il secondo (entro 3 s) esegue. */
  confirm(button, action) {
    if (button.dataset.sure) {
      clearTimeout(button.confirmTimer);
      this.unconfirm(button);
      action();
      return;
    }
    button.dataset.sure = '1';
    button.dataset.text = button.textContent;
    button.textContent = 'SICURO?';
    button.confirmTimer = setTimeout(() => this.unconfirm(button), CONFIRM_MS);
  }

  unconfirm(button) {
    button.textContent = button.dataset.text;
    delete button.dataset.sure;
  }

  async run(pending, task) {
    if (this.busy) return;
    this.busy = true;
    this.el.classList.add('busy');
    this.$status.textContent = pending;
    try {
      this.$status.textContent = await task();
    } catch (err) {
      console.error(err);
      const why = err && err.name === 'QuotaExceededError' ? 'spazio del browser esaurito' : (err && err.message) || String(err);
      this.$status.textContent = `Non riuscito: ${why}`;
    } finally {
      this.busy = false;
      this.el.classList.remove('busy');
      this.refreshList();
    }
  }

  save() {
    const name = this.$name.value.trim();
    if (!name) { this.$status.textContent = 'Scrivi un nome per il progetto.'; this.$name.focus(); return; }
    const write = () => this.run('Salvo…', async () => {
      await this.needAudio();
      await this.projects.save(name);
      return `Salvato "${name}".`;
    });
    // Sovrascrivere un progetto diverso da quello aperto chiede conferma.
    const exists = this.saved && this.saved.some((p) => p.name === name);
    if (exists && name !== this.projects.name) this.confirm(this.$save, write);
    else write();
  }

  async toggleRec() {
    if (this.audio.masterRecording) {
      this.audio.stopMasterRec();
    } else {
      if (!(await this.ensureAudio()) || !this.audio.startMasterRec()) return;
      this.$status.textContent = '';
      this.toast(`Registro il master (massimo ${MAX_MASTER_SECONDS / 60} minuti) · si ferma da FILE`);
      this.hide();
    }
    this.refreshRec();
  }

  refreshRec() {
    const on = this.audio.masterRecording;
    this.$rec.textContent = on ? 'STOP REGISTRAZIONE' : 'REGISTRA WAV';
    this.$rec.classList.toggle('recording', on);
    this.$time.textContent = on ? clockText(this.audio.masterSeconds) : '24 bit, stereo';
  }

  async refreshList() {
    try {
      this.saved = await this.projects.list();
    } catch (err) {
      console.error(err);
      this.$list.innerHTML = '<li class="empty">Il browser non permette di salvare (navigazione privata?). ESPORTA .ZIP funziona lo stesso.</li>';
      return;
    }
    this.$list.innerHTML = this.saved.length
      ? this.saved.map((p) => `<li><span><b>${esc(p.name)}</b><br><small>${new Date(p.savedAt).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })} · ${sizeText(p.bytes)}</small></span>
          <button data-op="open" data-name="${esc(p.name)}">APRI</button><button data-op="del" data-name="${esc(p.name)}" aria-label="Cancella">✕</button></li>`).join('')
      : '<li class="empty">Nessun progetto salvato.</li>';
  }

  offer(blob, filename) {
    this.file = new File([blob], filename, { type: blob.type });
    this.$download.textContent = `⬇ SALVA ${filename} (${sizeText(blob.size)})`;
    this.$download.classList.remove('hidden');
  }

  // Sul telefono il foglio di condivisione è il modo affidabile per arrivare a "Salva su File";
  // altrove un normale download.
  async download() {
    const file = this.file;
    if (!file) return;
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
}
