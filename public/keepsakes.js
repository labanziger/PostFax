// Thumbnails of the slips you sent, kept only in this browser (IndexedDB). The server
// deletes a print file once it is printed; this is what the "Verzonden" page shows.
const DB = 'postfax', STORE = 'thumbs', KEEP = 80;
let opening = null;

function open() {
  if (!('indexedDB' in window)) return Promise.reject(new Error('no indexedDB'));
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opening = null; reject(request.error); };
  });
  return opening;
}
const done = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error); });

// The top of the slip, scaled down: enough to recognise it, small enough to keep many.
export function thumbnail(canvas, width = 168, maxRows = 720) {
  const rows = Math.min(canvas.height, maxRows), out = document.createElement('canvas');
  out.width = width; out.height = Math.max(1, Math.round(rows * width / canvas.width));
  const g = out.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, 0, 0, canvas.width, rows, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.82);
}

export async function keep(id, dataUrl) {
  try {
    const db = await open(), tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE);
    store.put({url: dataUrl, at: Date.now()}, id);
    const keys = await new Promise(resolve => { const r = store.getAllKeys(); r.onsuccess = () => resolve(r.result); r.onerror = () => resolve([]); });
    if (keys.length > KEEP) {
      const all = await new Promise(resolve => { const r = store.getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => resolve([]); });
      const order = keys.map((key, i) => [key, all[i]?.at || 0]).sort((a, b) => a[1] - b[1]);
      for (const [key] of order.slice(0, keys.length - KEEP)) store.delete(key);
    }
    await done(tx);
  } catch { /* private mode or storage full: thumbnails are a nicety */ }
}

export async function all() {
  try {
    const db = await open(), tx = db.transaction(STORE, 'readonly'), store = tx.objectStore(STORE);
    const [keys, values] = await Promise.all([
      new Promise(resolve => { const r = store.getAllKeys(); r.onsuccess = () => resolve(r.result); r.onerror = () => resolve([]); }),
      new Promise(resolve => { const r = store.getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => resolve([]); }),
    ]);
    return new Map(keys.map((key, i) => [key, values[i]?.url]));
  } catch { return new Map(); }
}
