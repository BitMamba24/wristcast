// The browser store behind developer mode: one IndexedDB object store used as a key-value
// map. If IndexedDB is missing or refuses to open (private windows, blocked storage), an
// in-memory map stands in and the overrides simply last until the page closes.

import { MemoryKV, type KV } from './overrides';

const DB = 'wristcast-dev';
const STORE = 'kv';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

class IdbKV implements KV {
  constructor(private db: IDBDatabase) {}
  private run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
    });
  }
  get(key: string) {
    return this.run<unknown>('readonly', (s) => s.get(key));
  }
  async set(key: string, value: unknown) {
    await this.run('readwrite', (s) => s.put(value, key));
  }
  async delete(key: string) {
    await this.run('readwrite', (s) => s.delete(key));
  }
  async keys() {
    return (await this.run('readonly', (s) => s.getAllKeys())).map(String);
  }
}

/** The best store this browser allows, and whether it outlives the page. */
export async function openStore(): Promise<{ store: KV; persistent: boolean }> {
  try {
    if (typeof indexedDB === 'undefined') throw new Error('no IndexedDB');
    return { store: new IdbKV(await open()), persistent: true };
  } catch {
    return { store: new MemoryKV(), persistent: false };
  }
}
