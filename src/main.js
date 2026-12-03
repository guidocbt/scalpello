import { ParamStore } from './ui/paramStore.js';
import { AudioBridge } from './audio.js';
import { App } from './ui/app.js';
import { paramIndex } from './params.js';

const store = new ParamStore();
const audio = new AudioBridge(store);
const app = new App(document.getElementById('app'), store, audio);

// Esposto solo per debug e test automatici dal browser.
window.__scalpello = { store, audio, app, paramIndex };
