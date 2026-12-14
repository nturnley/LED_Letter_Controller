// Custom letter meshes live in IndexedDB: they are too large for localStorage autosave.
const DB = 'led-letter-studio';
const STORE = 'meshes';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const req = fn(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const cache = new Map<string, ArrayBuffer>();

export async function putMesh(key: string, bytes: ArrayBuffer): Promise<void> {
  cache.set(key, bytes);
  await tx('readwrite', (s) => s.put(bytes, key));
}

export async function getMesh(key: string): Promise<ArrayBuffer | undefined> {
  if (cache.has(key)) return cache.get(key);
  const bytes = await tx<ArrayBuffer | undefined>('readonly', (s) => s.get(key) as IDBRequest<ArrayBuffer | undefined>);
  if (bytes) cache.set(key, bytes);
  return bytes;
}

export function toBase64(bytes: ArrayBuffer): string {
  const u8 = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64: string): ArrayBuffer {
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8.buffer;
}
