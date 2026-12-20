// One IndexedDB database with two out-of-line-key stores: 'kv' (snapshots) and 'dicts' (word lists).

const DB_NAME = 'scrabble-pwa';
const DB_VERSION = 4;
const STORES = ['kv', 'dicts'] as const;

export type StoreName = (typeof STORES)[number];

/** Key in 'kv' under which the upgrade parks the previous app's 'last-session' record for persist.ts to migrate. */
export const LEGACY_SESSION_KEY = 'legacy:last-session';

let opening: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => upgrade(req.result, req.transaction!);
    req.onsuccess = () => {
      const db = req.result;
      const forget = () => {
        db.close();
        opening = null;
      };
      db.onversionchange = forget;
      db.onclose = forget;
      resolve(db);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
    // Another tab still has an older version open. Not fatal: the open completes once that tab closes its connection.
    req.onblocked = () => console.warn('[db] upgrade waits for other tabs to close');
  });
  return opening;
}

function upgrade(db: IDBDatabase, tx: IDBTransaction): void {
  for (const name of STORES) {
    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
  }
  const dropLegacyStores = () => {
    for (const name of Array.from(db.objectStoreNames)) {
      if (!(STORES as readonly string[]).includes(name)) db.deleteObjectStore(name);
    }
  };
  if (!db.objectStoreNames.contains('snapshots')) {
    dropLegacyStores();
    return;
  }
  // Version 3 kept 'dictionaries', 'snapshots' and 'operationLog'. Only the saved game is worth keeping;
  // the old dictionary format is re-downloaded.
  const legacy = tx.objectStore('snapshots').get('last-session');
  legacy.onsuccess = () => {
    if (legacy.result !== undefined) tx.objectStore('kv').put(legacy.result, LEGACY_SESSION_KEY);
    dropLegacyStores();
  };
}

async function run<T>(store: StoreName, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = op(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error ?? req.error);
  });
}

export function idbGet<T>(store: StoreName, key: string): Promise<T | undefined> {
  return run<T | undefined>(store, 'readonly', (s) => s.get(key));
}

export async function idbPut(store: StoreName, key: string, value: unknown): Promise<void> {
  await run(store, 'readwrite', (s) => s.put(value, key));
}

export async function idbDelete(store: StoreName, key: string): Promise<void> {
  await run(store, 'readwrite', (s) => s.delete(key));
}
