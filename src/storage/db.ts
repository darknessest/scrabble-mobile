// One IndexedDB database with two out-of-line-key stores: 'kv' (snapshots) and 'dicts' (word lists).

const DB_NAME = 'scrabble-pwa';
const DB_VERSION = 4;
const STORES = ['kv', 'dicts'] as const;

export type StoreName = (typeof STORES)[number];

/** Key in 'kv' under which the upgrade parks the previous app's 'last-session' record for persist.ts to migrate. */
export const LEGACY_SESSION_KEY = 'legacy:last-session';
/** Prefix of the keys in 'dicts' under which the upgrade parks the previous app's dictionaries for dictionary.ts to convert. */
export const LEGACY_DICT_PREFIX = 'legacy:';
const LEGACY_DICT_KEYS = ['en', 'ru', 'ru-strict'];

let opening: Promise<IDBDatabase> | null = null;
/** Cleared after an upgrade that carried dictionaries failed, so the retry keeps only the saved game. */
let carryDicts = true;

function openDb(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    let carried = false;
    req.onupgradeneeded = () => {
      carried = upgrade(req.result, req.transaction!, carryDicts);
    };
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
      if (carried) {
        // The aborted upgrade left the old database untouched: try again without the dictionaries.
        console.warn('[db] upgrade with dictionaries failed, retrying without them', req.error);
        carryDicts = false;
        resolve(openDb());
        return;
      }
      reject(req.error);
    };
    // Another tab still has an older version open. Not fatal: the open completes once that tab closes its connection.
    req.onblocked = () => console.warn('[db] upgrade waits for other tabs to close');
  });
  return opening;
}

/** The previous app kept an array of entries, as JSON; where that did not arrive, a plain text that is no dictionary. */
const isEntryList = (value: unknown) => Array.isArray(value) || (typeof value === 'string' && /^\s*\[/.test(value));

/** Returns whether it copied the previous app's dictionaries. */
function upgrade(db: IDBDatabase, tx: IDBTransaction, withDicts: boolean): boolean {
  for (const name of STORES) {
    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
  }
  // Version 3 kept 'dictionaries', 'snapshots' and 'operationLog'. The saved game and the downloaded dictionaries are
  // parked as they are (persist.ts and dictionary.ts convert them on first read), then the old stores are dropped.
  const legacyStores = Array.from(db.objectStoreNames).filter((name) => !(STORES as readonly string[]).includes(name));
  let pending = 0;
  const dropLegacyStores = () => legacyStores.forEach((name) => db.deleteObjectStore(name));
  const carry = (from: string, key: string, to: StoreName, toKey: string, worth: (value: unknown) => boolean = (value) => value !== undefined) => {
    pending++;
    const req = tx.objectStore(from).get(key);
    req.onsuccess = () => {
      if (worth(req.result)) tx.objectStore(to).put(req.result, toKey);
      if (--pending === 0) dropLegacyStores();
    };
  };
  if (legacyStores.includes('snapshots')) carry('snapshots', 'last-session', 'kv', LEGACY_SESSION_KEY);
  const dicts = withDicts && legacyStores.includes('dictionaries');
  if (dicts) for (const key of LEGACY_DICT_KEYS) carry('dictionaries', key, 'dicts', LEGACY_DICT_PREFIX + key, isEntryList);
  if (pending === 0) dropLegacyStores();
  return dicts;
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

/**
 * Runs `op` in one readwrite transaction: everything it writes lands, or nothing does (an interruption, a full disk, a throw).
 * `op` may await only the `request` promises of its own store, or the transaction ends under it.
 */
export async function idbAtomic<T>(store: StoreName, op: (s: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    let result: T;
    let failure: unknown = null;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? tx.error);
    op(tx.objectStore(store)).then(
      (value) => (result = value),
      (e) => {
        failure = e;
        try {
          tx.abort();
        } catch {
          // already aborted by the failed request
        }
      },
    );
  });
}

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function idbGet<T>(store: StoreName, key: string): Promise<T | undefined> {
  return run<T | undefined>(store, 'readonly', (s) => s.get(key));
}

/** Whether there is a record, without reading it. */
export async function idbHas(store: StoreName, key: string): Promise<boolean> {
  return (await run<IDBValidKey | undefined>(store, 'readonly', (s) => s.getKey(key))) !== undefined;
}

export async function idbDelete(store: StoreName, key: string): Promise<void> {
  await run(store, 'readwrite', (s) => s.delete(key));
}
