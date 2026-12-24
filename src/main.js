import { ParamStore } from './ui/paramStore.js';
import { AudioBridge } from './audio.js';
import { App } from './ui/app.js';
import { MidiManager } from './midi/midi.js';
import { paramIndex } from './params.js';

const store = new ParamStore();
const audio = new AudioBridge(store);
const midi = new MidiManager(store, audio);
const app = new App(document.getElementById('app'), store, audio, midi);

// Funzionamento offline e installazione: solo nella build servita via http(s).
if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service worker:', err));
  });
}

// Esposto solo per debug e test automatici dal browser.
window.__scalpello = { store, audio, app, midi, paramIndex };
