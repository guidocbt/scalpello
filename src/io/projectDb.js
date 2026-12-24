// Progetti in IndexedDB. Due archivi: "meta" per l'elenco (leggero) e "data" con parametri
// e audio (Float32Array, senza perdite). La chiave è il nome del progetto.

const DB_NAME = 'scalpello';
const DB_VERSION = 1;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('meta', { keyPath: 'name' });
      req.result.createObjectStore('data', { keyPath: 'name' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(['meta', 'data'], mode);
      const req = fn(tx.objectStore('meta'), tx.objectStore('data'));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('spazio insufficiente'));
    });
  } finally {
    db.close();
  }
}

export async function listProjects() {
  const list = await run('readonly', (meta) => meta.getAll());
  return list.sort((a, b) => b.savedAt - a.savedAt);
}

export function saveProject(project) {
  const bytes = project.tracks.reduce((s, a) => s + (a ? a.L.byteLength + a.R.byteLength : 0), 0);
  return run('readwrite', (meta, data) => {
    meta.put({ name: project.name, savedAt: project.savedAt, bytes });
    data.put(project);
  });
}

export function getProject(name) {
  return run('readonly', (meta, data) => data.get(name));
}

export function deleteProject(name) {
  return run('readwrite', (meta, data) => {
    meta.delete(name);
    data.delete(name);
  });
}
